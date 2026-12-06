import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { isInside, shellQuote } from "./worktrees.js";

/**
 * Servers and containers left running from a project's codebases: listening TCP ports whose process works
 * under codebases/{project}, read from the kernel's socket tables and each process's file descriptors
 * under /proc, and Docker containers whose mounts or compose directory lie there. Read-only: it names the
 * command that would stop each one and stops nothing.
 */

export interface ServerReport {
  pid: number;
  command: string;
  port: number;
  cwd: string;
  startedAt: string | null;
  stopCommand: string;
}

export interface ContainerReport {
  id: string;
  name: string;
  image: string;
  /** Host paths under the project the container mounts or was composed from. */
  mounts: string[];
  stopCommand: string;
}

export interface ProjectProcess {
  pid: number;
  cwd: string;
  command: string;
}

/** Runs the docker CLI with a time limit and resolves its stdout; rejects when it fails or times out. */
export type DockerRunner = (args: string[], timeoutMs: number) => Promise<string>;

export const DOCKER_TIMEOUT_MS = 3000;
/** The kernel's clock tick, in which /proc/<pid>/stat gives a process's start; 100 on every mainstream Linux build. */
const CLOCK_TICKS_PER_SECOND = 100;
const TCP_LISTEN = "0A";

const readText = async (path: string): Promise<string | null> => readFile(path, "utf-8").catch(() => null);

async function processIds(procRoot: string): Promise<number[]> {
  return (await readdir(procRoot).catch(() => [] as string[])).filter((name) => /^\d+$/.test(name)).map(Number).sort((left, right) => left - right);
}

async function commandLine(procRoot: string, pid: number): Promise<string> {
  const raw = await readText(join(procRoot, String(pid), "cmdline"));
  return raw === null ? "" : raw.split("\u0000").filter((part) => part !== "").join(" ");
}

/** Every process whose working directory lies under the directory, with its command line. */
export async function processesUnder(directory: string, procRoot = "/proc"): Promise<ProjectProcess[]> {
  const found: ProjectProcess[] = [];
  for (const pid of await processIds(procRoot)) {
    const cwd = await readlink(join(procRoot, String(pid), "cwd")).catch(() => null);
    if (cwd === null || !isInside(cwd, directory)) continue;
    found.push({ pid, cwd, command: await commandLine(procRoot, pid) });
  }
  return found;
}

/** Listening sockets by inode, from /proc/net/tcp and tcp6. */
async function listeningPorts(procRoot: string): Promise<Map<string, number>> {
  const ports = new Map<string, number>();
  for (const table of ["tcp", "tcp6"]) {
    const text = await readText(join(procRoot, "net", table));
    for (const line of (text ?? "").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields.length < 10 || fields[3] !== TCP_LISTEN) continue;
      const port = Number.parseInt(fields[1].split(":").pop() ?? "", 16);
      if (Number.isInteger(port)) ports.set(fields[9], port);
    }
  }
  return ports;
}

async function startTime(procRoot: string, pid: number): Promise<string | null> {
  const [stat, system] = await Promise.all([readText(join(procRoot, String(pid), "stat")), readText(join(procRoot, "stat"))]);
  const bootLine = system?.split("\n").find((line) => line.startsWith("btime "));
  if (stat === null || bootLine === undefined) return null;
  // Fields after the command name, which is in parentheses and may itself hold spaces; starttime is field 22.
  const afterName = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const ticks = Number(afterName[19]);
  const bootSeconds = Number(bootLine.split(" ")[1]);
  if (!Number.isFinite(ticks) || !Number.isFinite(bootSeconds)) return null;
  return new Date((bootSeconds + ticks / CLOCK_TICKS_PER_SECOND) * 1000).toISOString();
}

/**
 * Listening TCP ports owned by a process working under the directory. A process's sockets are matched by
 * inode through its file descriptors; descriptors another user's process hides are passed over.
 */
export async function listServers(directory: string, procRoot = "/proc"): Promise<ServerReport[]> {
  const ports = await listeningPorts(procRoot);
  if (ports.size === 0) return [];
  const servers: ServerReport[] = [];
  for (const process of await processesUnder(directory, procRoot)) {
    const descriptors = await readdir(join(procRoot, String(process.pid), "fd")).catch(() => [] as string[]);
    const seen = new Set<number>();
    for (const descriptor of descriptors) {
      const target = await readlink(join(procRoot, String(process.pid), "fd", descriptor)).catch(() => null);
      const inode = target?.match(/^socket:\[(\d+)\]$/)?.[1];
      const port = inode === undefined ? undefined : ports.get(inode);
      if (port === undefined || seen.has(port)) continue;
      seen.add(port);
      servers.push({
        pid: process.pid,
        command: process.command,
        port,
        cwd: process.cwd,
        startedAt: await startTime(procRoot, process.pid),
        stopCommand: `kill ${process.pid}`,
      });
    }
  }
  return servers.sort((left, right) => left.port - right.port || left.pid - right.pid);
}

export const runDocker: DockerRunner = (args, timeoutMs) =>
  new Promise((resolvePromise, reject) => {
    execFile("docker", args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) {
        resolvePromise(stdout);
        return;
      }
      const reason = (error as NodeJS.ErrnoException).code === "ENOENT"
        ? "the docker command was not found"
        : error.killed
          ? `docker did not answer within ${timeoutMs / 1000} s`
          : String(stderr).trim().split("\n")[0] || error.message;
      reject(new Error(reason));
    });
  });

interface InspectedContainer {
  Id?: string;
  Name?: string;
  Config?: { Image?: string; WorkingDir?: string; Labels?: Record<string, string> | null };
  Mounts?: { Source?: string }[] | null;
}

/** Running containers that mount a path under the directory or were composed from it; or why docker could not say. */
export async function listContainers(
  directory: string,
  docker: DockerRunner = runDocker,
): Promise<{ containers: ContainerReport[]; unavailable: string | null }> {
  try {
    const ids = (await docker(["ps", "-q", "--no-trunc"], DOCKER_TIMEOUT_MS)).split("\n").map((line) => line.trim()).filter((line) => line !== "");
    if (ids.length === 0) return { containers: [], unavailable: null };
    const inspected = JSON.parse(await docker(["inspect", ...ids], DOCKER_TIMEOUT_MS)) as InspectedContainer[];
    const containers: ContainerReport[] = [];
    for (const container of inspected) {
      const paths = [
        ...(container.Mounts ?? []).map((mount) => mount.Source),
        container.Config?.Labels?.["com.docker.compose.project.working_dir"],
        container.Config?.WorkingDir,
      ].filter((path): path is string => typeof path === "string" && path !== "" && isInside(path, directory));
      if (paths.length === 0) continue;
      const name = (container.Name ?? "").replace(/^\//, "") || (container.Id ?? "").slice(0, 12);
      containers.push({
        id: (container.Id ?? "").slice(0, 12),
        name,
        image: container.Config?.Image ?? "",
        mounts: [...new Set(paths)],
        stopCommand: `docker stop ${shellQuote(name)}`,
      });
    }
    return { containers: containers.sort((left, right) => left.name.localeCompare(right.name)), unavailable: null };
  } catch (error) {
    return { containers: [], unavailable: (error as Error).message };
  }
}

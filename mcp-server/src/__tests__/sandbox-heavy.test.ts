import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENTRY_STALE_MS, currentPidSpace, listLiveJobs, registerJob, touchJob } from "../heavy/registry";
import { claudeAdapter } from "../models/claude-adapter";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { findHidden } from "../sandbox/hidden";
import { HEAVY_JOBS_DIR_ENV } from "../heavy/settings";
import { accessOf, describeSandbox, machineFacts, makeSandboxFolders, type SandboxDescription } from "../sandbox/rules";
import { builtCommand } from "./helpers/built-command";
import { itInSandbox, machineCheck, runSync, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Heavy jobs counted across the sandbox: the machine's registry is writable inside, a job started
 * inside is an entry a reader outside counts while its runner lives, and an entry written outside is
 * counted by a reader inside. The real heavy-run of the checkout's build runs inside, with a small
 * headroom so that the machine's own memory does not decide the test.
 */

const mcpServer = join(__dirname, "..", "..");

let own: string;
let installRoot: string;
let work: string;
let registry: string;
let description: SandboxDescription;
let emptyFile: string;
let cli: string;
let started: ChildProcess[];

beforeAll(() => {
  cli = builtCommand();
});

beforeEach(async () => {
  started = [];
  own = sandboxTestRoot("sandbox-heavy");
  installRoot = join(own, "install");
  work = join(own, "work");
  registry = join(own, "registry");
  mkdirSync(join(installRoot, "workspaces", "main"), { recursive: true });
  mkdirSync(work);
  writeFileSync(join(installRoot, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.0.0\n  migrations: []\n");
  writeFileSync(join(installRoot, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n");
  if (machineCheck.available) description = await sandboxOf();
});

afterEach(async () => {
  for (const child of started) child.kill("SIGKILL");
  await new Promise((resolve) => setTimeout(resolve, 200));
  rmSync(own, { recursive: true, force: true });
});

async function sandboxOf(): Promise<SandboxDescription> {
  const environment = sandboxEnvironment({
    starter: { PATH: process.env.PATH, LANG: "C.UTF-8" },
    job: { DUNCAN_ROOT: installRoot, AI_HEAVY_HEADROOM_MB: "64" },
  });
  const home = join(own, "home");
  mkdirSync(home);
  // The registry's place comes from the starter's environment, as it does for a real session.
  const facts = machineFacts({ PATH: process.env.PATH, [HEAVY_JOBS_DIR_ENV]: registry }, home, claudeAdapter.files);
  const install = { rootDir: installRoot, workspaces: [{ name: "main", dir: join(installRoot, "workspaces", "main") }] };
  const described = describeSandbox(install, { workingFolder: work, sessionFolder: join(own, "session"), signIn: "key", environment, starterFiles: [mcpServer] }, facts);
  await makeSandboxFolders(described);
  emptyFile = makeEmptyFile(join(own, "session"));
  return { ...described, hidden: findHidden(described) };
}

const wrapped = (command: string[]): { argv: string[]; environment: Record<string, string> } => bubblewrapCommand(description, command, { program: machineCheck.program ?? "bwrap", emptyFile });

/** The real heavy-run of the checkout, inside, running a shell command as its job. */
function heavyJobInside(script: string): ChildProcess {
  const { argv, environment } = wrapped(["node", cli, "heavy-run", JSON.stringify({ command: ["bash", "-c", script], cwd: work })]);
  const child = spawn(argv[0], argv.slice(1), { env: environment, stdio: "ignore" });
  started.push(child);
  return child;
}

const ended = (child: ChildProcess): Promise<number | null> => new Promise((resolve) => (child.exitCode !== null ? resolve(child.exitCode) : child.once("close", resolve)));

async function until(condition: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const counted = (): string[] => listLiveJobs(registry).map((entry) => entry.argv.join(" "));

describe("the registry's place", () => {
  itInSandbox("is writable inside, and named to the session so that a job inside counts itself where the starter's registry is", () => {
    expect(description.environment[HEAVY_JOBS_DIR_ENV]).toBe(registry);
    const ran = runSync(wrapped(["bash", "-c", `echo ok > '${join(registry, "probe")}' && echo written`]).argv, wrapped(["true"]).environment);
    expect(ran.stdout.trim()).toBe("written");
  });
});

describe("where the registry is, for the description", () => {
  const describe_ = (environment: Record<string, string | undefined>): SandboxDescription => {
    const install = { rootDir: installRoot, workspaces: [] };
    return describeSandbox(install, { workingFolder: work, sessionFolder: join(own, "session"), signIn: "key" }, machineFacts({ PATH: process.env.PATH, ...environment }, join(own, "home"), claudeAdapter.files));
  };

  it("is the user's cache by default, the install's own setting over it, and the starter's environment over both, and it is writable", () => {
    const byDefault = join(own, "home", ".cache", "duncan", "heavy-jobs");
    expect(describe_({}).environment[HEAVY_JOBS_DIR_ENV]).toBe(byDefault);
    expect(accessOf(describe_({}), join(byDefault, "entry.json"))).toBe("writable");
    expect(describe_({ XDG_CACHE_HOME: join(own, "cache") }).environment[HEAVY_JOBS_DIR_ENV]).toBe(join(own, "cache", "duncan", "heavy-jobs"));
    writeFileSync(join(installRoot, "config.json"), JSON.stringify({ heavyJobsDir: join(own, "from-settings") }));
    expect(describe_({}).environment[HEAVY_JOBS_DIR_ENV]).toBe(join(own, "from-settings"));
    expect(describe_({ [HEAVY_JOBS_DIR_ENV]: registry }).environment[HEAVY_JOBS_DIR_ENV]).toBe(registry);
    expect(accessOf(describe_({ [HEAVY_JOBS_DIR_ENV]: registry }), join(registry, "entry.json"))).toBe("writable");
    expect(accessOf(describe_({ [HEAVY_JOBS_DIR_ENV]: registry }), join(own, "from-settings", "entry.json"))).toBe("absent");
  });
});

describe("a job started inside", () => {
  itInSandbox("is counted outside while it runs, by a heartbeat from inside, and no longer once it has ended", async () => {
    const child = heavyJobInside("sleep 8");
    await until(() => counted().length === 1);
    const [entry] = listLiveJobs(registry);
    expect(entry.pidSpace).not.toBe(currentPidSpace());
    expect(entry.pidSpace).toMatch(/^pid:\[\d+\]$/);
    // The runner's own number is meaningless here, and the entry is counted all the same.
    const path = join(registry, `${entry.id}.json`);
    utimesSync(path, new Date(Date.now() - 30_000), new Date(Date.now() - 30_000));
    const old = statSync(path).mtimeMs;
    await until(() => statSync(path).mtimeMs > old + 20_000, 12_000);
    expect(counted()).toHaveLength(1);
    expect(await ended(child)).toBe(0);
    expect(counted()).toEqual([]);
  }, 60_000);

  itInSandbox("stops being counted at once when the job is killed inside and its runner lives to remove the entry", async () => {
    const child = heavyJobInside("sleep 1; kill -9 $$");
    await until(() => counted().length === 1);
    await ended(child);
    expect(counted()).toEqual([]);
  }, 60_000);

  itInSandbox("is counted for no longer than the stated time after its runner is killed outright, and not at all once that time has passed", async () => {
    const child = heavyJobInside("sleep 60");
    await until(() => counted().length === 1);
    child.kill("SIGKILL");
    await ended(child);
    // A reader in another space cannot tell it from a job whose beat is late, so it is counted until the stated time.
    expect(counted()).toHaveLength(1);
    const [entry] = listLiveJobs(registry);
    const path = join(registry, `${entry.id}.json`);
    const past = new Date(Date.now() - ENTRY_STALE_MS - 1000);
    utimesSync(path, past, past);
    expect(counted()).toEqual([]);
  }, 60_000);
});

describe("a job outside", () => {
  const readInside = (): string[] => {
    const script = `import("${join(mcpServer, "dist", "heavy", "registry.js")}").then((registry) => console.log(JSON.stringify(registry.listLiveJobs(process.env.${HEAVY_JOBS_DIR_ENV}).map((entry) => entry.argv.join(" ")))))`;
    const { argv, environment } = wrapped(["node", "-e", script]);
    return JSON.parse(runSync(argv, environment).stdout) as string[];
  };

  itInSandbox("is counted inside while its runner touches its entry, and not once it has stopped", () => {
    mkdirSync(registry, { recursive: true });
    const entry = registerJob(registry, { argv: ["npx", "jest", "outside"], cwd: "/work", kind: "test", estimatedPeakMb: 2048, shard: null });
    expect(readInside()).toEqual(["npx jest outside"]);
    touchJob(registry, entry);
    expect(readInside()).toEqual(["npx jest outside"]);
    const path = join(registry, `${entry.id}.json`);
    const past = new Date(Date.now() - ENTRY_STALE_MS - 1000);
    utimesSync(path, past, past);
    expect(readInside()).toEqual([]);
  }, 60_000);

  itInSandbox("holds back a heavy job run whole inside until it ends: one at a time across the sandbox", async () => {
    mkdirSync(registry, { recursive: true });
    const entry = registerJob(registry, { argv: ["npx", "tsc", "outside"], cwd: "/work", kind: "typecheck", estimatedPeakMb: 64, shard: null });
    const child = heavyJobInside("echo ran");
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(child.exitCode).toBeNull();
    expect(counted()).toEqual(["npx tsc outside"]);
    rmSync(join(registry, `${entry.id}.json`));
    expect(await ended(child)).toBe(0);
  }, 60_000);
});

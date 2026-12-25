import { claudeAdapter } from "../models/claude-adapter";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { bubblewrapCommand, expectedMounts, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { findHidden } from "../sandbox/hidden";
import { CHANGED_FOLDER, INSIDE_PROGRAM, insideArguments } from "../sandbox/inside";
import { describeSandbox, machineFacts, makeSandboxFolders, type SandboxDescription, type SandboxDoor } from "../sandbox/rules";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, runAsync, sandboxTestRoot, type Ran } from "./helpers/sandbox-fixture";

const mcpRoot = join(__dirname, "..", "..");
const builtProgram = join(mcpRoot, INSIDE_PROGRAM);

let root: string;
let installRoot: string;
let work: string;
let doorFolder: string;
let toClose: (() => void)[];

/** The built program placed as an install carries it, in its engine folder, or as a checkout does. */
function placeProgram(engineFolder: string): string {
  const placed = join(engineFolder, INSIDE_PROGRAM);
  mkdirSync(join(placed, ".."), { recursive: true });
  copyFileSync(builtProgram, placed);
  writeFileSync(join(engineFolder, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  return placed;
}

beforeAll(() => assertBuildFresh(join(mcpRoot, "src"), builtProgram));

beforeEach(() => {
  root = sandboxTestRoot("sandbox-inside");
  installRoot = join(root, "install");
  work = join(root, "work");
  // A folder only the starter's user can enter, as the key keeper's.
  doorFolder = join(root, "doors");
  mkdirSync(join(installRoot, "workspaces", "main"), { recursive: true });
  mkdirSync(work, { recursive: true });
  mkdirSync(doorFolder, { mode: 0o700 });
  toClose = [];
});

afterEach(() => {
  for (const close of toClose.reverse()) close();
  rmSync(root, { recursive: true, force: true });
});

async function sandboxWith(doors: SandboxDoor[]): Promise<{ description: SandboxDescription; emptyFile: string }> {
  const environment = sandboxEnvironment({ starter: { PATH: process.env.PATH } });
  const install = { rootDir: installRoot, workspaces: [{ name: "main", dir: join(installRoot, "workspaces", "main") }] };
  const description = describeSandbox(install, { workingFolder: work, sessionFolder: join(root, "session"), signIn: "key", environment, doors }, machineFacts({ PATH: process.env.PATH }, join(root, "home"), claudeAdapter.files));
  await makeSandboxFolders(description);
  return { description, emptyFile: makeEmptyFile(join(root, "session")) };
}

async function commandInside(doors: SandboxDoor[], command: string[], program = placeProgram(join(installRoot, "engine", "1.0.0", "mcp-server"))): Promise<{ argv: string[]; environment: Record<string, string> }> {
  const { description, emptyFile } = await sandboxWith(doors);
  return bubblewrapCommand(description, [process.execPath, ...insideArguments(program, doors, command)], { program: machineCheck.program ?? "bwrap", emptyFile });
}

async function runInside(doors: SandboxDoor[], command: string[]): Promise<Ran> {
  const { argv, environment } = await commandInside(doors, command);
  return runAsync(argv, environment);
}

async function listenerOutside(socket: string): Promise<void> {
  const server: Server = createHttpServer((request, response) => response.end(`outside answered ${request.method} ${request.url}`));
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  toClose.push(() => server.close());
}

const REQUEST_ALL = (port: number, otherPort: number): string => `
  const http = require("http"), net = require("net");
  const get = (port) => new Promise((resolve) => http.get({ host: "127.0.0.1", port, path: "/v1/messages", timeout: 3000 }, (response) => {
    let body = ""; response.on("data", (chunk) => (body += chunk)); response.on("end", () => resolve(body));
  }).on("error", (error) => resolve(error.code)));
  const attempt = (host, port) => new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 3000 }, () => { socket.destroy(); resolve("open"); });
    socket.on("error", (error) => resolve(error.code)); socket.on("timeout", () => { socket.destroy(); resolve("timeout"); });
  });
  (async () => { console.log(await get(${port})); console.log(await attempt("127.0.0.1", ${otherPort})); console.log(await attempt("1.1.1.1", 443)); })();`;

describe("the program inside", () => {
  itInSandbox("leads a request to a loopback address inside to the listener on the door's socket outside, and nothing else answers", async () => {
    const socket = join(doorFolder, "keeper.sock");
    await listenerOutside(socket);
    const ran = await runInside([{ name: "keeper", port: 4100, socket }], ["node", "-e", REQUEST_ALL(4100, 4101)]);
    expect(ran.stdout.trim().split("\n")).toEqual(["outside answered GET /v1/messages", "ECONNREFUSED", expect.stringMatching(/ENETUNREACH|EHOSTUNREACH|timeout/)]);
    expect(ran.status).toBe(0);
  });

  itInSandbox("runs from the built engine where a checkout keeps it", async () => {
    const socket = join(doorFolder, "keeper.sock");
    await listenerOutside(socket);
    const program = placeProgram(join(installRoot, "mcp-server"));
    const { argv, environment } = await commandInside([{ name: "keeper", port: 4100, socket }], ["node", "-e", REQUEST_ALL(4100, 4101)], program);
    expect((await runAsync(argv, environment)).stdout).toContain("outside answered GET /v1/messages");
  });

  itInSandbox("passes the exit code and both output streams through, each in order", async () => {
    const ran = await runInside([], ["/bin/bash", "-c", "for line in 1 2 3; do echo out-$line; echo err-$line >&2; done; exit 7"]);
    expect(ran).toEqual({ stdout: "out-1\nout-2\nout-3\n", stderr: "err-1\nerr-2\nerr-3\n", status: 7 });
  });

  itInSandbox("passes output on as it comes, before the command ends", async () => {
    const { argv, environment } = await commandInside([], ["/bin/bash", "-c", "echo first; sleep 2; echo second"]);
    const child = spawn(argv[0], argv.slice(1), { env: environment });
    const firstAt = await new Promise<number>((resolve) => child.stdout.once("data", () => resolve(Date.now())));
    const endedAt = await new Promise<number>((resolve) => child.on("close", () => resolve(Date.now())));
    expect(endedAt - firstAt).toBeGreaterThan(1000);
  });

  itInSandbox("passes a signal it is sent on to the command", async () => {
    const marker = `signal-test-${process.pid}-${Date.now()}`;
    const { argv, environment } = await commandInside([], ["/bin/bash", "-c", `trap 'echo got-term; exit 3' TERM; echo ${marker}; while true; do sleep 0.1; done`]);
    const child = spawn(argv[0], argv.slice(1), { env: environment });
    toClose.push(() => void child.kill("SIGKILL"));
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    while (!stdout.includes(marker)) await wait(50);
    const programPid = spawnSync("pgrep", ["-f", `^${process.execPath} .*inside\\.js .*${marker}`], { encoding: "utf-8" }).stdout.trim().split("\n")[0];
    process.kill(Number(programPid), "SIGTERM");
    const status = await new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
    expect(stdout).toContain("got-term");
    expect(status).toBe(3);
  });

  itInSandbox("ends the command and what it started when the sandbox is ended from outside", async () => {
    const marker = `${Date.now() % 100000}.5`;
    const { argv, environment } = await commandInside([], ["/bin/bash", "-c", `sleep 3${marker} & sleep 4${marker} & echo started; wait`]);
    const child = spawn(argv[0], argv.slice(1), { env: environment, detached: true });
    toClose.push(() => void spawnSync("pkill", ["-f", `^sleep [34]${marker}$`]));
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    const running = (): number => spawnSync("pgrep", ["-f", `^sleep [34]${marker}$`], { encoding: "utf-8" }).stdout.trim().split("\n").filter((line) => line !== "").length;
    expect(running()).toBe(2);
    process.kill(-child.pid!, "SIGTERM");
    await new Promise<void>((resolve) => child.on("close", () => resolve()));
    for (let tries = 0; tries < 40 && running() > 0; tries += 1) await wait(50);
    expect(running()).toBe(0);
  });

  itInSandbox("ends with a reason, before the command starts, when a door cannot be opened", async () => {
    const made = join(work, "made-by-command");
    const socket = join(doorFolder, "keeper.sock");
    await listenerOutside(socket);
    const notSocket = join(doorFolder, "plain-file");
    writeFileSync(notSocket, "");
    const taken = await runInside([{ name: "keeper", port: 4100, socket }, { name: "second", port: 4100, socket }], ["/bin/bash", "-c", `touch ${made}`]);
    expect(taken.status).toBe(125);
    expect(taken.stderr).toContain("sandbox: the door second cannot be opened: 127.0.0.1:4100 cannot be listened on (EADDRINUSE)");
    const plain = await runInside([{ name: "keeper", port: 4100, socket: notSocket }], ["/bin/bash", "-c", `touch ${made}`]);
    expect(plain.status).toBe(125);
    expect(plain.stderr).toContain(`sandbox: the door keeper cannot be opened: ${notSocket} is not a socket`);
    expect(existsSync(made)).toBe(false);
  });

  itInSandbox("says when the command cannot be started", async () => {
    const ran = await runInside([], ["/no/such/program"]);
    expect(ran.status).toBe(127);
    expect(ran.stderr).toContain("sandbox: /no/such/program could not be started");
  });
});

describe("what is mounted is what was meant", () => {
  let host: string;
  let elsewhere: string;
  let other: string;

  beforeEach(() => {
    // A space in the paths, which the kernel's table writes another way.
    host = join(root, "a host");
    elsewhere = join(root, "a workspace elsewhere");
    other = join(root, "other");
    for (const folder of [join(host, "codebases", "app", ".claude"), join(host, "codebases", "app", ".git", "hooks"), elsewhere, other]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(host, "codebases", "app", ".env"), "SECRET-VALUE\n");
    writeFileSync(join(elsewhere, "notes.md"), "of the workspace\n");
  });

  /** A command of a session of the host behind the real program inside, with another folder mounted at a place by hand when one is named. */
  async function hostRun(mountedByHand?: string): Promise<Ran> {
    const install = { rootDir: host, workspaces: [{ name: "main", dir: elsewhere }] };
    const program = placeProgram(join(installRoot, "engine", "1.0.0", "mcp-server"));
    const own = join(root, "session");
    mkdirSync(own, { recursive: true });
    const described = describeSandbox(install, { workingFolder: host, isHostSession: true, sessionFolder: own, signIn: "key", environment: sandboxEnvironment({ starter: { PATH: process.env.PATH } }), starterFiles: [program, join(installRoot, "engine", "1.0.0", "mcp-server", "package.json"), process.execPath] }, machineFacts({ PATH: process.env.PATH }, join(root, "home"), claudeAdapter.files));
    await makeSandboxFolders(described);
    const description = { ...described, hidden: findHidden(described) };
    const emptyFile = makeEmptyFile(own);
    const mountsFile = join(own, "mounts.json");
    writeFileSync(mountsFile, JSON.stringify(expectedMounts(description, emptyFile)));
    const script = `echo RAN; cat '${join(elsewhere, "notes.md")}' codebases/app/.env`;
    const { argv, environment } = bubblewrapCommand(description, [process.execPath, ...insideArguments(program, [], ["/bin/bash", "-c", script], mountsFile)], { program: machineCheck.program ?? "bwrap", emptyFile, mountsFile });
    if (mountedByHand !== undefined) argv.splice(argv.indexOf("--chdir"), 0, "--ro-bind", other, mountedByHand);
    return runAsync(argv, environment);
  }

  itInSandbox("an honest session runs, with placed folders, a hidden file, a workspace from elsewhere and a space in its paths", async () => {
    const ran = await hostRun();
    expect(ran).toMatchObject({ status: 0, stderr: "" });
    expect(ran.stdout).toBe("RAN\nof the workspace\n");
  }, 30_000);

  for (const place of [["codebases", "app", ".claude"], ["codebases", "app", ".git", "hooks"], ["codebases", "app", ".gemini"], ["codebases", "app"]]) {
    itInSandbox(`another folder at ${place.join("/")} ends the start before the command runs`, async () => {
      const ran = await hostRun(join(host, ...place));
      expect(ran.status).toBe(125);
      expect(ran.stdout).toBe("");
      expect(ran.stderr.startsWith(`${CHANGED_FOLDER}${join(host, ...place)}`)).toBe(true);
    }, 30_000);
  }
});

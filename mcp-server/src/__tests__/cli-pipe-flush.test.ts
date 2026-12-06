import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtCommand } from "./helpers/built-command";

/** An answer far over the 64 KB pipe buffer arrives whole through a pipe, as it does through a file. */

const LARGE = 300_000;

let root: string;
let scratch: string;

function environment() {
  return { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" };
}

/** Same command twice: stdout and stderr into pipes read by the test, then redirected to files. */
async function bothWays(command: string, input: unknown) {
  const builtCli = builtCommand();
  // A file keeps the input out of the pipe under test: a large input through a pipe is not what is measured here.
  const stdinFile = join(scratch, "stdin.json");
  await writeFile(stdinFile, JSON.stringify(input), "utf-8");
  const stdinDescriptor = openSync(stdinFile, "r");
  const piped = spawnSync("node", [builtCli, command], { cwd: tmpdir(), stdio: [stdinDescriptor, "pipe", "pipe"], env: environment(), maxBuffer: 64 * 1024 * 1024, timeout: 90_000 });
  closeSync(stdinDescriptor);
  const stdoutFile = join(scratch, "stdout.txt");
  const stderrFile = join(scratch, "stderr.txt");
  const redirected = spawnSync("sh", ["-c", `node "$0" "$1" < "$2" > "$3" 2> "$4"`, builtCli, command, stdinFile, stdoutFile, stderrFile], {
    cwd: tmpdir(),
    env: environment(),
    timeout: 90_000,
  });
  return {
    piped,
    redirectedStatus: redirected.status,
    fileStdout: await readFile(stdoutFile),
    fileStderr: await readFile(stderrFile),
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cli-pipe-flush-"));
  scratch = await mkdtemp(join(tmpdir(), "cli-pipe-flush-out-"));
  await mkdir(join(root, "domains"), { recursive: true });
  await mkdir(join(root, "mcp-server"), { recursive: true });
  await mkdir(join(root, "workspaces", "main"), { recursive: true });
  await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n", "utf-8");
  await writeFile(
    join(root, "workspaces", "main", "workspace.yaml"),
    `name: main\nsphere: main\nboundary: never-leaves\ndescription: ${"x".repeat(LARGE)}\n`,
    "utf-8",
  );
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
});

describe("an answer over 200 KB through a pipe", () => {
  it("is the whole success answer on standard output", async () => {
    const { piped, redirectedStatus, fileStdout } = await bothWays("workspaces", {});
    expect(piped.status).toBe(0);
    expect(redirectedStatus).toBe(0);
    expect(fileStdout.length).toBeGreaterThan(200_000);
    expect(piped.stdout.length).toBe(fileStdout.length);
    expect(piped.stdout.equals(fileStdout)).toBe(true);
    expect(JSON.parse(piped.stdout.toString("utf-8")).workspaces[0].description.length).toBe(LARGE);
  });

  it("is the whole error answer on standard error", async () => {
    const { piped, redirectedStatus, fileStderr } = await bothWays("where", { project: "p".repeat(LARGE) });
    expect(piped.status).toBe(1);
    expect(redirectedStatus).toBe(1);
    expect(fileStderr.length).toBeGreaterThan(200_000);
    expect(piped.stderr.length).toBe(fileStderr.length);
    expect(piped.stderr.equals(fileStderr)).toBe(true);
    expect(JSON.parse(piped.stderr.toString("utf-8")).error).toContain("not found");
  });
});

describe("an argument over 200 KB through a pipe", () => {
  it("is read whole from a pipe another process writes", () => {
    const piped = spawnSync("node", [builtCommand(), "where"], { cwd: tmpdir(), input: JSON.stringify({ project: "p".repeat(LARGE) }), env: environment(), maxBuffer: 64 * 1024 * 1024, timeout: 90_000 });
    expect(piped.status).toBe(1);
    expect(JSON.parse(piped.stderr.toString("utf-8")).error).toContain("not found");
  });
});

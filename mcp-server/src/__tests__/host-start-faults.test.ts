import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck } from "./helpers/sandbox-fixture";

/**
 * A host whose run cannot start for a fault of this machine records the run as failed, goes on, and runs the
 * next message once the cause is gone. The host is a process of its own, since what ends one is its end.
 */

const dist = join(__dirname, "..", "..", "dist");

let base: string;

beforeAll(() => {
  if (!machineCheck.available) return;
  for (const folder of ["host", "models"]) assertBuildFresh(join(__dirname, "..", folder), join(dist, folder, folder === "host" ? "runs.js" : "session.js"));
});

beforeEach(() => {
  // Short, since the door to the vendor is a socket in the run's folder.
  base = mkdtempSync("/var/tmp/d-");
});

/** A case that fails can leave a folder closed, which would stay on the disk. */
function openFolders(folder: string): void {
  if (!existsSync(folder) || !lstatSync(folder).isDirectory()) return;
  chmodSync(folder, 0o700);
  for (const name of readdirSync(folder)) openFolders(join(folder, name));
}

afterEach(() => {
  openFolders(base);
  rmSync(base, { recursive: true, force: true });
});

/** The host's program: one message, the cause mended, and one more. `closed` are folders that stay shut until then. */
function hostProgram(closed: string[]): string {
  const at = (path: string): string => JSON.stringify(path);
  return `
import { chmodSync, rmSync } from "node:fs";
process.argv[1] = ${at(join(dist, "cli.js"))};
const { createHostRuns } = await import(${at(pathToFileURL(join(dist, "host", "runs.js")).href)});
const { readSession } = await import(${at(pathToFileURL(join(dist, "host", "sessions.js")).href)});
const root = ${at(join(base, "install"))};
const install = { rootDir: root, workspaces: [{ name: "own", dir: ${at(join(base, "install", "workspaces", "own"))} }], checkSpending: () => undefined, foldersForTests: { runs: ${at(join(base, "r"))}, home: ${at(join(base, "account"))} } };
const runs = createHostRuns({ install });
const say = (when) => { const record = readSession(root, id); console.log(JSON.stringify({ when, state: record.state, how: record.lastEnd?.how, reason: record.lastEnd?.reason })); };
const { session: { id } } = runs.start({ project: null, words: "invented" });
await runs.idle();
say("first");
for (const folder of ${JSON.stringify(closed)}) chmodSync(folder, 0o700);
rmSync(${at(join(base, "account", ".local", "state", "duncan", "placed.lock"))}, { recursive: true, force: true });
rmSync(${at(join(base, "r", `duncan-placed-${process.getuid?.()}.lock`))}, { recursive: true, force: true });
runs.send(id, "again");
await runs.idle();
say("second");
`;
}

function host(closed: string[]): { status: number | null; said: Record<string, unknown>[]; stderr: string } {
  const bin = join(base, "programs");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncat >/dev/null\necho '{"type":"result","is_error":false,"result":"done","session_id":"s"}'\n`, { mode: 0o755 });
  const program = join(base, "host.mjs");
  writeFileSync(program, hostProgram(closed));
  const environment = { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(base, "account"), DUNCAN_ROOT: join(base, "install"), CLAUDE_CONFIG_DIR: join(base, "vendor") };
  const ran = spawnSync(process.execPath, [program], { env: environment, encoding: "utf-8", timeout: 40_000 });
  return { status: ran.status, said: ran.stdout.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Record<string, unknown>), stderr: ran.stderr };
}

function folders(): void {
  for (const folder of ["install/workspaces/own", "account", "r"]) mkdirSync(join(base, folder), { recursive: true });
}

const FAILED_THEN_ANSWERED = (reason: RegExp): unknown[] => [
  { when: "first", state: "done", how: "failed", reason: expect.stringMatching(reason) as string },
  { when: "second", state: "done", how: "answered" },
];

describe("the host where a run cannot start", () => {
  itInSandbox("goes on where no folder can be made for the run", () => {
    folders();
    chmodSync(join(base, "r"), 0o500);
    const ran = host([join(base, "r")]);
    expect(ran.said).toEqual(FAILED_THEN_ANSWERED(/did not start .*EACCES.*mkdtemp/));
    expect(ran.status).toBe(0);
  }, 60_000);

  itInSandbox("goes on where the lock cannot be taken away", () => {
    folders();
    const closed: string[] = [];
    // At the lock's place, and where the build before this one had it: a lock of long ago that holds what cannot be removed.
    for (const lock of [join(base, "account", ".local", "state", "duncan", "placed.lock"), join(base, "r", `duncan-placed-${process.getuid?.()}.lock`)]) {
      const inner = join(lock, "inner");
      mkdirSync(inner, { recursive: true });
      writeFileSync(join(inner, "file"), "");
      chmodSync(inner, 0o500);
      utimesSync(lock, 0, 0);
      closed.push(inner);
    }
    const ran = host(closed);
    expect(ran.said).toEqual(FAILED_THEN_ANSWERED(/did not start .*lock/));
    expect(ran.status).toBe(0);
  }, 60_000);
});

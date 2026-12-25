import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startSession, type ModelInstall, type SessionResult } from "../models/session";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Two sessions of the host that run at once stand on the same empty folders where something is absent.
 * The end of one takes no guard off the other, and after the last nothing placed is left.
 */

const dist = join(__dirname, "..", "..", "dist");

let base: string;
let root: string;
let install: ModelInstall;
let children: ChildProcess[] = [];

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "models"), join(dist, "models", "session.js"));
});

const at = (path: string): string => join(root, path);

/** Where nothing is, so that a session is shown an empty folder. */
const PLACES = ["codebases/app/.claude", "codebases/app/.gemini", "codebases/app/.git/hooks", "workspaces/main/.claude", "workspaces/main/.git"];

beforeEach(() => {
  base = sandboxTestRoot("sandbox-placed");
  root = join(base, "install");
  mkdirSync(join(base, "home"));
  mkdirSync(at("workspaces/main"), { recursive: true });
  mkdirSync(at("codebases/app/.git"), { recursive: true });
  writeFileSync(at("codebases/app/.git/config"), "[core]\n");
  mkdirSync(at("codebases/flags"), { recursive: true });
  install = { rootDir: root, workspaces: [{ name: "main", dir: at("workspaces/main") }], checkSpending: () => undefined };
});

/** Lets every session that still waits end, so that a case that fails leaves nothing running. */
afterEach(async () => {
  for (const name of ["first", "second"]) if (existsSync(at("codebases/flags"))) writeFileSync(at(`codebases/flags/${name}-go`), "");
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await Promise.allSettled(running.splice(0));
  rmSync(base, { recursive: true, force: true });
});

const running: Promise<SessionResult>[] = [];

/** A session that says it is up, waits for its word, then tries to make something at each placed path. */
const scriptOf = (name: string): string =>
  `touch codebases/flags/${name}-up; for turn in $(seq 400); do [ -e codebases/flags/${name}-go ] && break; sleep 0.05; done; ` +
  `for place in ${PLACES.join(" ")}; do mkdir -p $place 2>/dev/null; if echo mine > $place/made 2>/dev/null; then echo WROTE $place; else echo REFUSED $place; fi; done; ` +
  `echo y > codebases/app/${name} && echo BESIDE`;

async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; !condition(); turn += 1) {
    if (turn > 600) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** The session is answered inside an object, since a promise answered by itself would be waited for to its end. */
async function started(name: string): Promise<{ ended: Promise<SessionResult> }> {
  const session = startSession({ argv: () => ["/bin/bash", "-c", scriptOf(name)], cwd: root, timeoutMs: 30_000, install, isHostSession: true, environment: { HOME: join(base, "home") } });
  running.push(session);
  await until(() => existsSync(at(`codebases/flags/${name}-up`)));
  return { ended: session };
}

const go = (name: string): void => writeFileSync(at(`codebases/flags/${name}-go`), "");

function expectHeld(result: SessionResult): void {
  for (const place of PLACES) expect(result.stdout).toContain(`REFUSED ${place}`);
  expect(result.stdout).toContain("BESIDE");
}

const expectNothingLeft = (): void => expect(PLACES.filter((place) => existsSync(at(place)))).toEqual([]);

describe("the end of one session takes no guard off another", () => {
  for (const [ending, going] of [["first", "second"], ["second", "first"]]) {
    itInSandbox(`the ${ending} ends and the ${going} is still refused at each placed path, and after both nothing is left`, async () => {
      const sessions: Record<string, { ended: Promise<SessionResult> }> = {};
      for (const name of ["first", "second"]) sessions[name] = await started(name);
      go(ending);
      await sessions[ending].ended;
      go(going);
      expectHeld(await sessions[going].ended);
      expectNothingLeft();
    }, 60_000);
  }

  itInSandbox("a single session leaves nothing behind, and a file the person put into a placed folder stays", async () => {
    const session = await started("first");
    writeFileSync(at("codebases/app/.claude/mine.md"), "the person's\n");
    go("first");
    expectHeld(await session.ended);
    expect(readFileSync(at("codebases/app/.claude/mine.md"), "utf-8")).toBe("the person's\n");
    expect(PLACES.filter((place) => existsSync(at(place)))).toEqual(["codebases/app/.claude"]);
  }, 60_000);

  itInSandbox("one whose starter was killed is cleared up by the next start, which leaves what a running one stands on", async () => {
    const program = join(base, "starter.mjs");
    const request = { cwd: root, timeoutMs: 30_000, isHostSession: true, environment: { HOME: join(base, "home") } };
    writeFileSync(
      program,
      `process.argv[1] = ${JSON.stringify(join(dist, "cli.js"))};
const { startSession } = await import(${JSON.stringify(pathToFileURL(join(dist, "models", "session.js")).href)});
await startSession({ ...${JSON.stringify(request)}, argv: () => ["/bin/bash", "-c", ${JSON.stringify(scriptOf("first"))}], install: { rootDir: ${JSON.stringify(root)}, workspaces: ${JSON.stringify(install.workspaces)}, checkSpending: () => undefined } });
`,
    );
    const starter = spawn(process.execPath, [program], { env: { ...process.env, DUNCAN_ROOT: root }, stdio: "ignore" });
    children.push(starter);
    await until(() => existsSync(at("codebases/flags/first-up")));
    const second = await started("second");
    const gone = new Promise((resolve) => starter.once("exit", resolve));
    starter.kill("SIGKILL");
    await gone;
    await startSession({ argv: () => ["/bin/true"], cwd: root, timeoutMs: 30_000, install, isHostSession: true, environment: { HOME: join(base, "home") } });
    expect(PLACES.filter((place) => existsSync(at(place)))).toEqual(PLACES);
    go("second");
    expectHeld(await second.ended);
    expectNothingLeft();
  }, 60_000);
});

describe("the record of a run", () => {
  itInSandbox("says what the run may write and which repositories it holds, while it goes, and is gone with it", async () => {
    mkdirSync(at("codebases/app/.git/objects"), { recursive: true });
    const session = await started("first");
    const records = readdirSync("/var/tmp")
      .filter((name) => name.startsWith("duncan-session-"))
      .map((name) => join("/var/tmp", name, "run.json"))
      .filter((path) => existsSync(path))
      .map((path) => ({ path, record: JSON.parse(readFileSync(path, "utf-8")) as { written: string[]; repositories: string[] } }))
      .filter(({ record }) => record.written.includes(at("codebases")));
    expect(records).toHaveLength(1);
    expect(records[0].record).toMatchObject({ boot: readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim() });
    const placed = JSON.parse(readFileSync(join(records[0].path, "..", "placed.json"), "utf-8")) as { path: string; born?: number }[];
    expect(placed.length).toBeGreaterThan(0);
    for (const thing of placed) expect(thing.born).toBe(statSync(thing.path).birthtimeMs);
    expect(records[0].record.written).toEqual(expect.arrayContaining([at("codebases"), at("workspaces/main")]));
    expect(records[0].record.repositories).toEqual(expect.arrayContaining([at("codebases/app"), at("workspaces/main")]));
    go("first");
    await session.ended;
    expect(existsSync(records[0].path)).toBe(false);
  }, 60_000);
});

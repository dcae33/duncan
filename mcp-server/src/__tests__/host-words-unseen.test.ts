import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { appendEvent, readSession } from "../host/sessions";
import { startSession } from "../models/session";
import { runProcess } from "../utils/run-program";
import { assertBuildFresh } from "./helpers/built-command";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { openInstall } from "./helpers/open-sessions";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * Every account of a machine can read the arguments of every process, so what a person writes to a
 * session reaches its run on the input and stands on no command line.
 */

let base: string;
let root: string;
let hold: string;
let fake: FakeClaude;
let runs: HostRuns;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

let intervals: jest.SpyInstance;

beforeEach(() => {
  intervals = jest.spyOn(global, "setInterval");
  base = sandboxTestRoot("words-unseen");
  root = join(base, "install");
  // The stand-in, its log and its holding folder lie where a host's session reads and writes.
  const scratch = join(root, ".ai", "scratch");
  hold = join(scratch, "hold");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(hold, { recursive: true });
  mkdirSync(join(base, "home"));
  fake = makeFakeClaude(scratch);
  runs = createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined },
    program: [fake.program],
    environment: { FAKE_HOLD: hold, HOME: join(base, "home") },
  });
});

afterEach(async () => {
  release();
  await runs.endAll();
  // A run whose start threw, as a command line too long does, leaves its watches going.
  for (const { value } of intervals.mock.results) clearInterval(value as NodeJS.Timeout);
  intervals.mockRestore();
  rmSync(base, { recursive: true, force: true });
});

const held = (): string[] => readdirSync(hold).filter((name) => name.endsWith(".held"));

function release(): void {
  for (const name of held()) writeFileSync(join(hold, name.replace(".held", ".release")), "");
}

/** The stand-in's numbers are those of its own sandbox, so the next run's may be the same. */
const clearHold = (): void => readdirSync(hold).forEach((name) => rmSync(join(hold, name)));

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`no ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** The arguments of every process of the machine, as any of its accounts reads them. */
const commandLines = (): string[] =>
  readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        return [readFileSync(`/proc/${pid}/cmdline`, "utf-8").replaceAll("\0", " ")];
      } catch {
        return [];
      }
    });

const word = (): string => `unseen-${randomBytes(8).toString("hex")}`;

/** While the run is held: none of the machine's command lines holds the word, and the run's own are among those read. Answers what the run was given. */
async function heldRun(secret: string, count: number): Promise<string> {
  await until(() => held().length > 0 && fake.calls().length === count, "held run");
  const lines = commandLines();
  // The sandbox's program, the one inside that opens its doors, and the stand-in itself.
  expect(lines.filter((line) => line.includes(fake.program)).length).toBeGreaterThanOrEqual(3);
  expect(lines.filter((line) => line.includes(secret))).toEqual([]);
  expect(fake.calls()[count - 1].argv.join(" ")).not.toContain(secret);
  return String(fake.calls()[count - 1].input);
}

async function ended(): Promise<void> {
  release();
  await runs.idle();
  clearHold();
}

function started(words: string, project: string | null = "billing"): string {
  const answer = runs.start({ project, words });
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.id;
}

describe("what a person writes to a session", () => {
  itInSandbox("stands on no command line in a first message or a later one, and reaches the program on its input", async () => {
    const [first, later] = [word(), word()];
    const id = started(`Fix ${first}.`);
    expect(await heldRun(first, 1)).toBe(`The work is in the project billing.\n\nFix ${first}.`);
    await ended();

    expect(runs.send(id, `And ${later}.`)).toMatchObject({ waits: false });
    expect(await heldRun(later, 2)).toBe(`And ${later}.`);
    expect(fake.calls()[1].argv).toContain("--resume");
  });

  itInSandbox("stands on no command line in the message the host writes for a session to go on", async () => {
    const secret = word();
    const id = started("Deploy.", null);
    await heldRun(secret, 1);
    await until(() => readSession(root, id)?.running?.group !== undefined, "recorded group");
    process.kill(-Number(readSession(root, id)?.running?.group?.pid), "SIGKILL");
    await runs.idle();
    clearHold();
    expect(readSession(root, id)).toMatchObject({ state: "interrupted" });
    appendEvent(root, id, { run: 1, at: new Date().toISOString(), line: JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: `make ${secret}` } }] } }) });

    expect(runs.goOn(id)).toMatchObject({ waits: false });
    expect(await heldRun(secret, 2)).toContain(`The step that was open then was Bash: make ${secret}.`);
  });

  itInSandbox("may be longer than a command line takes", async () => {
    const secret = word();
    const words = `${secret} `.repeat(20_000);
    started(words, null);
    expect(await heldRun(secret, 1)).toBe(words);
  });
});

describe("a text handed to a program's starter", () => {
  // Each program is ended before its test is, so that a failing one leaves nothing running.
  const node = (script: string, input?: string): ReturnType<typeof runProcess> => runProcess([process.execPath, "-e", script], base, 8_000, {}, undefined, undefined, undefined, input === undefined ? {} : { input });

  it("is the program's whole input, which is closed after it", async () => {
    const result = await node("process.stdin.pipe(process.stdout)", "Fix the totals.\nThen stop.");
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, stdout: "Fix the totals.\nThen stop." });
  });

  it("does not end the starter when the program ends before it has read it", async () => {
    const result = await node("process.exit(3)", "x".repeat(8_000_000));
    expect(result).toMatchObject({ exitCode: 3, timedOut: false });
  });

  it("does not end the starter when there is no such program", async () => {
    const result = await runProcess([join(base, "none")], base, 8_000, {}, undefined, undefined, undefined, { input: "words" });
    expect(result.spawnError).toContain("ENOENT");
  });

  it("leaves a program that is given none with no input to wait for", async () => {
    const result = await node("process.stdout.write(String(require('node:fs').fstatSync(0).isCharacterDevice()))");
    expect(result.stdout).toBe("true");
  });

  it("reaches a session of a program Duncan does not know", async () => {
    const result = await startSession({
      argv: () => [process.execPath, "-e", "process.stdin.pipe(process.stdout)"],
      cwd: base,
      timeoutMs: 8_000,
      input: "the words",
      install: openInstall(join(base, "open")),
    });
    expect(result).toMatchObject({ exitCode: 0, stdout: "the words" });
  });
});

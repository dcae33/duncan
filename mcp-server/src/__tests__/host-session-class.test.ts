import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostRuns, type HostRuns } from "../host/runs";
import { createSession, readSession, sessionsFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** The class of a session: kept in its record and asked for by every run, as the stand-in program records its options. */

let base: string;
let root: string;
let fake: FakeClaude;
let runs: HostRuns;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-session-class-")));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  fake = makeFakeClaude(base);
  runs = createHostRuns({ install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program] });
});

afterEach(async () => {
  await runs.idle();
  rmSync(base, { recursive: true, force: true });
});

function startedSession(answer: ReturnType<HostRuns["start"]>): HostSessionRecord {
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session;
}

/** The model each run of the stand-in was started with, or null when none was named. */
const modelsAsked = (): (string | null)[] => fake.calls().map((call) => (call.argv.includes("--model") ? call.argv[call.argv.indexOf("--model") + 1] : null));

/** Start a session, let its first run end, send a second message and let that end. */
async function twoRuns(modelClass?: string): Promise<HostSessionRecord> {
  const { id } = startedSession(runs.start({ project: "billing", words: "Fix the totals.", ...(modelClass === undefined ? {} : { modelClass }) }));
  await runs.idle();
  runs.send(id, "And the taxes.");
  await runs.idle();
  return readSession(root, id) as HostSessionRecord;
}

describe("a session's class", () => {
  it.each([
    ["light", "haiku"],
    ["standard", "sonnet"],
    ["frontier", "opus"],
  ])("%s is kept in the record and names %s in the first run and the second", async (modelClass, name) => {
    const record = await twoRuns(modelClass);
    expect(record.modelClass).toBe(modelClass);
    expect(record.runs).toBe(2);
    expect(modelsAsked()).toEqual([name, name]);
  });

  it("is standard when the start names none", async () => {
    const record = await twoRuns();
    expect(record.modelClass).toBe("standard");
    expect(modelsAsked()).toEqual(["sonnet", "sonnet"]);
  });

  it("names in each run the name the install's model setting gives the class", async () => {
    writeFileSync(join(root, "config.json"), JSON.stringify({ models: { signIn: "subscription", names: { frontier: "claude-frontier-set-for-the-test" } } }));
    await twoRuns("frontier");
    expect(modelsAsked()).toEqual(["claude-frontier-set-for-the-test", "claude-frontier-set-for-the-test"]);
  });

  it("that is none of the classes is refused in words that name them, and nothing is made", () => {
    const answer = runs.start({ project: "billing", words: "Fix the totals.", modelClass: "huge" });
    expect(answer).toEqual({ refused: '"huge" is not a class of model: the classes are light, standard, frontier. No session was started.' });
    expect(existsSync(sessionsFolder(root)) ? readdirSync(sessionsFolder(root)) : []).toEqual([]);
    expect(fake.calls()).toEqual([]);
  });

  it("holds for the run a waiting message starts", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "One.", modelClass: "light" }));
    runs.send(id, "Two.");
    await runs.idle();
    await runs.idle();
    expect(readSession(root, id)?.runs).toBe(2);
    expect(modelsAsked()).toEqual(["haiku", "haiku"]);
  });
});

describe("a session from before, whose record names no class", () => {
  it("starts its next run with no model named, and its record is not given a class", async () => {
    const { id } = createSession(root, { project: null, firstWords: "From before." });
    updateSession(root, id, (record) => ({ ...record, runs: 1, conversation: "c-before" }));
    const file = join(sessionsFolder(root), id, "session.json");
    expect(JSON.parse(readFileSync(file, "utf-8"))).not.toHaveProperty("modelClass");
    runs.send(id, "Go on.");
    await runs.idle();
    expect(modelsAsked()).toEqual([null]);
    expect(readSession(root, id)?.runs).toBe(2);
    expect(JSON.parse(readFileSync(file, "utf-8"))).not.toHaveProperty("modelClass");
  });
});

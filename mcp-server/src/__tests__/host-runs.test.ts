import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askingFoldersOf, writeRequest } from "../host/asking";
import { CONVERSATION_LOST, HOST_RUN_LIMIT_MS, HostSettingError, LEFT_THE_LINE, NOTHING_TO_STOP, STOPPED_BEFORE_ITS_RUN, STOPPED_SENTENCE, createHostRuns, lastLineOf, type HostRuns, type HostRunsContext } from "../host/runs";
import { DEFAULT_SESSIONS_AT_ONCE, resolveSessionsAtOnce } from "../workspaces/part-settings";
import { conversationFolder, readEvents, readSent, readSession, sessionFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import type { SessionEnd } from "../models/spending";
import * as processGroup from "../utils/process-group";
import { isGroupAlive } from "../utils/process-group";
import { startTimeOf } from "../models/session";
import { loadSettings } from "../config-root";
import * as session from "../models/session";
import * as bubblewrap from "../sandbox/bubblewrap";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

jest.mock("../models/session", () => {
  const actual = jest.requireActual<typeof session>("../models/session");
  return { ...actual, startSession: jest.fn(actual.startSession) };
});
const started = jest.mocked(session.startSession);

jest.mock("../utils/process-group", () => {
  const actual = jest.requireActual<typeof processGroup>("../utils/process-group");
  return { ...actual, trackGroup: jest.fn(actual.trackGroup) };
});
const tracked = jest.mocked(processGroup.trackGroup);

jest.mock("../sandbox/bubblewrap", () => {
  const actual = jest.requireActual<typeof bubblewrap>("../sandbox/bubblewrap");
  return { ...actual, checkSandbox: jest.fn(actual.checkSandbox) };
});
const checkSandbox = jest.mocked(bubblewrap.checkSandbox);

let base: string;
let root: string;
let hold: string;
let fake: FakeClaude;
let runs: HostRuns;

function hostRuns(extra: Partial<HostRunsContext> = {}, environment: NodeJS.ProcessEnv = {}): HostRuns {
  return createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX },
    program: [fake.program],
    environment: { FAKE_HOLD: hold, ...environment },
    ...extra,
  });
}

beforeEach(() => {
  started.mockClear();
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-runs-")));
  root = join(base, "install");
  hold = join(base, "hold");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls:*)"], deny: ["Bash(git push:*)"] } }));
  mkdirSync(hold);
  fake = makeFakeClaude(base);
  runs = hostRuns();
});

afterEach(async () => {
  for (const name of readdirSync(hold).filter((file) => file.endsWith(".held"))) writeFileSync(join(hold, name.replace(".held", ".release")), "");
  await runs.idle();
  rmSync(base, { recursive: true, force: true });
});

/** Wait until a run of the stand-in holds before its result, and give the means to let it end. */
async function held(count = 1): Promise<{ pids: number[]; release: (pid: number) => void }> {
  const end = Date.now() + 10_000;
  const pids = (): number[] => readdirSync(hold).filter((name) => name.endsWith(".held")).map((name) => Number(name.split(".")[0]));
  while (pids().length < count) {
    if (Date.now() > end) throw new Error("no run held");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return { pids: pids(), release: (pid) => writeFileSync(join(hold, `${pid}.release`), "") };
}

/** Wait until the session's record shows what is asked of it. */
async function inRecord(id: string, shows: (record: HostSessionRecord | undefined) => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!shows(readSession(root, id))) {
    if (Date.now() > end) throw new Error("the record never showed it");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const releaseAll = async (): Promise<void> => {
  for (const pid of (await held()).pids) writeFileSync(join(hold, `${pid}.release`), "");
};

/** Whether the group is gone within the time given: an ended process is counted until the system has taken it away, which is a moment later under load. */
async function goneWithin(group: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (isGroupAlive(group) && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 25));
  return !isGroupAlive(group);
}

function startedSession(answer: ReturnType<HostRuns["start"]>): HostSessionRecord {
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session;
}

describe("a session starts with one run", () => {
  it("gives the run the install's root, the host's kind of session, its conversation's folder, the adapter's command line and the install's allow rules", async () => {
    const { id } = startedSession(runs.start({ project: "billing", words: "Fix the totals." }));
    await releaseAll();
    await runs.idle();
    const request = started.mock.calls[0][0];
    expect(request).toMatchObject({ cwd: root, isHostSession: true, conversationFolder: conversationFolder(root, id), timeoutMs: 2 ** 31 - 1, purpose: "a session of the host", install: { rootDir: root } });
    expect(request.follow).toEqual(expect.any(Function));
    const [call] = fake.calls();
    expect(call.argv.slice(0, 2)).toEqual(["-p", "--output-format"]);
    expect(call.input).toBe("The work is in the project billing.\n\nFix the totals.");
    expect(call.argv).toEqual(expect.arrayContaining(["stream-json", "--verbose", "--include-hook-events", "--permission-mode", "default", "--setting-sources", "project,local", "--strict-mcp-config", "--mcp-config", "--permission-prompt-tool", "--settings"]));
    expect(call.argv).not.toContain("--permission-prompts");
    expect(request.writable).toEqual([join(root, "assistant", "host", "sessions", id, "asked")]);
    expect(call.argv).not.toContain("--resume");
    expect(call.settings?.permissions).toEqual({ defaultMode: "default", allow: ["Bash(ls:*)"], deny: expect.any(Array) as string[] });
  });

  it("tells the agent the person's words alone when there is no project", async () => {
    runs.start({ project: null, words: "Look at the disk." });
    await releaseAll();
    await runs.idle();
    expect(fake.calls()[0].input).toBe("Look at the disk.");
  });

  it("writes every line of the run to the events in order, with the number of its run", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Hello." }));
    await releaseAll();
    await runs.idle();
    const events = readEvents(root, id);
    expect(events.map((event) => ("line" in event ? (JSON.parse(event.line) as { type: string; subtype?: string }) : null)).map((line) => `${String(line?.type)}/${String(line?.subtype)}`)).toEqual(["system/hook_started", "system/init", "result/success"]);
    expect(events.every((event) => event.run === 1)).toBe(true);
  });

  it("keeps the record at each moment: running, with the conversation once named, then how the run ended and what it said last", async () => {
    const { id } = startedSession(runs.start({ project: "billing", words: "Hello." }));
    expect(readSession(root, id)).toMatchObject({ state: "running", project: "billing", firstWords: "Hello." });
    const { pids } = await held();
    const during = readSession(root, id);
    expect(during).toMatchObject({ state: "running", runs: 1, conversation: `fake-${pids[0]}`, running: { number: 1, host: { pid: process.pid } } });
    expect(during?.running?.group?.pid).toEqual(expect.any(Number));
    await releaseAll();
    await runs.idle();
    const after = readSession(root, id);
    expect(after).toMatchObject({ state: "done", runs: 1, conversation: `fake-${pids[0]}`, lastEnd: { how: "answered" }, lastLine: "The port is 8080, set in src/config.json." });
    expect(after).not.toHaveProperty("running");
  });

  it("adds the tokens and the cost exactly as the run reported them", async () => {
    runs = hostRuns({}, { FAKE_COST: "0.37", FAKE_USAGE: JSON.stringify({ input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 }) });
    const { id } = startedSession(runs.start({ project: null, words: "Hello." }));
    await releaseAll();
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ tokens: { input: 1200, output: 340, cacheRead: 5000, cacheCreation: 800 }, costUsd: 0.37 });
  });

  it("takes for a session's last line the last line that says something, not the mark that closes a block of code", () => {
    expect(lastLineOf("The command I used:\n\n```\nnpm run export\n```\n")).toBe("npm run export");
    expect(lastLineOf("Done.\n\n")).toBe("Done.");
    expect(lastLineOf("\n")).toBeUndefined();
  });

  it("says a failed run's own words", async () => {
    runs = hostRuns({}, { FAKE_FAIL_WITH: "the model service is overloaded" });
    const { id } = startedSession(runs.start({ project: null, words: "Hello." }));
    await releaseAll();
    await runs.idle();
    expect(readSession(root, id)?.lastEnd).toMatchObject({ how: "failed", reason: "the model service is overloaded" });
  });

  it("says of a run the CLI ended for its cap that it was cut, in the host's words, not the CLI's unrelated ones", async () => {
    runs = hostRuns({}, { FAKE_FAIL_WITH: "", FAKE_SUBTYPE: "error_max_budget_usd" });
    const { id } = startedSession(runs.start({ project: null, words: "Hello." }));
    await releaseAll();
    await runs.idle();
    expect(readSession(root, id)?.lastEnd).toMatchObject({ how: "cut", reason: expect.stringMatching(/^the run reached the most a run may spend.*and was ended before its next step$/) });
  });
});

describe("the cost of a conversation", () => {
  const ends: SessionEnd[] = [];
  const counting = (cost: string): HostRuns =>
    hostRuns({ install: { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX, checkSpending: () => ({ allowed: true, ended: async (end: SessionEnd) => void ends.push(end) }) } }, { FAKE_COST: cost });

  beforeEach(() => {
    ends.length = 0;
  });

  async function oneRun(id: string | undefined, cost: string): Promise<string> {
    runs = counting(cost);
    const session = id === undefined ? startedSession(runs.start({ project: null, words: "First." })).id : id;
    if (id !== undefined) runs.send(id, "Again.");
    await held(id === undefined ? 1 : 2);
    await releaseAll();
    await runs.idle();
    return session;
  }

  it("is the total the conversation reported, while the run that continues it is counted for its increase alone", async () => {
    const id = await oneRun(undefined, "0.006");
    expect(readSession(root, id)).toMatchObject({ costUsd: 0.006, conversationCostUsd: 0.006 });
    await oneRun(id, "0.012");
    expect(started.mock.calls[0][0]).not.toHaveProperty("conversationCostUsd");
    expect(started.mock.calls[1][0].conversationCostUsd).toBe(0.006);
    expect(readSession(root, id)?.costUsd).toBeCloseTo(0.012, 9);
    expect(readSession(root, id)?.conversationCostUsd).toBe(0.012);
    expect(ends[0]).toEqual({ costUsd: 0.006, conversation: expect.any(String) as string });
    expect(ends[1].costUsd).toBeCloseTo(0.006, 9);
    expect(ends[1]).not.toHaveProperty("conversation");
  });

  it("counts whole a run that starts the conversation anew", async () => {
    runs = hostRuns({}, { FAKE_NO_SESSION: "1", FAKE_COST: "0.2" });
    const { id } = startedSession(runs.start({ project: null, words: "First." }));
    await releaseAll();
    await runs.idle();
    runs = hostRuns({}, { FAKE_NO_SESSION: "1", FAKE_COST: "0.3" });
    runs.send(id, "Again.");
    await held(2);
    await releaseAll();
    await runs.idle();
    expect(started.mock.calls[1][0]).not.toHaveProperty("conversationCostUsd");
    expect(readSession(root, id)?.costUsd).toBeCloseTo(0.5, 9);
    expect(readSession(root, id)?.conversationCostUsd).toBe(0.3);
  });

  it("changes nothing for a run that ends with no result", async () => {
    const id = await oneRun(undefined, "0.25");
    runs = counting("9");
    runs.send(id, "Again.");
    await held(2);
    await runs.stop(id);
    expect(readSession(root, id)).toMatchObject({ costUsd: 0.25, conversationCostUsd: 0.25, lastEnd: { how: "stopped" } });
  });

  it("reads a record that holds no total of its conversation as one whose conversation reported the session's cost so far", async () => {
    const id = await oneRun(undefined, "0.5");
    updateSession(root, id, ({ conversationCostUsd: _total, ...record }) => record);
    expect(readSession(root, id)).not.toHaveProperty("conversationCostUsd");
    await oneRun(id, "0.8");
    expect(started.mock.calls[1][0].conversationCostUsd).toBe(0.5);
    expect(readSession(root, id)).toMatchObject({ costUsd: 0.8, conversationCostUsd: 0.8 });
  });
});

describe("a start the starter refuses leaves a session that says so in the starter's own words", () => {
  async function refusedWith(prepare: () => void, extra: Partial<HostRunsContext> = {}): Promise<HostSessionRecord | undefined> {
    prepare();
    runs = hostRuns(extra);
    const { id } = startedSession(runs.start({ project: null, words: "Hello." }));
    await runs.idle();
    expect(fake.calls()).toEqual([]);
    const result = await started.mock.results[0].value;
    const record = readSession(root, id);
    expect(record?.lastEnd).toEqual({ how: "refused", at: expect.any(String) as string, reason: result.notStarted?.reason });
    expect(readEvents(root, id)).toEqual([{ run: 1, at: expect.any(String) as string, host: `The run was not started: ${String(result.notStarted?.reason)}` }]);
    return record;
  }

  it("by the limit", async () => {
    const record = await refusedWith(() => undefined, { install: { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX, checkSpending: () => "The day's limit of 5 dollars is reached." } });
    expect(record).toMatchObject({ state: "done", lastEnd: { reason: "The day's limit of 5 dollars is reached." } });
  });

  it("by the model setting", async () => {
    const record = await refusedWith(() => writeFileSync(join(root, "config.json"), JSON.stringify({ models: { signIn: "gateway" } })));
    expect(record?.lastEnd?.reason).toEqual(expect.any(String));
  });

  it("by a machine that cannot build the sandbox, in the trial's sentence", async () => {
    checkSandbox.mockReturnValueOnce({ available: false, reason: "invented reason", installLine: bubblewrap.INSTALL_LINE });
    const record = await refusedWith(() => undefined, { install: { rootDir: root, workspaces: [], checkSpending: () => undefined } });
    expect(record?.lastEnd?.reason).toMatch(/^This install is a trial of Duncan, since this machine cannot build the sandbox: invented reason\./);
  });
});

describe("a project that does not exist", () => {
  it.each(["orders", "../billing", "billing/../../x", ""])("starts nothing and says so: %p", (project) => {
    const answer = runs.start({ project, words: "Hello." });
    expect(answer).toEqual({ refused: `There is no project ${project} in this install: no session was started.` });
    expect(existsSync(join(root, "assistant", "host", "sessions"))).toBe(false);
    expect(started).not.toHaveBeenCalled();
  });
});

describe("what a run of the host writes for itself", () => {
  it("keeps the settings it gave the run beside the record", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Hello." }));
    await releaseAll();
    await runs.idle();
    expect(JSON.parse(readFileSync(join(root, "assistant", "host", "sessions", id, "run-settings.json"), "utf-8"))).toEqual({ permissions: { defaultMode: "default", allow: ["Bash(ls:*)"] } });
  });
});

describe("a second message, and one sent during a run", () => {
  const prompts = (): string[] => fake.calls().map((call) => String(call.input));
  const resumed = (): (string | undefined)[] => fake.calls().map((call) => (call.argv.includes("--resume") ? call.argv[call.argv.indexOf("--resume") + 1] : undefined));

  it("continues the same conversation, and its run is given the identifier and the words alone", async () => {
    const { id } = startedSession(runs.start({ project: "billing", words: "First." }));
    const first = (await held()).pids[0];
    await releaseAll();
    await runs.idle();
    expect(runs.send(id, "Second.")).toMatchObject({ waits: false, message: { text: "Second." } });
    await held(2);
    await releaseAll();
    await runs.idle();
    expect(prompts()).toEqual(["The work is in the project billing.\n\nFirst.", "Second."]);
    expect(resumed()).toEqual([undefined, `fake-${first}`]);
    expect(started.mock.calls[1][0].conversationFolder).toBe(started.mock.calls[0][0].conversationFolder);
    expect(readSession(root, id)).toMatchObject({ runs: 2, conversation: `fake-${first}`, waiting: [], state: "done" });
    expect(readEvents(root, id).filter((event) => event.run === 2).length).toBeGreaterThan(0);
  });

  it("keeps two messages sent during a run in the order they came, says they wait, and runs them after it, one run each", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "First." }));
    const { pids, release } = await held();
    const a = runs.send(id, "A.");
    const b = runs.send(id, "B.");
    expect([a, b]).toEqual([expect.objectContaining({ waits: true }), expect.objectContaining({ waits: true })]);
    expect(readSession(root, id)?.waiting.map((message) => message.text)).toEqual(["A.", "B."]);
    expect(readSession(root, id)?.state).toBe("running");
    release(pids[0]);
    const second = (await held(2)).pids.find((pid) => pid !== pids[0]) as number;
    expect(readSession(root, id)?.waiting.map((message) => message.text)).toEqual(["B."]);
    writeFileSync(join(hold, `${second}.release`), "");
    await held(3);
    await releaseAll();
    await runs.idle();
    expect(prompts()).toEqual(["First.", "A.", "B."]);
    expect(resumed()).toEqual([undefined, `fake-${pids[0]}`, `fake-${pids[0]}`]);
    expect(readSession(root, id)).toMatchObject({ runs: 3, waiting: [] });
  });

  it("never runs a message taken back while it waits, and leaves no trace of it in a run", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "First." }));
    await held();
    const kept = runs.send(id, "Kept.");
    const dropped = runs.send(id, "Dropped.");
    if (!("message" in dropped) || !("message" in kept)) throw new Error("not taken");
    expect(runs.takeBack(id, dropped.message.id)).toEqual({ takenBack: dropped.message.id });
    expect(runs.takeBack(id, dropped.message.id)).toEqual({ refused: `The message ${dropped.message.id} is not waiting in this session: it has run, or was taken back.` });
    await releaseAll();
    await held(2);
    await releaseAll();
    await runs.idle();
    expect(prompts()).toEqual(["First.", "Kept."]);
    expect(JSON.stringify(readEvents(root, id))).not.toContain("Dropped.");
    expect(runs.takeBack(id, kept.message.id)).toMatchObject({ refused: expect.stringContaining("is not waiting") as string });
  });

  it("keeps waiting, and loses none, the messages of a session whose run the starter refused, and runs them in order once it may", async () => {
    let refusing = true;
    runs = hostRuns({ install: { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX, checkSpending: () => (refusing ? "The day's limit is reached." : undefined) } });
    const { id } = startedSession(runs.start({ project: null, words: "First." }));
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "refused", reason: "The day's limit is reached." }, waiting: [{ text: "First." }] });
    expect(runs.send(id, "Second.")).toMatchObject({ waits: false });
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ lastEnd: { how: "refused" }, waiting: [{ text: "First." }, { text: "Second." }] });
    expect(fake.calls()).toEqual([]);
    refusing = false;
    runs.send(id, "Third.");
    for (let count = 1; count <= 3; count += 1) {
      await held(count);
      await releaseAll();
    }
    await runs.idle();
    expect(prompts()).toEqual(["First.", "Second.", "Third."]);
    expect(readSession(root, id)).toMatchObject({ waiting: [], lastEnd: { how: "answered" } });
  });

  it("starts the conversation anew, and says so, when no earlier run gave its identifier", async () => {
    runs = hostRuns({}, { FAKE_NO_SESSION: "1" });
    const { id } = startedSession(runs.start({ project: "billing", words: "First." }));
    await releaseAll();
    await runs.idle();
    expect(readSession(root, id)?.conversation).toBeNull();
    runs.send(id, "Second.");
    await held(2);
    await releaseAll();
    await runs.idle();
    expect(resumed()).toEqual([undefined, undefined]);
    expect(prompts()[1]).toBe("The work is in the project billing.\n\nSecond.");
    const note = "Run 2 starts the conversation anew: there is no earlier conversation of this session to continue.";
    expect(readSession(root, id)?.conversationNote).toBe(note);
    expect(readEvents(root, id)).toContainEqual({ run: 2, at: expect.any(String) as string, host: note });
  });

  it("starts the conversation anew with the same message, and says so, when the command line holds no record of the one to continue", async () => {
    runs = hostRuns({}, { FAKE_NO_CONVERSATION: "1", FAKE_COST: "0.2" });
    const { id } = startedSession(runs.start({ project: "billing", words: "First." }));
    await releaseAll();
    await runs.idle();
    const first = readSession(root, id)?.conversation;
    expect(first).not.toBeNull();
    runs.send(id, "Second.");
    await held(2);
    expect(readEvents(root, id)).toContainEqual({ run: 2, at: expect.any(String) as string, host: CONVERSATION_LOST });
    await releaseAll();
    await runs.idle();
    expect(resumed()).toEqual([undefined, first, undefined]);
    expect(prompts()[2]).toBe("The work is in the project billing.\n\nSecond.");
    const record = readSession(root, id);
    expect(record).toMatchObject({ runs: 3, waiting: [], lastEnd: { how: "answered" }, conversationNote: "Run 3 starts the conversation anew: there is no earlier conversation of this session to continue." });
    expect(record?.conversation).not.toBe(first);
    expect(record?.costUsd).toBeCloseTo(0.4, 9);
  });

  it("refuses a message, and a taking back, for a session that is not there", () => {
    expect(runs.send("f".repeat(32), "Hello.")).toEqual({ refused: `There is no session ${"f".repeat(32)} in this host.` });
    expect(runs.send("../x", "Hello.")).toEqual({ refused: "There is no session ../x in this host." });
    expect(runs.takeBack("f".repeat(32), "m")).toEqual({ refused: `There is no session ${"f".repeat(32)} in this host.` });
    expect(started).not.toHaveBeenCalled();
  });
});

describe("the process group of a run", () => {
  const actual = jest.requireActual<typeof processGroup>("../utils/process-group");
  const later = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const groupOf = async (id: string, expected: number): Promise<unknown> => {
    const end = Date.now() + 5_000;
    while (readSession(root, id)?.running?.group?.pid !== expected && Date.now() < end) await later(25);
    return readSession(root, id)?.running?.group;
  };

  it("is recorded also when the file that names it comes after the last line the run says", async () => {
    tracked.mockImplementationOnce(async (group, pidFile) => {
      await later(600);
      await actual.trackGroup(group, pidFile);
    });
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    const { pids } = await held();
    const recorded = await groupOf(id, pids[0]);
    const startedAt = startTimeOf(pids[0]);
    // Released before anything is expected, so that a failure leaves no run held.
    await releaseAll();
    await runs.idle();
    expect(recorded).toEqual({ pid: pids[0], processStarted: startedAt });
  });

  it("is tried again, and said once, where the record cannot be written, and the host stays", async () => {
    let name: () => void = () => {};
    const named = new Promise<void>((resolve) => (name = resolve));
    tracked.mockImplementationOnce(async (group, pidFile) => {
      await named;
      await actual.trackGroup(group, pidFile);
    });
    const logged = jest.spyOn(console, "error").mockImplementation(() => {});
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    const { pids } = await held();
    await later(100);
    // The record is written beside and renamed over: a folder in the way of the file beside it fails the write, as a full disk does.
    const inTheWay = join(sessionFolder(root, id), `session.json.${process.pid}.next`);
    mkdirSync(inTheWay);
    name();
    await later(500);
    const during = readSession(root, id)?.running;
    const said = logged.mock.calls.map((call) => String(call[0]));
    rmSync(inTheWay, { recursive: true });
    const recorded = await groupOf(id, pids[0]);
    await releaseAll();
    await runs.idle();
    logged.mockRestore();
    expect(during).not.toHaveProperty("group");
    expect(said).toEqual([expect.stringMatching(/process group of a run could not be recorded.*EISDIR/)]);
    expect(recorded).toMatchObject({ pid: pids[0] });
  });

  it("is never taken from the file an earlier run left behind", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "First." }));
    await releaseAll();
    await runs.idle();
    // As a host that was killed leaves it: the number may be another program's by now, here this test's own.
    writeFileSync(join(sessionFolder(root, id), "run.pid"), `${process.pid}\n`);
    started.mockImplementationOnce(async (request) => {
      await later(600);
      return jest.requireActual<typeof session>("../models/session").startSession(request);
    });
    runs.send(id, "Again.");
    await later(400);
    const beforeItStarted = readSession(root, id)?.running;
    const { pids } = await held(2);
    const second = fake.calls()[1].pid;
    const recorded = await groupOf(id, second);
    for (const pid of pids) writeFileSync(join(hold, `${pid}.release`), "");
    await runs.idle();
    expect(beforeItStarted).toMatchObject({ number: 2 });
    expect(beforeItStarted).not.toHaveProperty("group");
    expect(recorded).toMatchObject({ pid: second });
  });
});

describe("a write that fails, as on a full disk", () => {
  const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 8_000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error(`waited for ${what}`);
      await pause(25);
    }
  }
  let said: string[];
  let faults: (() => void)[];
  beforeEach(() => {
    said = [];
    faults = [];
    jest.spyOn(console, "error").mockImplementation((...words) => void said.push(words.join(" ")));
  });
  afterEach(async () => {
    for (const mend of faults) mend();
    // Each run that gets its turn is let go too, so that a failing case leaves none held.
    const releasing = setInterval(() => readdirSync(hold).filter((file) => file.endsWith(".held")).forEach((file) => writeFileSync(join(hold, file.replace(".held", ".release")), "")), 50);
    await runs.idle();
    clearInterval(releasing);
    jest.mocked(console.error).mockRestore();
  });

  /** The record is written beside and renamed over: a folder in the way of the file beside it fails the write. */
  const blockRecord = (id: string): (() => void) => {
    const inTheWay = join(sessionFolder(root, id), `session.json.${process.pid}.next`);
    mkdirSync(inTheWay);
    const mend = (): void => rmSync(inTheWay, { recursive: true, force: true });
    faults.push(mend);
    return mend;
  };
  const blockEvents = (id: string): (() => void) => {
    const events = join(sessionFolder(root, id), "events.jsonl");
    if (existsSync(events)) renameSync(events, `${events}.aside`);
    mkdirSync(events);
    let isMended = false;
    const mend = (): void => {
      if (isMended) return;
      isMended = true;
      rmSync(events, { recursive: true });
      if (existsSync(`${events}.aside`)) renameSync(`${events}.aside`, events);
    };
    faults.push(mend);
    return mend;
  };
  const ask = (id: string, step: string): void => void writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: step, tool: "Bash", input: { command: "ls" } });
  const heldOf = (id: string): string[] => (readSession(root, id)?.held ?? []).map((step) => step.id);
  const hostLines = (id: string): string[] => readEvents(root, id).flatMap((event) => ("host" in event ? [event.host] : []));

  /** A session that waits its turn behind a held run, with its record blocked. */
  async function blockedInLine(): Promise<{ id: string; mend: () => void }> {
    runs = hostRuns({ atOnce: { count: 1 } });
    startedSession(runs.start({ project: null, words: "One." }));
    await held(1);
    const { id } = startedSession(runs.start({ project: null, words: "Two." }));
    return { id, mend: blockRecord(id) };
  }

  it("answers a stop of a session in the line that it left, and writes its record once it can", async () => {
    const { id, mend } = await blockedInLine();
    expect(await runs.stop(id)).toEqual({ stopped: true, sentence: LEFT_THE_LINE });
    expect(readSession(root, id)).toMatchObject({ state: "waiting-turn" });
    expect(said.join()).toContain("could not be recorded");
    mend();
    await until(() => readSession(root, id)?.state === "done", "the record");
    expect(readSession(root, id)).toMatchObject({ lastEnd: { how: "stopped", reason: LEFT_THE_LINE }, waiting: [{ text: "Two." }] });
    expect(readSession(root, id)).not.toHaveProperty("place");
    expect(hostLines(id)).toEqual([LEFT_THE_LINE]);
  });

  it("does not write that late over the end of a run the session has had since", async () => {
    const { id, mend } = await blockedInLine();
    await runs.stop(id);
    mend();
    // As a later run would leave the record, set here so that no timing is in it.
    updateSession(root, id, ({ place: _place, ...record }) => ({ ...record, state: "done", lastEnd: { how: "answered", at: new Date().toISOString() } }));
    await pause(1_200);
    expect(readSession(root, id)?.lastEnd?.how).toBe("answered");
    expect(hostLines(id)).toEqual([]);
  });

  it("does not write that late over a session that has a place again by then", async () => {
    const { id, mend } = await blockedInLine();
    await runs.stop(id);
    mend();
    expect(runs.send(id, "And this.")).toMatchObject({ waits: true });
    await pause(1_200);
    expect(readSession(root, id)).toMatchObject({ state: "waiting-turn", place: 1 });
    expect(readSession(root, id)).not.toHaveProperty("lastEnd");
    expect(hostLines(id)).toEqual([]);
  });

  it("does not end the host through the watch of what a session asks, and no request is lost", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    await held();
    const mend = blockRecord(id);
    ask(id, "step-1");
    await pause(700);
    expect(heldOf(id)).toEqual([]);
    expect(said.filter((line) => line.includes("could not be recorded") && line.includes("asks"))).toHaveLength(1);
    mend();
    await until(() => heldOf(id).length > 0, "the request held");
    expect(heldOf(id)).toEqual(["step-1"]);
    expect(readSession(root, id)?.state).toBe("waiting-for-person");
    runs.approvals.answerStep(id, "step-1", { decision: "allow" });
    await releaseAll();
    await runs.idle();
  });

  it("holds a request once where only its line in the events cannot be written, and writes the line later", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    await held();
    const mend = blockEvents(id);
    ask(id, "step-1");
    await pause(700);
    expect(heldOf(id)).toEqual(["step-1"]);
    mend();
    runs.approvals.answerStep(id, "step-1", { decision: "allow" });
    expect(hostLines(id)).toEqual([expect.stringContaining("asks to use Bash"), expect.stringContaining("allowed Bash")]);
    await releaseAll();
    await runs.idle();
  });

  it("does not end the host through the lines of a run's output, which are written once it can", async () => {
    let mendRecord: () => void = () => {};
    let mendEvents: () => void = () => {};
    started.mockImplementationOnce((request) => {
      const id = String(request.settingsPath).split("/").at(-2) as string;
      mendRecord = blockRecord(id);
      mendEvents = blockEvents(id);
      return jest.requireActual<typeof session>("../models/session").startSession(request);
    });
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    const { pids } = await held();
    await pause(400);
    expect(said.filter((line) => line.includes("events of a session"))).toHaveLength(1);
    mendRecord();
    mendEvents();
    await releaseAll();
    await runs.idle();
    const lines = readEvents(root, id).flatMap((event) => ("line" in event ? [JSON.parse(event.line) as { subtype?: string; type: string }] : []));
    expect(lines.map((line) => line.subtype ?? line.type)).toEqual(["hook_started", "init", "success"]);
    expect(readSession(root, id)?.conversation).toBe(`fake-${pids[0]}`);
  });

  it("does not end the host through the record at a run's end, which is tried until it is written", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    await held();
    ask(id, "step-1");
    await until(() => heldOf(id).length > 0, "the request held");
    const mend = blockRecord(id);
    await releaseAll();
    await pause(1_500);
    expect(readSession(root, id)?.state).toBe("waiting-for-person");
    expect(said.filter((line) => line.includes("end of a run"))).toHaveLength(1);
    mend();
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
    expect(readSession(root, id)).not.toHaveProperty("running");
    expect(readSession(root, id)).not.toHaveProperty("held");
    expect(hostLines(id).filter((line) => line.includes("was dropped"))).toHaveLength(1);
  });

  it("answers a second stop of that session as the first, and gives it to the pages as out of the line", async () => {
    const { id, mend } = await blockedInLine();
    const inLine = (): HostSessionRecord => readSession(root, id) as HostSessionRecord;
    expect(runs.asItStands?.(inLine())).toEqual(inLine());
    await runs.stop(id);
    expect(await runs.stop(id)).toEqual({ stopped: true, sentence: LEFT_THE_LINE });
    const shown = runs.asItStands?.(inLine());
    expect(shown).toMatchObject({ state: "done", lastEnd: { how: "stopped", reason: LEFT_THE_LINE } });
    expect(shown).not.toHaveProperty("place");
    mend();
    await until(() => inLine().state === "done", "the record");
    expect(runs.asItStands?.(inLine())).toEqual(inLine());
    expect(await runs.stop(id)).toEqual({ stopped: false, sentence: NOTHING_TO_STOP });
    expect(hostLines(id)).toEqual([LEFT_THE_LINE]);
  });

  it("ends the runs that go also where the record of a session in the line cannot be written, and says it", async () => {
    runs = hostRuns({ atOnce: { count: 1 } });
    const { id: first } = startedSession(runs.start({ project: null, words: "One." }));
    const { pids } = await held(1);
    const { id: second } = startedSession(runs.start({ project: null, words: "Two." }));
    const { id: third } = startedSession(runs.start({ project: null, words: "Three." }));
    blockRecord(second);
    await runs.endAll();
    expect(await goneWithin(pids[0], 5_000)).toBe(true);
    expect(readSession(root, first)).toMatchObject({ state: "interrupted" });
    expect(readSession(root, third)).toMatchObject({ state: "done" });
    expect(said.join()).toContain("could not be recorded");
  }, 20_000);

  describe("at a run's start", () => {
    let one: HostRuns;
    let looks = 0;
    let onManyLooks = (): void => {};
    beforeEach(() => {
      looks = 0;
      onManyLooks = () => {};
      one = hostRuns({
        atOnce: { count: 1 },
        now: () => {
          looks += 1;
          // Without a wait the tries follow each other for ever: the fault is taken away, so that the test can fail.
          if (looks === 2_000) onManyLooks();
          return new Date();
        },
      });
    });
    afterEach(async () => {
      for (const mend of faults) mend();
      const ending = one.endAll();
      for (const name of readdirSync(hold).filter((file) => file.endsWith(".held"))) writeFileSync(join(hold, name.replace(".held", ".release")), "");
      await ending;
    });
    const begin = (words: string): string => startedSession(one.start({ project: null, words })).id;
    const isSaid = (): boolean => said.some((line) => line.includes("start of a run"));
    const waitingOf = (id: string): string[] => (readSession(root, id)?.waiting ?? []).map((message) => message.text);
    const ranWith = (words: string): number => fake.calls().filter((call) => call.input === words).length;
    /** The first session at work, the others behind it, and the record of the second one not writable when its turn comes. */
    async function blockedStart(...others: string[]): Promise<{ ids: string[]; mend: () => void }> {
      begin("First.");
      const ids = others.map(begin);
      await held();
      const mend = blockRecord(ids[0]);
      onManyLooks = mend;
      looks = 0;
      await releaseAll();
      await until(isSaid, "the word on the start");
      return { ids, mend };
    }
    const letRun = async (words: string): Promise<void> => {
      await until(() => ranWith(words) > 0, `the run of ${words}`);
      await until(() => readdirSync(hold).some((name) => name.endsWith(".held")), "a held run");
      await pause(100);
      await releaseAll();
    };

    it("waits before it tries again, so that the host goes on answering, and loses no message", async () => {
      const { ids, mend } = await blockedStart("Second.");
      await pause(1_200);
      expect(looks).toBeLessThan(200);
      expect(said.filter((line) => line.includes("start of a run"))).toHaveLength(1);
      expect(waitingOf(ids[0])).toEqual(["Second."]);
      mend();
      await letRun("Second.");
      await one.idle();
      expect(readSession(root, ids[0])).toMatchObject({ state: "done", runs: 1, waiting: [] });
    });

    it("lets the sessions behind it have their turn, and stays, where its place cannot be written either", async () => {
      const { ids, mend } = await blockedStart("Second.", "Third.");
      await letRun("Third.");
      await until(() => readSession(root, ids[1])?.state === "done", "the third session's end");
      expect(ranWith("Second.")).toBe(0);
      mend();
      await letRun("Second.");
      await one.idle();
      expect(readSession(root, ids[0])).toMatchObject({ state: "done", waiting: [] });
      expect(ranWith("Second.")).toBe(1);
    });

    it("holds a stop given while it waits: the run does not start, the message still waits and the session says stopped", async () => {
      const { ids, mend } = await blockedStart("Second.");
      expect(await one.stop(ids[0])).toEqual({ stopped: true, sentence: STOPPED_BEFORE_ITS_RUN });
      mend();
      await pause(1_500);
      expect(ranWith("Second.")).toBe(0);
      expect(waitingOf(ids[0])).toEqual(["Second."]);
      expect(readSession(root, ids[0])).toMatchObject({ state: "done", lastEnd: { how: "stopped", reason: STOPPED_BEFORE_ITS_RUN } });
      expect(readSession(root, ids[0])).not.toHaveProperty("place");
      one.send(ids[0], "Go on.");
      await letRun("Second.");
    });

    it("tries again also where the session's run before was stopped", async () => {
      const id = begin("Second.");
      await held();
      await one.stop(id);
      for (const name of readdirSync(hold)) rmSync(join(hold, name));
      begin("First.");
      await held();
      one.send(id, "Once more.");
      const mend = blockRecord(id);
      onManyLooks = mend;
      await releaseAll();
      await until(isSaid, "the word on the start");
      mend();
      await letRun("Once more.");
      await one.idle();
      expect(readSession(root, id)).toMatchObject({ state: "done", waiting: [], lastEnd: { how: "answered" } });
    });

    it("leaves a session whose message was taken back meanwhile done and not in a line", async () => {
      const { ids, mend } = await blockedStart("Second.");
      mend();
      const [message] = readSession(root, ids[0])?.waiting ?? [];
      expect(one.takeBack(ids[0], message.id)).toEqual({ takenBack: message.id });
      await until(() => readSession(root, ids[0])?.state === "done", "the session done");
      expect(readSession(root, ids[0])).not.toHaveProperty("place");
      expect(ranWith("Second.")).toBe(0);
    });

    it("loses no message where the record is written and the list of the sent ones is not", async () => {
      begin("First.");
      const id = begin("Second.");
      await held();
      const sent = join(sessionFolder(root, id), "sent.jsonl");
      mkdirSync(sent);
      faults.push(() => {
        if (existsSync(sent) && statSync(sent).isDirectory()) rmSync(sent, { recursive: true });
      });
      await releaseAll();
      await until(isSaid, "the word on the start");
      expect(waitingOf(id)).toEqual(["Second."]);
      expect(readSession(root, id)).not.toHaveProperty("running");
      rmSync(sent, { recursive: true });
      await letRun("Second.");
      await one.idle();
      expect(readSession(root, id)).toMatchObject({ state: "done", runs: 1, waiting: [] });
      expect(ranWith("Second.")).toBe(1);
      expect(readSent(root, id).map((message) => message.text)).toEqual(["Second."]);
    });
  });

  it("does not hold the host's end where the record still cannot be written", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    await held();
    blockRecord(id);
    await releaseAll();
    await pause(700);
    const before = Date.now();
    await runs.endAll();
    expect(Date.now() - before).toBeLessThan(3_000);
  });
});

describe("a fault the starter does not answer for", () => {
  let said: string[];
  beforeEach(() => {
    said = [];
    jest.spyOn(console, "error").mockImplementation((...words) => void said.push(words.join(" ")));
  });
  afterEach(() => void jest.mocked(console.error).mockRestore());

  it("ends the run as failed with its sentence, and what waits goes on the person's next word", async () => {
    let fail: (error: Error) => void = () => {};
    started.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    const { id } = startedSession(runs.start({ project: null, words: "One." }));
    runs.send(id, "Two.");
    fail(new Error("ENOSPC: no space left"));
    await runs.idle();
    const record = readSession(root, id);
    expect(record).toMatchObject({ state: "done", lastEnd: { how: "failed", reason: "The run ended by a fault of the host (ENOSPC: no space left). Its message can be sent again. What waits is held until you send a message." }, waiting: [{ text: "Two." }] });
    expect(record).not.toHaveProperty("running");
    expect(started).toHaveBeenCalledTimes(1);
    // The run's own end took it, so the host has nothing to say of a fault it did not answer for.
    expect(said).toEqual([]);
    runs.send(id, "Three.");
    for (let turn = 0; turn < 2; turn += 1) {
      const { pids, release } = await held(turn + 1);
      pids.forEach(release);
    }
    await runs.idle();
    expect(fake.calls().map((call) => call.input)).toEqual(["Two.", "Three."]);
  });

  it("says nothing of held messages where none waits", async () => {
    started.mockImplementationOnce(() => Promise.reject(new Error("ENOSPC: no space left")));
    const { id } = startedSession(runs.start({ project: null, words: "One." }));
    await runs.idle();
    expect(readSession(root, id)?.lastEnd?.reason).toBe("The run ended by a fault of the host (ENOSPC: no space left). Its message can be sent again.");
  });

  it("before the start leaves no clock going", async () => {
    let looks = 0;
    runs = hostRuns({ tickMs: 5, now: () => (looks++, new Date()) });
    const { id } = startedSession(runs.start({ project: null, words: "One." }));
    const { pids, release } = await held(1);
    pids.forEach(release);
    await runs.idle();
    // Where the last run's process was noted, something that cannot be taken away stands now.
    mkdirSync(join(sessionFolder(root, id), "run.pid", "in-the-way"), { recursive: true });
    runs.send(id, "Two.");
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "failed" } });
    const after = looks;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(looks).toBe(after);
  });

  it("after the start leaves no session running, and rejects nothing the host does not take", async () => {
    let isBroken = false;
    runs = hostRuns({
      now: () => {
        if (!isBroken) return new Date();
        isBroken = false;
        throw new Error("a clock that fails");
      },
    });
    started.mockImplementationOnce(async () => {
      // The next thing the run asks for after its start is the time.
      queueMicrotask(() => queueMicrotask(() => (isBroken = true)));
      return { stdout: "", stderr: "", exitCode: 0, timedOut: false, interrupted: false, signInFound: "not-proven" };
    });
    const { id } = startedSession(runs.start({ project: null, words: "One." }));
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "failed", reason: expect.stringContaining("a clock that fails") as string } });
    expect(readSession(root, id)).not.toHaveProperty("running");
    expect(said).toEqual([expect.stringContaining("a clock that fails")]);
  });
});

describe("a stop", () => {
  const beats = (file: string): number => (existsSync(file) ? readFileSync(file, "utf-8").split("\n").length : 0);
  async function grows(file: string): Promise<boolean> {
    const before = beats(file);
    await new Promise((resolve) => setTimeout(resolve, 600));
    return beats(file) > before;
  }

  it("ends the run at work and the program it started in the background, keeps the conversation and says stopped", async () => {
    const heart = join(base, "beats");
    runs = hostRuns({}, { FAKE_CHILD: heart });
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    const { pids } = await held();
    const group = readSession(root, id)?.running?.group?.pid as number;
    expect(group).toBe(pids[0]);
    expect(await grows(heart)).toBe(true);
    expect(await runs.stop(id)).toEqual({ stopped: true, sentence: STOPPED_SENTENCE });
    expect(await goneWithin(group, 5_000)).toBe(true);
    expect(await grows(heart)).toBe(false);
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "stopped" }, conversation: `fake-${pids[0]}` });
    expect(readSession(root, id)).not.toHaveProperty("running");
    expect(readEvents(root, id).at(-1)).toEqual({ run: 1, at: expect.any(String) as string, host: STOPPED_SENTENCE });
  });

  it("is followed by a message that continues the conversation as any other", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    const { pids } = await held();
    // The stand-in holds before the host need have read its first line, which names the conversation: the record says when it has.
    await inRecord(id, (record) => record?.conversation === `fake-${pids[0]}`);
    await runs.stop(id);
    runs.send(id, "Go on differently.");
    await held(2);
    await releaseAll();
    await runs.idle();
    const { argv: second, input } = fake.calls()[1];
    expect(input).toBe("Go on differently.");
    expect(second[second.indexOf("--resume") + 1]).toBe(`fake-${pids[0]}`);
    expect(readSession(root, id)?.lastEnd?.how).toBe("answered");
  });

  it("starts none of the messages that waited, which stay waiting", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    await held();
    runs.send(id, "Then this.");
    await runs.stop(id);
    await runs.idle();
    expect(fake.calls()).toHaveLength(1);
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "stopped" }, waiting: [{ text: "Then this." }] });
  });

  it("changes nothing where no run is going, and says so", async () => {
    const { id } = startedSession(runs.start({ project: null, words: "Work." }));
    await releaseAll();
    await runs.idle();
    const before = readSession(root, id);
    expect(await runs.stop(id)).toEqual({ stopped: false, sentence: NOTHING_TO_STOP });
    expect(readSession(root, id)).toEqual(before);
    expect(await runs.stop("e".repeat(32))).toEqual({ stopped: false, sentence: `There is no session ${"e".repeat(32)} in this host.` });
  });
});

describe("at most three at once", () => {
  const firstWordsRun = (): string[] => fake.calls().map((call) => String(call.input));

  async function releaseBy(words: string): Promise<void> {
    const call = fake.calls().find((entry) => entry.input === words);
    if (call === undefined) throw new Error(`no run of ${words}`);
    writeFileSync(join(hold, `${call.pid}.release`), "");
  }

  async function until(condition: () => boolean): Promise<void> {
    const end = Date.now() + 10_000;
    while (!condition()) {
      if (Date.now() > end) throw new Error("waited too long");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  it("makes a fourth session wait its turn, says where it stands, and starts it when one ends", async () => {
    const ids = ["One.", "Two.", "Three.", "Four."].map((words) => startedSession(runs.start({ project: null, words })).id);
    await held(3);
    expect(ids.map((id) => readSession(root, id)?.state)).toEqual(["running", "running", "running", "waiting-turn"]);
    expect(readSession(root, ids[3])).toMatchObject({ place: 1, waiting: [{ text: "Four." }] });
    expect(fake.calls()).toHaveLength(3);
    await releaseBy("Two.");
    await held(4);
    expect(firstWordsRun()).toEqual(expect.arrayContaining(["One.", "Two.", "Three.", "Four."]));
    expect(readSession(root, ids[3])).toMatchObject({ state: "running" });
    expect(readSession(root, ids[3])).not.toHaveProperty("place");
  });

  it("starts the line oldest first, each in the place it took", async () => {
    runs = hostRuns({ atOnce: { count: 1 } });
    const ids = ["One.", "Two.", "Three."].map((words) => startedSession(runs.start({ project: null, words })).id);
    await held(1);
    expect([readSession(root, ids[1])?.place, readSession(root, ids[2])?.place]).toEqual([1, 2]);
    await releaseBy("One.");
    await held(2);
    expect(readSession(root, ids[2])?.place).toBe(1);
    await releaseBy("Two.");
    await held(3);
    await releaseBy("Three.");
    await runs.idle();
    expect(firstWordsRun()).toEqual(["One.", "Two.", "Three."]);
  });

  it("puts a session's next message in the line only once its own run has ended, behind those already waiting", async () => {
    runs = hostRuns({ atOnce: { count: 1 } });
    const first = startedSession(runs.start({ project: null, words: "One." })).id;
    await held(1);
    startedSession(runs.start({ project: null, words: "Two." }));
    expect(runs.send(first, "One, again.")).toMatchObject({ waits: true });
    expect(readSession(root, first)).toMatchObject({ state: "running" });
    expect(readSession(root, first)).not.toHaveProperty("place");
    await releaseBy("One.");
    await held(2);
    await until(() => readSession(root, first)?.state === "waiting-turn");
    expect(readSession(root, first)?.place).toBe(1);
    await releaseBy("Two.");
    await held(3);
    await releaseBy("One, again.");
    await runs.idle();
    expect(firstWordsRun()).toEqual(["One.", "Two.", "One, again."]);
  });

  it("takes a session that waits its turn out of the line on a stop, its messages still waiting", async () => {
    runs = hostRuns({ atOnce: { count: 1 } });
    startedSession(runs.start({ project: null, words: "One." }));
    await held(1);
    const second = startedSession(runs.start({ project: null, words: "Two." })).id;
    const third = startedSession(runs.start({ project: null, words: "Three." })).id;
    expect(await runs.stop(second)).toEqual({ stopped: true, sentence: LEFT_THE_LINE });
    expect(readSession(root, second)).toMatchObject({ state: "done", lastEnd: { how: "stopped", reason: LEFT_THE_LINE }, waiting: [{ text: "Two." }] });
    expect(readSession(root, second)).not.toHaveProperty("place");
    expect(readSession(root, third)?.place).toBe(1);
    await releaseBy("One.");
    await held(2);
    await releaseBy("Three.");
    await runs.idle();
    expect(firstWordsRun()).toEqual(["One.", "Three."]);
  });

  it("reads the setting from the install's config.json, gives it its default, and refuses a wrong value in plain words", () => {
    expect(DEFAULT_SESSIONS_AT_ONCE).toBe(3);
    expect(resolveSessionsAtOnce(loadSettings(root).hostSessionsAtOnce)).toEqual({ count: 3 });
    writeFileSync(join(root, "config.json"), JSON.stringify({ hostSessionsAtOnce: 5 }));
    expect(resolveSessionsAtOnce(loadSettings(root).hostSessionsAtOnce)).toEqual({ count: 5 });
    for (const wrong of [0, -1, 2.5, "3", true, [3]]) {
      const read = resolveSessionsAtOnce(wrong);
      expect(read).toEqual({ problem: `hostSessionsAtOnce in config.json is ${JSON.stringify(wrong)}: it must be a whole number of at least 1, the most sessions the host runs at once (3 when it is not set).` });
      expect(() => hostRuns({ atOnce: read })).toThrow(HostSettingError);
    }
  });
});

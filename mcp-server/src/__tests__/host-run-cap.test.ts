import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentPidSpace } from "../heavy/registry";
import { recoverSessions } from "../host/recovery";
import { CAP_NEEDS_GO_ON, NOT_A_CAP, NO_CAP_ON_SUBSCRIPTION, createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { appendEvent, createSession, readEvents, readSession, sessionFolder, sessionRecordSchema, sessionsFolder, updateSession, type EndedRun, type HostSessionRecord } from "../host/sessions";
import { writeSpendingLimit } from "../models/limit";
import * as session from "../models/session";
import * as modelSetting from "../workspaces/model-setting";
import { isGroupAlive } from "../utils/process-group";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

jest.mock("../models/session", () => {
  const actual = jest.requireActual<typeof session>("../models/session");
  return { ...actual, startSession: jest.fn(actual.startSession) };
});
const started = jest.mocked(session.startSession);
const actualStart = jest.requireActual<typeof session>("../models/session").startSession;

jest.mock("../workspaces/model-setting", () => {
  const actual = jest.requireActual<typeof modelSetting>("../workspaces/model-setting");
  return { ...actual, readModelSetting: jest.fn(actual.readModelSetting) };
});
const settingRead = jest.mocked(modelSetting.readModelSetting);

jest.setTimeout(30_000);

let base: string;
let root: string;
let hold: string;
let keyFile: string;
let fake: FakeClaude;
let runs: HostRuns;
const made: HostRuns[] = [];

const setModels = (models: unknown): void => writeFileSync(join(root, "config.json"), JSON.stringify(models === undefined ? {} : { models }));
const onKey = (): void => setModels({ signIn: "key", credentialFile: keyFile });
const onSubscription = (): void => setModels(undefined);

/** A host of this install; with a limit, the install's own check on spending runs, else nothing is counted. */
function hostRuns(extra: Partial<HostRunsContext> = {}, environment: NodeJS.ProcessEnv = {}, withLimit = false): HostRuns {
  const host = createHostRuns({
    install: { rootDir: root, workspaces: [], ...(withLimit ? {} : { checkSpending: () => undefined }), ...OUTSIDE_SANDBOX },
    program: [fake.program],
    environment: { FAKE_HOLD: hold, ...environment },
    ...extra,
  });
  made.push(host);
  return host;
}

beforeEach(() => {
  started.mockReset().mockImplementation(actualStart);
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-run-cap-")));
  root = join(base, "install");
  hold = join(base, "hold");
  keyFile = join(base, "key");
  mkdirSync(root);
  mkdirSync(hold);
  writeFileSync(keyFile, "sk-a-key-of-the-test-only\n", { mode: 0o600 });
  onKey();
  fake = makeFakeClaude(base);
  runs = hostRuns();
});

afterEach(async () => {
  const letGo = setInterval(releaseHeld, 20);
  for (const host of made.splice(0)) await host.endAll();
  clearInterval(letGo);
  rmSync(base, { recursive: true, force: true });
});

const heldPids = (): number[] => readdirSync(hold).filter((name) => name.endsWith(".held")).map((name) => Number(name.split(".")[0]));
const release = (pid: number): void => writeFileSync(join(hold, `${pid}.release`), "");
function releaseHeld(): void {
  for (const pid of heldPids()) release(pid);
}

async function until(condition: () => boolean, what = "it"): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Let every run that holds end, until the host has nothing going. */
async function finish(host: HostRuns = runs): Promise<void> {
  const letGo = setInterval(releaseHeld, 20);
  await host.idle();
  clearInterval(letGo);
}

function idOf(answer: ReturnType<HostRuns["start"]>): string {
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.id;
}
const refusalOf = (answer: object): string | undefined => ("refused" in answer ? String(answer.refused) : undefined);
const start = (capUsd?: unknown, host: HostRuns = runs): string => idOf(host.start({ project: null, words: "Hello.", ...(capUsd === undefined ? {} : { capUsd }) }));
const record = (id: string): HostSessionRecord => readSession(root, id) as HostSessionRecord;
const ended = (id: string): EndedRun[] => record(id).ended ?? [];
const capOf = (argv: string[]): string | undefined => (argv.includes("--max-budget-usd") ? argv[argv.indexOf("--max-budget-usd") + 1] : undefined);
const caps = (): (string | undefined)[] => fake.calls().map((call) => capOf(call.argv));
const waitingCaps = (id: string): (number | undefined)[] => record(id).waiting.map((message) => message.capUsd);
const hostLines = (id: string): string[] => readEvents(root, id).flatMap((event) => ("host" in event ? [event.host] : []));

/** A session with a run that has ended, so that the next act starts at once. */
async function done(host: HostRuns = runs): Promise<string> {
  const id = start(undefined, host);
  await finish(host);
  return id;
}

describe("the cap of a message", () => {
  it("reaches the command line, stands in the record while the run goes, and in the run's entry", async () => {
    const id = start(2);
    await until(() => heldPids().length === 1);
    expect(caps()).toEqual(["2"]);
    expect(record(id).running?.capUsd).toBe(2);
    expect(record(id).format).toBe(5);
    await finish();
    expect(ended(id)).toEqual([{ run: 1, startedAt: expect.any(String), endedAt: expect.any(String), how: "answered", capUsd: 2, costUsd: 0.01, costIs: "reported" }]);
    expect(record(id).format).toBe(5);
  });

  it("is in the record before the program is started", async () => {
    let seen: number | undefined;
    started.mockImplementationOnce((request) => actualStart({ ...request, beforeRun: (capUsd) => {
      request.beforeRun?.(capUsd);
      seen = record(String(readdirSync(sessionsFolder(root))[0])).running?.capUsd;
      expect(fake.calls()).toHaveLength(0);
    } }));
    start(2);
    await finish();
    expect(seen).toBe(2);
  });

  it("is written to the record later where the disk takes none before the program starts", async () => {
    let inTheWay = "";
    started.mockImplementationOnce((request) => actualStart({ ...request, beforeRun: (capUsd) => {
      inTheWay = join(sessionsFolder(root), String(readdirSync(sessionsFolder(root))[0]), `session.json.${process.pid}.next`);
      mkdirSync(inTheWay);
      request.beforeRun?.(capUsd);
      rmSync(inTheWay, { recursive: true });
    } }));
    const id = start(2);
    await until(() => record(id).running?.capUsd === 2, "the cap in the record");
    await finish();
    expect(ended(id)[0]).toMatchObject({ how: "answered", capUsd: 2 });
  });

  it("changes nothing about the run where whoever is told of it fails", async () => {
    started.mockImplementationOnce((request) => actualStart({ ...request, beforeRun: (capUsd) => {
      request.beforeRun?.(capUsd);
      throw new Error("no room");
    } }));
    const id = start(2);
    await finish();
    expect(ended(id)).toMatchObject([{ how: "answered", capUsd: 2 }]);
  });

  it("is the smaller of its own and the install's limit, and a limit's cap alone leaves the record's format", async () => {
    writeSpendingLimit(root, { month: 80, day: 40, session: 3, warnShare: 0.75 });
    const limited = hostRuns({}, {}, true);
    const small = start(2, limited);
    await finish(limited);
    const big = start(5, limited);
    await finish(limited);
    const none = start(undefined, limited);
    await finish(limited);
    expect(caps()).toEqual(["2", "3", "3"]);
    expect([small, big, none].map((id) => ended(id)[0].capUsd)).toEqual([2, 3, 3]);
    expect([small, big, none].map((id) => record(id).format)).toEqual([5, 5, 1]);
  });

  it.each([["2"], [null], [Number.NaN], [Number.POSITIVE_INFINITY], [-1], [0], [0.04999999], [1e21], [{}]])("of %p is refused by every act, with nothing made or changed", async (bad) => {
    const interrupted = createSession(root, { project: null, firstWords: "words", state: "interrupted" }).id;
    const other = await done();
    const before = [record(interrupted), record(other)];
    const folders = readdirSync(sessionsFolder(root)).sort();
    for (const answer of [runs.start({ project: null, words: "Hello.", capUsd: bad }), runs.ask({ words: "What?", capUsd: bad }), runs.send(other, "More.", undefined, bad), runs.goOn(interrupted, undefined, bad)]) {
      expect(refusalOf(answer)).toBe(NOT_A_CAP);
    }
    expect(readdirSync(sessionsFolder(root)).sort()).toEqual(folders);
    expect([record(interrupted), record(other)]).toEqual(before);
    expect(fake.calls()).toHaveLength(1);
  });

  it("of the smallest the count takes, and a hair above it, is taken", async () => {
    start(0.05);
    await finish();
    start(0.050000001);
    await finish();
    expect(caps()).toEqual(["0.05", "0.050000001"]);
  });

  it("stays with its own message while two wait, and goes with one that is taken back", async () => {
    const id = start(1);
    await until(() => heldPids().length === 1);
    runs.send(id, "Second.", undefined, 2);
    runs.send(id, "Third.", undefined, 3);
    const fourth = runs.send(id, "Fourth.", undefined, 4);
    runs.send(id, "Fifth.");
    expect(waitingCaps(id)).toEqual([2, 3, 4, undefined]);
    runs.takeBack(id, "message" in fourth ? fourth.message.id : "");
    expect(waitingCaps(id)).toEqual([2, 3, undefined]);
    await finish();
    expect(caps()).toEqual(["1", "2", "3", undefined]);
    expect(ended(id).map((run) => [run.run, run.capUsd])).toEqual([[1, 1], [2, 2], [3, 3], [4, undefined]]);
    expect(record(id).format).toBe(5);
  });

  it("keeps format 5 when the only capped message is taken back", async () => {
    const id = start();
    await until(() => heldPids().length === 1);
    const sent = runs.send(id, "More.", undefined, 2);
    runs.takeBack(id, "message" in sent ? sent.message.id : "");
    expect(record(id).format).toBe(5);
    await finish();
    expect(record(id).format).toBe(5);
  });

  it("is kept by a message the starter refused, and by one whose conversation was lost", async () => {
    let answer: string | undefined = "nothing is left";
    const refusing = hostRuns({ install: { rootDir: root, workspaces: [], checkSpending: () => answer, ...OUTSIDE_SANDBOX } });
    const id = start(2, refusing);
    await finish(refusing);
    expect(waitingCaps(id)).toEqual([2]);
    expect(ended(id)).toMatchObject([{ run: 1, how: "refused", costUsd: 0, costIs: "nothing" }]);
    expect(ended(id)[0].capUsd).toBeUndefined();

    answer = undefined;
    const first = await done();
    const losing = hostRuns({}, { FAKE_NO_CONVERSATION: "1" });
    losing.send(first, "Again.", undefined, 2);
    await finish(losing);
    expect(ended(first)[1]).toMatchObject({ how: "failed", capUsd: 2, costUsd: 0, costIs: "nothing" });
    expect(ended(first)[2]).toMatchObject({ how: "answered", capUsd: 2, costUsd: 0.01, costIs: "reported" });
  });

  it("is kept by a message put back because it could not be written down", async () => {
    const id = await done();
    rmSync(join(sessionFolder(root, id), "sent.jsonl"));
    mkdirSync(join(sessionFolder(root, id), "sent.jsonl"));
    const complaints = jest.spyOn(console, "error").mockImplementation(() => {});
    runs.send(id, "More.", undefined, 2);
    await until(() => complaints.mock.calls.length > 0);
    expect(waitingCaps(id)).toEqual([2]);
    expect(record(id).runs).toBe(1);
    expect(ended(id)).toHaveLength(1);
    rmSync(join(sessionFolder(root, id), "sent.jsonl"), { recursive: true });
    await until(() => heldPids().length === 2, "the run");
    complaints.mockRestore();
    await finish();
    expect(ended(id)[1]).toMatchObject({ run: 2, capUsd: 2 });
  });

  it("is refused with a message to an interrupted session, which changes nothing", () => {
    const id = createSession(root, { project: null, firstWords: "words", state: "interrupted" }).id;
    const before = record(id);
    expect(refusalOf(runs.send(id, "More.", undefined, 2))).toBe(CAP_NEEDS_GO_ON);
    expect(record(id)).toEqual(before);
    expect(fake.calls()).toHaveLength(0);
  });

  it("given with the word to go on is the host's message's alone, and what waited keeps its own", async () => {
    const id = createSession(root, { project: null, firstWords: "words", state: "interrupted" }).id;
    updateSession(root, id, (present) => ({ ...present, waiting: [{ id: "a", text: "one", at: present.startedAt }, { id: "b", text: "two", at: present.startedAt, capUsd: 3 }] }));
    const answer = runs.goOn(id, undefined, 2);
    expect("message" in answer && answer.message).toMatchObject({ by: "host", capUsd: 2 });
    await finish();
    expect(caps()).toEqual(["2", undefined, "3"]);
  });

  it("is never carried on by the message the host writes to go on", async () => {
    const id = createSession(root, { project: null, firstWords: "words", state: "interrupted" }).id;
    updateSession(root, id, (present) => ({ ...present, waiting: [{ id: "b", text: "two", at: present.startedAt, capUsd: 3 }] }));
    runs.send(id, "More.");
    await finish();
    expect(caps()).toEqual([undefined, "3", undefined]);
  });
});

describe("a capped message behind a waiting one", () => {
  const WAITS = "A message waits in this session and would run first: take it back, or send without a cap. Nothing was done.";

  /** A session at rest with one message that waits, as a stop leaves it. */
  async function stopped(): Promise<string> {
    const id = start();
    await until(() => heldPids().length === 1);
    runs.send(id, "Waits.");
    await runs.stop(id);
    await runs.idle();
    return id;
  }

  it("is refused where the session is at rest, with nothing changed", async () => {
    const id = await stopped();
    const before = record(id);
    expect(refusalOf(runs.send(id, "Capped.", undefined, 2))).toBe(WAITS);
    expect(record(id)).toEqual(before);
    expect(fake.calls()).toHaveLength(1);
  });

  it("is taken once what waits was taken back", async () => {
    const id = await stopped();
    runs.takeBack(id, record(id).waiting[0].id);
    runs.send(id, "Capped.", undefined, 2);
    await finish();
    expect(ended(id).at(-1)).toMatchObject({ run: 2, capUsd: 2 });
  });

  it("leaves a message without a cap to go as it did", async () => {
    const id = await stopped();
    expect(refusalOf(runs.send(id, "Plain."))).toBeUndefined();
    await finish();
    expect(ended(id)).toHaveLength(3);
  });

  it("queues behind a waiting one while a run is going", async () => {
    const id = start();
    await until(() => heldPids().length === 1);
    runs.send(id, "Waits.");
    expect(runs.send(id, "Capped.", undefined, 2)).toMatchObject({ waits: true });
    expect(waitingCaps(id)).toEqual([undefined, 2]);
  });

  it("queues behind a waiting one while the session is in the line", async () => {
    const one = hostRuns({ atOnce: { count: 1 } });
    start(undefined, one);
    await until(() => heldPids().length === 1);
    const id = start(undefined, one);
    expect(one.send(id, "Capped.", undefined, 2)).toMatchObject({ waits: true });
    expect(waitingCaps(id)).toEqual([undefined, 2]);
  });
});

describe("a cap on a subscription", () => {
  it("is not what answers where the whole setting is refused: that refusal ends the run, and nothing is started uncapped", async () => {
    setModels({ signIn: "subscription", address: "https://gateway.example.com" });
    const id = start(2);
    await finish();
    expect(fake.calls()).toEqual([]);
    expect(JSON.stringify([record(id), readEvents(root, id)])).toContain('models.address: does not count with the sign-in');
  });

  it("is refused by every act, with nothing made or changed", async () => {
    onSubscription();
    const interrupted = createSession(root, { project: null, firstWords: "words", state: "interrupted" }).id;
    const other = await done();
    const before = [record(interrupted), record(other)];
    const folders = readdirSync(sessionsFolder(root)).sort();
    for (const answer of [runs.start({ project: null, words: "Hello.", capUsd: 2 }), runs.ask({ words: "What?", capUsd: 2 }), runs.send(other, "More.", undefined, 2), runs.goOn(interrupted, undefined, 2)]) {
      expect(refusalOf(answer)).toBe(NO_CAP_ON_SUBSCRIPTION);
    }
    expect(readdirSync(sessionsFolder(root)).sort()).toEqual(folders);
    expect([record(interrupted), record(other)]).toEqual(before);
    expect(fake.calls()).toHaveLength(1);
  });

  it("set in between sets the message aside at its run, says its words, and runs what waits behind", async () => {
    const id = start();
    await until(() => heldPids().length === 1);
    runs.send(id, "Capped words to keep.", undefined, 2);
    runs.send(id, "Behind.");
    onSubscription();
    await finish();
    expect(fake.calls().map((call) => call.input)).toEqual(["Hello.", "Behind."]);
    expect(caps()).toEqual([undefined, undefined]);
    expect(record(id)).toMatchObject({ state: "done", waiting: [], runs: 2 });
    expect(ended(id).map((run) => run.run)).toEqual([1, 2]);
    expect(hostLines(id).filter((line) => line.includes("Capped words to keep."))).toEqual([expect.stringContaining("set aside")]);
  });

  it("sets aside the only waiting message of a session that was to start, which is then done", async () => {
    const one = hostRuns({ atOnce: { count: 1 } });
    start(undefined, one);
    const id = start(2, one);
    await until(() => heldPids().length === 1);
    onSubscription();
    await finish(one);
    expect(record(id)).toMatchObject({ state: "done", waiting: [], runs: 0 });
    expect(record(id).place).toBeUndefined();
    expect(ended(id)).toEqual([]);
    expect(fake.calls()).toHaveLength(1);
  });

  it("set between the act and a run that starts at once leaves no session called running", async () => {
    const paidByKey = modelSetting.readModelSetting(root, []);
    onSubscription();
    settingRead.mockReturnValueOnce(paidByKey);
    const id = start(2);
    await finish();
    expect(record(id)).toMatchObject({ state: "done", waiting: [], runs: 0 });
    expect(fake.calls()).toEqual([]);
  });

  it("set between the host's look and the starter's is refused by the starter, not run and not put back", async () => {
    const id = start();
    await until(() => heldPids().length === 1);
    runs.send(id, "Capped words to keep.", undefined, 2);
    runs.send(id, "Behind.");
    started.mockImplementationOnce((request) => {
      onSubscription();
      return actualStart(request);
    });
    await finish();
    expect(fake.calls().map((call) => call.input)).toEqual(["Hello.", "Behind."]);
    expect(caps()).toEqual([undefined, undefined]);
    expect(record(id)).toMatchObject({ state: "done", waiting: [], runs: 3 });
    expect(ended(id)[1]).toMatchObject({ run: 2, how: "refused", costUsd: 0, costIs: "nothing" });
    expect(hostLines(id).some((line) => line.includes("Capped words to keep.") && line.includes("set aside"))).toBe(true);
  });

  it.each(["at the host's look", "at the starter's"])("leaves the session interrupted when the message to go on is set aside %s", async (when) => {
    const id = createSession(root, { project: null, firstWords: "words", state: "interrupted" }).id;
    updateSession(root, id, (present) => ({ ...present, waiting: [{ id: "b", text: "two", at: present.startedAt }] }));
    const one = hostRuns({ atOnce: { count: 1 } });
    if (when === "at the host's look") {
      start(undefined, one);
      await until(() => heldPids().length === 1);
      one.goOn(id, undefined, 2);
      onSubscription();
    } else {
      started.mockImplementationOnce((request) => {
        onSubscription();
        return actualStart(request);
      });
      one.goOn(id, undefined, 2);
    }
    await finish(one);
    expect(record(id).state).toBe("interrupted");
    expect(record(id).waiting.map((message) => message.text)).toEqual(["two"]);
  });
});

describe("the entry of a run", () => {
  const only = (id: string): EndedRun => {
    expect(ended(id)).toHaveLength(1);
    return ended(id)[0];
  };

  it("says the run was answered", async () => {
    expect(only(await done())).toMatchObject({ run: 1, how: "answered", costIs: "reported", costUsd: 0.01 });
  });

  it("says it was stopped, and counts its cap where no cost was told", async () => {
    const id = start(2);
    await until(() => heldPids().length === 1);
    await runs.stop(id);
    expect(only(id)).toMatchObject({ how: "stopped", capUsd: 2, costUsd: 2, costIs: "cap" });
  });

  it("says the cost is unknown for a run without a cap that told none", async () => {
    const quiet = hostRuns({}, { FAKE_COST: "none" });
    const id = start(undefined, quiet);
    await finish(quiet);
    expect(only(id)).toMatchObject({ costIs: "unknown" });
    expect(only(id).costUsd).toBeUndefined();
  });

  it("says the run ended at its cap", async () => {
    const capped = hostRuns({}, { FAKE_SUBTYPE: "error_max_budget_usd" });
    const id = start(2, capped);
    await finish(capped);
    expect(only(id)).toMatchObject({ how: "cut", atCap: true, capUsd: 2, reason: expect.stringContaining("2 dollars") });
  });

  it("says it was cut at the time limit, which is not the cap", async () => {
    const short = hostRuns({ tickMs: 20, runLimitMs: 300 });
    const id = start(2, short);
    await short.idle();
    expect(only(id)).toMatchObject({ how: "cut", reason: expect.stringContaining("limit of") });
    expect(only(id).atCap).toBeUndefined();
  });

  it("says it failed", async () => {
    const failing = hostRuns({}, { FAKE_FAIL_WITH: "the model is gone" });
    const id = start(undefined, failing);
    await finish(failing);
    expect(only(id)).toMatchObject({ how: "failed", reason: "the model is gone" });
  });

  it("says it was interrupted by the host's end", async () => {
    const id = start(2);
    await until(() => heldPids().length === 1);
    await runs.endAll();
    expect(only(id)).toMatchObject({ how: "interrupted", reason: expect.stringContaining("the host ended"), costUsd: 2, costIs: "cap" });
  });

  it("says it was interrupted by a lost connection", async () => {
    const offline = hostRuns({}, { FAKE_FAIL_WITH: "API Error: Unable to connect to API" });
    const id = start(undefined, offline);
    await finish(offline);
    expect(only(id)).toMatchObject({ how: "interrupted", reason: expect.stringContaining("connection") });
  });

  it("says it was interrupted from outside", async () => {
    const id = start(2);
    await until(() => heldPids().length === 1 && record(id).running?.group !== undefined);
    const group = record(id).running?.group?.pid as number;
    process.kill(-group, "SIGKILL");
    await runs.idle();
    await until(() => !isGroupAlive(group));
    expect(only(id)).toMatchObject({ how: "interrupted", reason: expect.stringContaining("outside") });
  });

  it("is written once when the disk takes no record at the end", async () => {
    const id = start();
    await until(() => heldPids().length === 1 && record(id).running?.group !== undefined);
    const inTheWay = join(sessionFolder(root, id), `session.json.${process.pid}.next`);
    mkdirSync(inTheWay);
    const complaints = jest.spyOn(console, "error").mockImplementation(() => {});
    releaseHeld();
    await until(() => complaints.mock.calls.length > 0);
    rmSync(inTheWay, { recursive: true });
    await runs.idle();
    complaints.mockRestore();
    expect(only(id)).toMatchObject({ how: "answered" });
  });

  it("is written for a run a fault of the host ended", async () => {
    const complaints = jest.spyOn(console, "error").mockImplementation(() => {});
    started.mockRejectedValueOnce(new Error("broke"));
    const id = start(2);
    await runs.idle();
    complaints.mockRestore();
    expect(only(id)).toMatchObject({ how: "failed", costUsd: 0, costIs: "nothing" });
  });

  it("counts the cap of a run that a fault ended after it was handed to the program", async () => {
    const complaints = jest.spyOn(console, "error").mockImplementation(() => {});
    started.mockImplementationOnce(async (request) => {
      request.beforeRun?.(2);
      throw new Error("broke");
    });
    const id = start(2);
    await runs.idle();
    complaints.mockRestore();
    expect(only(id)).toMatchObject({ how: "failed", capUsd: 2, costUsd: 2, costIs: "cap" });
  });

  it.each([
    ["after it was handed to the program", true, { capUsd: 2, costUsd: 2, costIs: "cap" }],
    ["before", false, { costUsd: 0, costIs: "nothing" }],
  ])("is written for a run whose record a fault of the host left as running, %s", async (_when, isHanded, cost) => {
    const id = await done();
    const complaints = jest.spyOn(console, "error").mockImplementation(() => {});
    if (isHanded) {
      // An answer with no output, which the host cannot read.
      started.mockImplementationOnce(async (request) => {
        request.beforeRun?.(2);
        return {} as session.SessionResult;
      });
    } else {
      // A folder where the host clears its file away.
      rmSync(join(sessionFolder(root, id), "run.pid"), { force: true });
      mkdirSync(join(sessionFolder(root, id), "run.pid"));
    }
    runs.send(id, "More.", undefined, 2);
    await runs.idle();
    complaints.mockRestore();
    expect(record(id)).toMatchObject({ state: "done", lastEnd: { how: "failed" } });
    expect(record(id).running).toBeUndefined();
    expect(ended(id)).toHaveLength(2);
    expect(ended(id)[1]).toMatchObject({ run: 2, how: "failed", ...cost });
  });

  it("says a run whose program could not be started cost nothing", async () => {
    const missing = hostRuns({ program: [join(base, "nowhere", "claude")] });
    const id = start(2, missing);
    await missing.idle();
    expect(only(id)).toMatchObject({ how: "failed", costUsd: 0, costIs: "nothing" });
  });

  it("holds the run's own cost and not the conversation's", async () => {
    const first = hostRuns({}, { FAKE_COST: "0.5" });
    const id = await done(first);
    const second = hostRuns({}, { FAKE_COST: "0.8" });
    second.send(id, "More.");
    await finish(second);
    expect(ended(id).map((run) => run.costUsd)).toEqual([0.5, expect.closeTo(0.3, 9)]);
    expect(record(id).costUsd).toBeCloseTo(0.8, 9);
  });

  it("after a run that told no cost counts what the conversation grew by since the last told total", async () => {
    const id = await done(hostRuns({}, { FAKE_COST: "0.5" }));
    for (const [cost, host] of ["none", "1.5"].map((cost) => [cost, hostRuns({}, { FAKE_COST: cost })] as const)) {
      host.send(id, `At ${cost}.`, undefined, 2);
      await finish(host);
    }
    expect(ended(id).map((run) => [run.costIs, run.costUsd])).toEqual([["reported", 0.5], ["cap", 2], ["reported", 1]]);
  });

  it("counts the whole of a total that is under the one before, and grows from it after", async () => {
    const id = await done(hostRuns({}, { FAKE_COST: "0.5" }));
    for (const cost of ["0.45", "0.6"]) {
      const host = hostRuns({}, { FAKE_COST: cost });
      host.send(id, `At ${cost}.`);
      await finish(host);
    }
    expect(ended(id).map((run) => run.costUsd)).toEqual([0.5, 0.45, expect.closeTo(0.15, 9)]);
    expect(record(id).costUsd).toBeCloseTo(1.1, 9);
    expect(record(id).conversationCostUsd).toBe(0.6);
  });

  describe("a result the program did not stand by", () => {
    /** One run that prints a result and ends the way given. */
    async function ran(environment: NodeJS.ProcessEnv, capUsd?: number): Promise<{ id: string; entry: EndedRun }> {
      const host = hostRuns({}, { FAKE_COST: "0.5", ...environment });
      const id = start(capUsd, host);
      await finish(host);
      return { id, entry: ended(id)[0] };
    }

    it.each([
      ["an error code", { FAKE_EXIT: "1" }, "failed"],
      ["a signal the host did not send", { FAKE_EXIT: "SIGKILL" }, "interrupted"],
    ])("counts its cap after %s", async (_what, environment, how) => {
      const { id, entry } = await ran(environment, 2);
      expect(entry).toMatchObject({ how, capUsd: 2, costUsd: 2, costIs: "cap" });
      expect(record(id).costUsd).toBe(0.5);
    });

    it("stays as reported where the report is over the cap", async () => {
      const { entry } = await ran({ FAKE_EXIT: "1", FAKE_COST: "3" }, 2);
      expect(entry).toMatchObject({ costUsd: 3, costIs: "reported" });
    });

    it("stays as reported without a cap", async () => {
      const { entry } = await ran({ FAKE_EXIT: "1" });
      expect(entry).toMatchObject({ costUsd: 0.5, costIs: "reported" });
    });

    it("is not how a run is taken that the starter ended itself", async () => {
      started.mockImplementationOnce(async (request) => ({ ...(await actualStart(request)), exitCode: null, endedEarly: "the sign-in was not the one set" }));
      const { entry } = await ran({}, 2);
      expect(entry).toMatchObject({ costUsd: 0.5, costIs: "reported" });
    });

    it.each([
      ["that was ended at its cap", { FAKE_SUBTYPE: "error_max_budget_usd", FAKE_EXIT: "1" }],
      ["whose result says an error", { FAKE_FAIL_WITH: "the model is gone" }],
    ])("is not how a run is taken %s", async (_what, environment) => {
      const { entry } = await ran(environment, 2);
      expect(entry).toMatchObject({ costUsd: 0.5, costIs: "reported" });
    });

    it.each([
      ["the person's stop", {}, (host: HostRuns, id: string) => host.stop(id)],
      ["the time limit", { tickMs: 20, runLimitMs: 1500 }, (host: HostRuns) => host.idle()],
      ["the host's end", {}, (host: HostRuns) => host.endAll()],
    ])("is not how a run is taken that %s ended after its result", async (_what, context: Partial<HostRunsContext>, end) => {
      const host = hostRuns(context, { FAKE_COST: "0.5", FAKE_EXIT: "STAYS", FAKE_HOLD: "" });
      const id = start(2, host);
      await until(() => readEvents(root, id).some((event) => "line" in event && event.line.includes('"result"')), "the result");
      await end(host, id);
      await host.idle();
      expect(ended(id)).toMatchObject([{ capUsd: 2, costUsd: 0.5, costIs: "reported" }]);
    });
  });

  it("counts a new conversation from nothing, whatever an earlier one cost", async () => {
    const id = await done(hostRuns({}, { FAKE_COST: "5" }));
    // Lost, so the next run starts the conversation anew, and that one tells no cost.
    const losing = hostRuns({}, { FAKE_NO_CONVERSATION: "1", FAKE_COST: "none" });
    losing.send(id, "Anew.");
    await finish(losing);
    const telling = hostRuns({}, { FAKE_COST: "1" });
    telling.send(id, "More.");
    await finish(telling);
    expect(ended(id).at(-1)).toMatchObject({ costUsd: 1, costIs: "reported" });
  });
});

describe("a run a killed host left", () => {
  const AT = "2026-12-20T10:00:00.000Z";
  const result = (cost: number, more: object = {}): string => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "c-1", total_cost_usd: cost, ...more });

  function left(line: string | undefined, capUsd: number | null = 2): string {
    const id = createSession(root, { project: null, firstWords: "words" }).id;
    updateSession(root, id, (present) => ({
      ...present,
      state: "running",
      runs: 2,
      conversation: "c-1",
      costUsd: 0.5,
      conversationCostUsd: 0.5,
      running: { number: 2, startedAt: AT, host: { pid: 1, processStarted: null, pidSpace: currentPidSpace(), boot: null }, ...(capUsd === null ? {} : { capUsd }) },
    }));
    appendEvent(root, id, { run: 1, at: AT, line: result(0.5) });
    if (line !== undefined) appendEvent(root, id, { run: 2, at: AT, line });
    return id;
  }

  /** The next run of a session a new host found, whose conversation then told this total. */
  async function next(id: string, total: string): Promise<EndedRun> {
    const host = hostRuns({}, { FAKE_COST: total });
    host.goOn(id);
    await finish(host);
    return ended(id).at(-1) as EndedRun;
  }

  it("with a result among its events has that run's cost and end, taken once", async () => {
    const id = left(result(0.9));
    await recoverSessions(root);
    await recoverSessions(root);
    expect(ended(id)).toEqual([{ run: 2, startedAt: AT, endedAt: AT, how: "answered", capUsd: 2, costUsd: expect.closeTo(0.4, 9), costIs: "reported" }]);
    expect(record(id)).toMatchObject({ state: "interrupted", conversationCostUsd: 0.9 });
    expect(record(id).costUsd).toBeCloseTo(0.9, 9);
    expect((await next(id, "1.0")).costUsd).toBeCloseTo(0.1, 9);
    expect(record(id).costUsd).toBeCloseTo(1.0, 9);
  });

  /** A host whose check on spending keeps what each run is counted for, and refuses with the sentence given. */
  function counting(total: string, told: (number | undefined)[], refusal?: string): HostRuns {
    const checkSpending = () => refusal ?? { allowed: true as const, ended: async (end: { costUsd?: number }) => void told.push(end.costUsd) };
    return hostRuns({ install: { rootDir: root, workspaces: [], checkSpending, ...OUTSIDE_SANDBOX } }, { FAKE_COST: total });
  }

  it("leaves the count of spending to take its cost with the next run that reports, while the entry has that run's own", async () => {
    const id = left(result(0.9), null);
    await recoverSessions(root);
    expect(record(id).uncountedUsd).toBeCloseTo(0.4, 9);
    const told: (number | undefined)[] = [];
    const host = counting("1.0", told);
    host.goOn(id);
    await finish(host);
    expect(told).toEqual([expect.closeTo(0.5, 9)]);
    expect(ended(id).at(-1)?.costUsd).toBeCloseTo(0.1, 9);
    expect(record(id).costUsd).toBeCloseTo(1.0, 9);
    expect(record(id).uncountedUsd).toBeUndefined();
  });

  it("keeps that cost for the count over a run that was refused and one that reported nothing", async () => {
    const id = left(result(0.9), null);
    await recoverSessions(root);
    const told: (number | undefined)[] = [];
    const refusing = counting("1.0", told, "nothing is left");
    refusing.goOn(id);
    await finish(refusing);
    expect(record(id).uncountedUsd).toBeCloseTo(0.4, 9);
    const quiet = counting("none", told);
    quiet.send(id, "More.");
    await finish(quiet);
    expect(record(id).uncountedUsd).toBeCloseTo(0.4, 9);
    const telling = counting("1.0", told);
    telling.send(id, "More.");
    await finish(telling);
    expect(told.at(-1)).toBeCloseTo(0.5, 9);
    expect(record(id).uncountedUsd).toBeUndefined();
  });

  it("adds up what two killed hosts left", async () => {
    const id = left(result(0.9), null);
    await recoverSessions(root);
    updateSession(root, id, (present) => ({ ...present, state: "running", runs: 3, running: { number: 3, startedAt: AT, host: { pid: 1, processStarted: null, pidSpace: currentPidSpace(), boot: null } } }));
    appendEvent(root, id, { run: 3, at: AT, line: result(1.2) });
    await recoverSessions(root);
    expect(record(id).uncountedUsd).toBeCloseTo(0.7, 9);
    const told: (number | undefined)[] = [];
    const host = counting("1.3", told);
    host.goOn(id);
    await finish(host);
    expect(told).toEqual([expect.closeTo(0.8, 9)]);
    expect(ended(id).at(-1)?.costUsd).toBeCloseTo(0.1, 9);
  });

  it("drops it where the conversation is lost, before the message runs anew", async () => {
    const id = left(result(0.9), null);
    await recoverSessions(root);
    const host = hostRuns({ atOnce: { count: 1 } }, { FAKE_NO_CONVERSATION: "1" });
    host.goOn(id);
    // Waits in the line, so that it takes the turn after the lost run and holds it.
    start(undefined, host);
    await until(() => heldPids().length === 1, "the other run");
    expect(record(id)).toMatchObject({ state: "waiting-turn", conversation: null });
    expect(record(id).uncountedUsd).toBeUndefined();
    await finish(host);
  });

  it("drops it where the conversation is started anew", async () => {
    const id = left(result(0.9), null);
    await recoverSessions(root);
    updateSession(root, id, (present) => ({ ...present, conversation: null }));
    const host = counting("none", []);
    host.goOn(id);
    await finish(host);
    expect(ended(id).at(-1)?.how).toBe("answered");
    expect(record(id).uncountedUsd).toBeUndefined();
  });

  it("counts the whole of a total that is under the one before, for the entry, the record and the count", async () => {
    const id = left(result(0.45), null);
    await recoverSessions(root);
    expect(ended(id)).toMatchObject([{ costUsd: 0.45, costIs: "reported" }]);
    expect(record(id)).toMatchObject({ conversationCostUsd: 0.45, uncountedUsd: 0.45 });
    expect(record(id).costUsd).toBeCloseTo(0.95, 9);
    const told: (number | undefined)[] = [];
    const host = counting("0.6", told);
    host.goOn(id);
    await finish(host);
    expect(told).toEqual([expect.closeTo(0.6, 9)]);
    expect(ended(id).at(-1)?.costUsd).toBeCloseTo(0.15, 9);
    expect(record(id).costUsd).toBeCloseTo(1.1, 9);
  });

  it("keeps what an earlier kill left for the count when the total starts over", async () => {
    const id = left(result(0.9), null);
    await recoverSessions(root);
    updateSession(root, id, (present) => ({ ...present, state: "running", runs: 3, running: { number: 3, startedAt: AT, host: { pid: 1, processStarted: null, pidSpace: currentPidSpace(), boot: null } } }));
    appendEvent(root, id, { run: 3, at: AT, line: result(0.3) });
    await recoverSessions(root);
    expect(record(id).uncountedUsd).toBeCloseTo(0.7, 9);
    const told: (number | undefined)[] = [];
    const host = counting("0.5", told);
    host.goOn(id);
    await finish(host);
    expect(told).toEqual([expect.closeTo(0.9, 9)]);
  });

  it("says from the result that the cap ended it", async () => {
    const id = left(result(2.5, { subtype: "error_max_budget_usd", is_error: true }));
    await recoverSessions(root);
    expect(ended(id)).toMatchObject([{ how: "cut", atCap: true, costUsd: 2 }]);
  });

  it("without a result counts its cap, and the next run all the conversation grew by", async () => {
    const id = left(undefined);
    await recoverSessions(root);
    await recoverSessions(root);
    expect(ended(id)).toMatchObject([{ run: 2, how: "interrupted", capUsd: 2, costUsd: 2, costIs: "cap" }]);
    expect(record(id).costUsd).toBe(0.5);
    expect((await next(id, "1.2")).costUsd).toBeCloseTo(0.7, 9);
  });

  it("of a record that holds no total takes what the record counted for the conversation's", async () => {
    const id = left(result(0.9));
    updateSession(root, id, ({ conversationCostUsd: _total, ...present }) => present);
    await recoverSessions(root);
    expect(ended(id)[0].costUsd).toBeCloseTo(0.4, 9);
  });

  it("without a result and a cap has an unknown cost", async () => {
    const id = left(undefined, null);
    await recoverSessions(root);
    expect(ended(id)).toMatchObject([{ how: "interrupted", costIs: "unknown" }]);
  });

  it("gets no second entry when the host was killed after the record was written", async () => {
    const id = await done();
    const before = record(id);
    await recoverSessions(root);
    expect(record(id)).toEqual(before);
  });
});

describe("the form of a record", () => {
  it("has format 5 for a capped one of any kind, and takes no cap in an earlier format", () => {
    const id = createSession(root, { kind: "question", name: "Ada", project: null, firstWords: "words" }).id;
    updateSession(root, id, (present) => ({ ...present, waiting: [{ id: "a", text: "one", at: present.startedAt, capUsd: 3 }] }));
    const written = JSON.parse(readFileSync(join(sessionFolder(root, id), "session.json"), "utf-8")) as Record<string, unknown>;
    expect(written).toMatchObject({ format: 5, kind: "question", name: "Ada" });
    expect(sessionRecordSchema.safeParse(written).success).toBe(true);
    expect(sessionRecordSchema.safeParse({ ...written, format: 3 }).success).toBe(false);
    expect(sessionRecordSchema.safeParse({ ...written, reach: { read: [], write: [], own: "/a" } }).success).toBe(false);
  });
});

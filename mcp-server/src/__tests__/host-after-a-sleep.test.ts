import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askingFoldersOf, writeRequest } from "../host/asking";
import { CODE_LIFE_MS, createPairing } from "../host/pairing";
import { goOnMessage } from "../host/recovery";
import { CONNECTION_LOST_AFTER_SLEEP, createHostRuns, CONNECTION_LOST, type HostRuns, type HostRunsContext } from "../host/runs";
import { readEvents, readSession, sessionFolder } from "../host/sessions";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** A machine that slept: the time of day has jumped hours on and nothing ran in between. The test's clock jumps the same way. */

const HOUR = 60 * 60_000;
const TICK = 100;

/** The waits are for what the host and the stand-in do, never for a time to pass; the bounds only end a run that will not come. */
jest.setTimeout(60_000);

/** Prints what the test lays into its folder, one file after another, and ends after the one that holds a result. */
const STAND_IN = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const feed = process.env.FEED;
writeFileSync(join(feed, "pid"), String(process.pid));
const say = (event) => console.log(JSON.stringify({ session_id: "slept", ...event }));
say({ type: "system", subtype: "init", apiKeySource: "none" });
let next = 1;
setInterval(() => {
  const file = join(feed, next + ".json");
  if (!existsSync(file)) return;
  next += 1;
  const event = JSON.parse(readFileSync(file, "utf-8"));
  say(event);
  if (event.type === "result") process.exit(event.is_error ? 1 : 0);
}, 20);
`;

let base: string;
let root: string;
let feed: string;
let start: number;
let elapsed: number;
/** The ticks of the run clocks that are counting. A clock that has given its run up takes its own out. */
let ticks: Set<() => void>;
let fed: number;
let runs: HostRuns;

/** Stands still unless a test moves it, so that no case depends on how fast the machine is. */
const now = (): Date => new Date(start + elapsed);
const every = (_ms: number, tick: () => void): (() => void) => {
  ticks.add(tick);
  return () => ticks.delete(tick);
};

function hostRuns(changed: Partial<HostRunsContext> & Record<string, unknown> = {}): HostRuns {
  return createHostRuns({ install: { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [process.execPath, join(base, "stand-in.mjs")], environment: { FEED: feed }, now, every, tickMs: TICK, silentAfterSleepMs: 600, ...changed });
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-after-a-sleep-")));
  root = join(base, "install");
  feed = join(base, "feed");
  start = Date.now();
  elapsed = 0;
  ticks = new Set();
  fed = 0;
  mkdirSync(root);
  mkdirSync(feed);
  writeFileSync(join(base, "stand-in.mjs"), STAND_IN);
  runs = hostRuns();
});
afterEach(async () => {
  await runs.endAll();
  rmSync(base, { recursive: true, force: true });
});

/** Lets the stand-in print the event and waits until the host has read it. A result ends the run, which the test waits for itself. */
async function print(event: Record<string, unknown>): Promise<void> {
  fed += 1;
  const mark = fed;
  writeFileSync(join(feed, "next"), JSON.stringify({ ...event, mark }));
  renameSync(join(feed, "next"), join(feed, `${mark}.json`));
  if (event.type !== "result") await until(() => readEvents(root, id).some((read) => "line" in read && (JSON.parse(read.line) as { mark?: number }).mark === mark));
}

const answer = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.01, usage: {} };
const toolUse = { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_t", name: "Bash", input: { command: "sleep 1" } }] } };
const toolResult = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_t", content: "ok" }] } };
const words = { type: "assistant", message: { content: [{ type: "text", text: "Looking." }] } };

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 30_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await pause(20);
  }
}

let id: string;

async function going(): Promise<string> {
  const started = runs.start({ project: null, words: "Work." });
  if (!("session" in started)) throw new Error(started.refused);
  id = started.session.id;
  await until(() => readEvents(root, id).some((event) => "line" in event));
  return id;
}

const stateOf = (id: string): string | undefined => readSession(root, id)?.state;
const sentences = (id: string): string[] => readEvents(root, id).flatMap((event) => ("host" in event ? [event.host] : []));
/** The machine sleeps for hours, or has its clock set back: the host finds it at its next tick. */
function sleep(hours: number): void {
  elapsed += hours * HOUR;
  for (const tick of [...ticks]) tick();
}
/** The host runs on for this long, tick by tick. */
function runOn(ms: number): void {
  for (let passed = 0; passed < ms; passed += TICK) {
    elapsed += TICK;
    for (const tick of [...ticks]) tick();
  }
}
/** A clock that gave its run up has stopped at that tick, before the run's end is written. */
function expectStillGoing(state = "running"): void {
  expect(ticks.size).toBe(1);
  expect(stateOf(id)).toBe(state);
}

describe("what a time limit makes of a sleep", () => {
  it("a code is over, since a code is judged by the time of day", async () => {
    const pairing = createPairing(root, now);
    const opened = pairing.openCode() as { code: string };
    elapsed += CODE_LIFE_MS + 1000;
    expect(await pairing.take(opened.code, "phone")).toEqual({ refused: true });
  });

  it("a waiting question still takes its answer, and the run ends as any run", async () => {
    await going();
    await print(toolUse);
    writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: "toolu_t", tool: "Bash", input: { command: "touch a" } });
    await until(() => stateOf(id) === "waiting-for-person");
    sleep(10);
    runOn(900);
    expectStillGoing("waiting-for-person");
    expect(runs.approvals.answerStep(id, "toolu_t", { decision: "allow" })).toHaveProperty("answered");
    await print(toolResult);
    await print(words);
    await print(answer);
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
  });

  it("a run is not cut for the time the machine slept, and still is for the time it ran", async () => {
    runs = hostRuns({ runLimitMs: 1_500 });
    await going();
    await print(toolUse);
    sleep(30);
    expectStillGoing();
    runOn(1_500);
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "cut" } });
  });
});

describe("a connection to the model that did not survive", () => {
  it("ends a run that says nothing after a sleep while it waits for the model, with a sentence and the way to go on", async () => {
    await going();
    sleep(2);
    runOn(700);
    await until(() => stateOf(id) !== "running");
    expect(stateOf(id)).toBe("interrupted");
    expect(sentences(id)).toContain(CONNECTION_LOST_AFTER_SLEEP);
    const record = readSession(root, id);
    expect(record).not.toHaveProperty("running");
    expect(goOnMessage(record as never, readEvents(root, id))).toContain("connection");
    runs = hostRuns({ silentAfterSleepMs: 60_000 });
    rmSync(join(feed, "pid"), { force: true });
    expect(runs.goOn(id)).toHaveProperty("message");
    await until(() => existsSync(join(feed, "pid")));
    await print(words);
    await print(answer);
    await runs.idle();
    expect(stateOf(id)).toBe("done");
  });

  it("leaves a run alone that answers after the sleep, however long it takes after that", async () => {
    await going();
    sleep(2);
    await print(words);
    runOn(1_200);
    expectStillGoing();
  });

  it("leaves a run alone while a tool is at work, and ends it when the model says nothing after the tool is done", async () => {
    await going();
    await print(toolUse);
    sleep(2);
    runOn(1_200);
    expectStillGoing();
    await print(toolResult);
    runOn(700);
    await until(() => stateOf(id) === "interrupted");
    expect(sentences(id)).toContain(CONNECTION_LOST_AFTER_SLEEP);
  });

  it("leaves a run alone while the tool of a subagent is open", async () => {
    await going();
    await print({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_s", name: "Task", input: { prompt: "look" } }] } });
    await print({ ...toolUse, parent_tool_use_id: "toolu_s" });
    await print({ ...toolResult, parent_tool_use_id: "toolu_s" });
    sleep(2);
    runOn(1_200);
    expectStillGoing();
  });

  it("leaves a run alone while a hook is at work, as tests run at the end of a turn are", async () => {
    await going();
    await print(words);
    await print({ type: "system", subtype: "hook_started", hook_id: "stop-1" });
    sleep(2);
    runOn(1_200);
    expectStillGoing();
    await print({ type: "system", subtype: "hook_response", hook_id: "stop-1" });
    runOn(700);
    await until(() => stateOf(id) === "interrupted");
  });

  it("does not end a run that is silent without a sleep", async () => {
    await going();
    runOn(1_200);
    expectStillGoing();
  });

  it("leaves alone a run with a held question, also where no step is open in its lines", async () => {
    await going();
    writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: "toolu_t", tool: "Bash", input: { command: "touch a" } });
    await until(() => stateOf(id) === "waiting-for-person");
    sleep(2);
    runOn(1_200);
    expectStillGoing("waiting-for-person");
  });

  it("starts its count anew at each retry the command line says, which shows that it is at work on the connection", async () => {
    await going();
    sleep(2);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      runOn(400);
      await print({ type: "system", subtype: "api_retry", attempt, max_retries: 10 });
    }
    expectStillGoing();
    runOn(700);
    await until(() => stateOf(id) === "interrupted");
  });

  it("takes a clock set back for no sleep, and counts nothing of it to the cap", async () => {
    runs = hostRuns({ runLimitMs: 1_500 });
    await going();
    sleep(-2);
    runOn(1_200);
    expectStillGoing();
    runOn(300);
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "cut" } });
  });

  it.each([
    "API Error: Connection error.",
    "API Error: Request timed out.",
    "API Error: fetch failed (ECONNRESET)",
    "API Error: No response from API within the first-byte window",
    "API Error: Stream idle timeout - no chunks received",
    "Unable to connect to API (ConnectionRefused)",
    "Connection lost while your computer was asleep",
  ])("calls interrupted a run the command line ends with %j", async (text) => {
    await going();
    await print({ ...answer, is_error: true, result: text });
    await runs.idle();
    expect(stateOf(id)).toBe("interrupted");
    expect(sentences(id).join("\n")).toContain(CONNECTION_LOST);
    expect(sentences(id).join("\n")).toContain(text);
  });

  it.each([
    ["API Error: 401 invalid credential", 401],
    ["API Error: 400 Budget has been exceeded! Current cost: 5.01", 400],
    ["API Error: 529 Overloaded: the connection pool timed out", 529],
    ["The file says: Connection error.", null],
    ["API Error: Connection error.", 502],
    ["Request timed out", 504],
  ])("keeps another failure as the failed run it was: %s", async (text, status) => {
    await going();
    await print({ ...answer, is_error: true, result: text, api_error_status: status });
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "failed" } });
  });
});

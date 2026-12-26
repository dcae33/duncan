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
let offset: number;
let fed: number;
let runs: HostRuns;

const now = (): Date => new Date(Date.now() + offset);

function hostRuns(changed: Partial<HostRunsContext> & Record<string, unknown> = {}): HostRuns {
  return createHostRuns({ install: { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [process.execPath, join(base, "stand-in.mjs")], environment: { FEED: feed }, now, tickMs: 20, silentAfterSleepMs: 600, ...changed });
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-after-a-sleep-")));
  root = join(base, "install");
  feed = join(base, "feed");
  offset = 0;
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

function print(event: Record<string, unknown>): void {
  fed += 1;
  writeFileSync(join(feed, "next"), JSON.stringify(event));
  renameSync(join(feed, "next"), join(feed, `${fed}.json`));
}

const answer = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.01, usage: {} };
const toolUse = { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_t", name: "Bash", input: { command: "sleep 1" } }] } };
const toolResult = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_t", content: "ok" }] } };
const words = { type: "assistant", message: { content: [{ type: "text", text: "Looking." }] } };

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await pause(20);
  }
}

async function going(): Promise<string> {
  const started = runs.start({ project: null, words: "Work." });
  if (!("session" in started)) throw new Error(started.refused);
  const { id } = started.session;
  await until(() => readEvents(root, id).some((event) => "line" in event));
  return id;
}

const stateOf = (id: string): string | undefined => readSession(root, id)?.state;
const sentences = (id: string): string[] => readEvents(root, id).flatMap((event) => ("host" in event ? [event.host] : []));
/** The machine sleeps for hours: the host finds the clock far on at its next tick. */
async function sleep(hours: number): Promise<void> {
  offset += hours * HOUR;
  await pause(150);
}

describe("what a time limit makes of a sleep", () => {
  it("a code is over, since a code is judged by the time of day", async () => {
    const pairing = createPairing(root, now);
    const opened = pairing.openCode() as { code: string };
    offset += CODE_LIFE_MS + 1000;
    expect(await pairing.take(opened.code, "phone")).toEqual({ refused: true });
  });

  it("a waiting question still takes its answer, and the run ends as any run", async () => {
    const id = await going();
    print(toolUse);
    writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: "toolu_t", tool: "Bash", input: { command: "touch a" } });
    await until(() => stateOf(id) === "waiting-for-person");
    await sleep(10);
    await pause(900);
    expect(stateOf(id)).toBe("waiting-for-person");
    expect(runs.approvals.answerStep(id, "toolu_t", { decision: "allow" })).toHaveProperty("answered");
    print(toolResult);
    print(words);
    print(answer);
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
  });

  it("a run is not cut for the time the machine slept, and still is for the time it ran", async () => {
    runs = hostRuns({ runLimitMs: 1_500 });
    const id = await going();
    print(toolUse);
    await sleep(30);
    expect(stateOf(id)).toBe("running");
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "cut" } });
  });
});

describe("a connection to the model that did not survive", () => {
  it("ends a run that says nothing after a sleep while it waits for the model, with a sentence and the way to go on", async () => {
    const id = await going();
    await sleep(2);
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
    print(words);
    print(answer);
    await runs.idle();
    expect(stateOf(id)).toBe("done");
  });

  it("leaves a run alone that answers after the sleep, however long it takes after that", async () => {
    const id = await going();
    await sleep(2);
    print(words);
    await pause(1_200);
    expect(stateOf(id)).toBe("running");
  });

  it("leaves a run alone while a tool is at work, and ends it when the model says nothing after the tool is done", async () => {
    const id = await going();
    print(toolUse);
    await pause(200);
    await sleep(2);
    await pause(1_200);
    expect(stateOf(id)).toBe("running");
    print(toolResult);
    await until(() => stateOf(id) === "interrupted");
    expect(sentences(id)).toContain(CONNECTION_LOST_AFTER_SLEEP);
  });

  it("leaves a run alone while the tool of a subagent is open", async () => {
    const id = await going();
    print({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_s", name: "Task", input: { prompt: "look" } }] } });
    await pause(200);
    print({ ...toolUse, parent_tool_use_id: "toolu_s" });
    print({ ...toolResult, parent_tool_use_id: "toolu_s" });
    await sleep(2);
    await pause(1_200);
    expect(stateOf(id)).toBe("running");
  });

  it("leaves a run alone while a hook is at work, as tests run at the end of a turn are", async () => {
    const id = await going();
    print(words);
    print({ type: "system", subtype: "hook_started", hook_id: "stop-1" });
    await pause(200);
    await sleep(2);
    await pause(1_200);
    expect(stateOf(id)).toBe("running");
    print({ type: "system", subtype: "hook_response", hook_id: "stop-1" });
    await until(() => stateOf(id) === "interrupted");
  });

  it("does not end a run that is silent without a sleep", async () => {
    const id = await going();
    await pause(1_200);
    expect(stateOf(id)).toBe("running");
  });

  it("leaves alone a run with a held question, also where no step is open in its lines", async () => {
    const id = await going();
    writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: "toolu_t", tool: "Bash", input: { command: "touch a" } });
    await until(() => stateOf(id) === "waiting-for-person");
    await sleep(2);
    await pause(1_200);
    expect(stateOf(id)).toBe("waiting-for-person");
  });

  it("starts its count anew at each retry the command line says, which shows that it is at work on the connection", async () => {
    const id = await going();
    await sleep(2);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await pause(350);
      print({ type: "system", subtype: "api_retry", attempt, max_retries: 10 });
    }
    expect(stateOf(id)).toBe("running");
    await until(() => stateOf(id) === "interrupted");
  });

  it("takes a clock set back for no sleep, and counts nothing of it to the cap", async () => {
    runs = hostRuns({ runLimitMs: HOUR });
    const id = await going();
    await sleep(-2);
    await pause(1_200);
    expect(stateOf(id)).toBe("running");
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
    const id = await going();
    print({ ...answer, is_error: true, result: text });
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
    const id = await going();
    print({ ...answer, is_error: true, result: text, api_error_status: status });
    await runs.idle();
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "failed" } });
  });
});

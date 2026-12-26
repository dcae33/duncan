import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));
let TEST_ROOT: string;

import { askingFoldersOf, writeRequest } from "../host/asking";
import { endHost, startHost } from "../host/instance";
import { marksOf, nextInLine, placesTaken, startsAtOnce, type LineRules } from "../host/line";
import { recoverSessions } from "../host/recovery";
import { createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { readEvents, readSession, sessionFolder, type HostSessionRecord } from "../host/sessions";
import { createRunSteps } from "../host/steps";
import * as session from "../models/session";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { standInProgram } from "./helpers/stand-in-program";

/** The runs are the test's own: each says what the test has it say and ends when the test ends it. */
jest.mock("../models/session", () => {
  const actual = jest.requireActual<typeof session>("../models/session");
  return { ...actual, startSession: jest.fn() };
});
const started = jest.mocked(session.startSession);

jest.setTimeout(30_000);

const AT = Date.parse("2026-12-20T10:00:00.000Z");

interface OwnRun {
  say: (line: Record<string, unknown>) => void;
  end: () => void;
}

let base: string;
let root: string;
let open: Map<string, OwnRun>;
let order: string[];
let made: HostRuns[];
let clock: number;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-line-")));
  root = join(base, "install");
  TEST_ROOT = root;
  mkdirSync(root);
  open = new Map();
  order = [];
  made = [];
  clock = AT;
  started.mockReset().mockImplementation(
    (request) =>
      new Promise((resolve) => {
        const id = basename(dirname(String(request.conversationFolder)));
        const end = (exitCode: number | null): void => {
          open.delete(id);
          const result = { type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01 };
          resolve({ stdout: JSON.stringify(result), stderr: "", exitCode, timedOut: false, interrupted: false, signInFound: "not-proven" });
        };
        open.set(id, { say: (line) => request.follow?.(JSON.stringify({ session_id: `c-${id}`, ...line })), end: () => end(0) });
        order.push(id);
        request.beforeRun?.(undefined);
        request.stop?.addEventListener("abort", () => end(null));
      }),
  );
});

afterEach(async () => {
  for (const host of made) await host.endAll();
  rmSync(base, { recursive: true, force: true });
});

type Line = HostRunsContext["line"];

function hostRuns(atOnce: number, line?: Line, extra: Partial<HostRunsContext> = {}): HostRuns {
  const host = createHostRuns({
    install: { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX },
    program: ["claude"],
    approvalProgram: ["/usr/bin/node", "/engine/index.js"],
    atOnce: { count: atOnce },
    runBy: "program",
    now: () => new Date((clock += 1000)),
    ...(line === undefined ? {} : { line }),
    ...extra,
  });
  made.push(host);
  return host;
}

const WAITING: Line = { waitingHoldsNoPlace: true };

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function start(host: HostRuns, name?: string): string {
  const answer = host.start({ project: null, words: "Hello.", ...(name === undefined ? {} : { name }) });
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.id;
}
const startMany = (host: HostRuns, count: number, name?: string): string[] => Array.from({ length: count }, () => start(host, name));

const record = (id: string): HostSessionRecord => readSession(root, id) as HostSessionRecord;
const written = (id: string): string => readFileSync(join(sessionFolder(root, id), "session.json"), "utf-8");
const runningOf = (ids: string[]): string[] => ids.filter((id) => open.has(id));
/** Each session's place, "behind" where its name is before it, "running" or its state. */
const standing = (ids: string[]): (string | number)[] =>
  ids.map((id) => {
    if (open.has(id)) return "running";
    const { state, place, behindName } = record(id);
    if (state !== "waiting-turn") return state;
    return behindName === true ? "behind" : (place as number);
  });

const run = (id: string): OwnRun => open.get(id) as OwnRun;
const use = (id: string, step: string, parent: string | null = null, tool = "Bash"): void => run(id).say({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id: step, name: tool, input: {} }] } });
const result = (id: string, step: string): void => run(id).say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: step, content: "done" }] } });
const task = (id: string, subtype: string, taskId: string, extra: Record<string, unknown> = {}): void => run(id).say({ type: "system", subtype, task_id: taskId, ...extra });

const heldOf = (id: string): string[] => (record(id).held ?? []).map((step) => step.id);

/** The run asks for the step, and the host holds it. */
async function ask(id: string, step: string): Promise<void> {
  writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: step, tool: "Bash", input: { command: "true" } });
  await until(() => heldOf(id).includes(step), `the step ${step} held`);
}

/** The run begins a step and asks for it. */
async function holds(id: string, step = "s1"): Promise<void> {
  use(id, step);
  await ask(id, step);
}

function allow(host: HostRuns, id: string, step = "s1", name = record(id).name): void {
  const answer = host.approvals.answerStep(id, step, { decision: "allow" }, name);
  if ("refused" in answer) throw new Error(answer.refused);
}

async function end(host: HostRuns, id: string): Promise<void> {
  const ended = (record(id).ended ?? []).length;
  run(id).end();
  await until(() => (record(id).ended ?? []).length > ended, "the run's end");
  await new Promise((resolve) => setImmediate(resolve));
}

describe("who may start, asked with no run", () => {
  const rules: LineRules = { atOnce: 2, atOncePerName: 1, freedPerName: 1 };

  it("counts every run but one waiting of each name, the sessions without a name together", () => {
    const [isWaiting] = [true];
    const taken = placesTaken(rules, [{ name: "a", isWaiting }, { name: "a", isWaiting }, { name: "b", isWaiting }, { isWaiting }, { isWaiting }, { name: "a" }]);
    expect(taken.all).toBe(3);
    expect([...taken.ofName]).toEqual([["a", 2], [undefined, 1]]);
  });

  it("takes the oldest whose name has room, and none where the host is full", () => {
    const line = [{ name: "a" }, {}, { name: "b" }];
    expect(nextInLine(rules, [{ name: "a" }], line)).toBe(1);
    expect(nextInLine(rules, [{ name: "a" }, {}], line)).toBe(-1);
    expect(nextInLine(rules, [{ name: "c" }], line)).toBe(0);
  });

  it("starts a new one at once only where nobody before it may start", () => {
    expect(startsAtOnce(rules, [{ name: "a" }], [{ name: "a" }], "b")).toBe(true);
    expect(startsAtOnce(rules, [{ name: "a" }], [{ name: "c" }], "b")).toBe(false);
    expect(startsAtOnce(rules, [{ name: "a" }], [{ name: "a" }], "a")).toBe(false);
  });

  it("gives a place to each that may be next, and counts the older ones of a name before it", () => {
    expect(marksOf(rules, [], [{ name: "a" }, { name: "a" }, {}, {}, { name: "b" }])).toEqual([{ place: 1 }, { behindName: true }, { place: 2 }, { place: 3 }, { place: 4 }]);
  });
});

describe("what a run does beside what it asks, asked with no run", () => {
  const steps = (...lines: unknown[]): ReturnType<typeof createRunSteps> => {
    const read = createRunSteps();
    for (const line of lines) read.read(typeof line === "string" ? line : JSON.stringify(line));
    return read;
  };
  const used = (id: string, parent: string | null = null): unknown => ({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "tool_use", id }] } });
  const resulted = (id: string): unknown => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id }] } });

  it("is nothing where every other step has its result, whatever the order", () => {
    expect(steps(resulted("b"), used("a"), used("b")).isOnlyWaiting(["a"])).toBe(true);
    expect(steps(used("a"), used("b")).isOnlyWaiting(["a"])).toBe(false);
  });

  it("leaves out each step that started an agent the held one stands in, and no other", () => {
    const read = steps(used("outer"), used("inner", "outer"), used("held", "inner"));
    expect(read.isOnlyWaiting(["held"])).toBe(true);
    read.read(JSON.stringify(used("beside", "outer")));
    expect(read.isOnlyWaiting(["held"])).toBe(false);
  });

  it("counts a task until the command line says it ended, in each of its ways", () => {
    for (const ending of [{ subtype: "task_notification", status: "completed" }, { subtype: "task_updated", patch: { status: "failed" } }, { subtype: "task_updated", patch: { status: "killed" } }]) {
      const read = steps(used("bg"), { type: "system", subtype: "task_started", task_id: "t", tool_use_id: "bg" }, resulted("bg"), used("held"));
      expect(read.isOnlyWaiting(["held"])).toBe(false);
      read.read(JSON.stringify({ type: "system", subtype: "task_updated", task_id: "t", patch: { is_backgrounded: true } }));
      expect(read.isOnlyWaiting(["held"])).toBe(false);
      read.read(JSON.stringify({ type: "system", task_id: "t", ...ending }));
      expect(read.isOnlyWaiting(["held"])).toBe(true);
    }
  });

  it("passes over a line that is no event", () => {
    expect(steps("not json", "null", { type: "assistant" }, used("held")).isOnlyWaiting(["held"])).toBe(true);
  });

  it.each([
    ["a line that is null", "null"],
    ["a line that is a number", "5"],
    ["a block that is null", { type: "assistant", message: { content: [null] } }],
    ["a block that is no object", { type: "user", message: { content: [7, "text"] } }],
    ["a message that is null", { type: "assistant", message: null }],
  ])("passes over %s without a fault", (_what, broken) => {
    expect(steps(used("held"), broken).isOnlyWaiting(["held"])).toBe(true);
  });

  const agent = (id: string, parent: string | null = null): unknown[] => [used(id, parent), { type: "system", subtype: "task_started", task_id: `task-${id}`, tool_use_id: id }];
  /** The step of an agent in the background has its result as soon as the agent is started. */
  const background = (id: string, parent: string | null = null): unknown[] => [...agent(id, parent), resulted(id)];
  const over = (id: string): unknown => ({ type: "system", subtype: "task_notification", task_id: `task-${id}`, status: "completed" });
  const answered = { type: "result", subtype: "success" };
  const goesOnAgain = { type: "system", subtype: "init" };
  const says = (parent: string | null = null): unknown => ({ type: "assistant", parent_tool_use_id: parent, message: { content: [{ type: "text", text: "On it." }] } });

  it.each<[string, boolean, string[], unknown[]]>([
    ["the first agent's own step", true, ["held"], [used("held")]],
    ["a step inside an agent in the foreground", true, ["held"], [...agent("a"), used("held", "a")]],
    ["a step two agents deep, both in the foreground", true, ["held"], [...agent("a"), ...agent("b", "a"), used("held", "b")]],
    ["two steps at once", true, ["one", "two"], [used("one"), used("two")]],
    ["a step of the first agent and one inside an agent", true, ["mine", "theirs"], [...agent("a"), used("mine"), used("theirs", "a")]],
    ["a held step that has its result", false, ["held"], [used("held"), resulted("held")]],
    ["a held step that has its result beside an open one", false, ["done", "open"], [used("done"), resulted("done"), used("open")]],
    ["a request before the line of its step", false, ["held"], []],
    ["a request before its line beside a held step", false, ["one", "two"], [used("one")]],
    ["an agent in the background while the first one goes on", false, ["held"], [...background("a"), used("held", "a")]],
    ["an agent in the background while the first one holds a step too", true, ["mine", "theirs"], [...background("a"), used("mine"), used("theirs", "a")]],
    ["an agent in the background after the first one's result", true, ["held"], [...background("a"), answered, used("held", "a")]],
    ["that agent speaking after the first one's result", true, ["held"], [...background("a"), answered, says("a"), used("held", "a")]],
    ["the first agent going on after its result", false, ["held"], [...background("a"), answered, used("held", "a"), goesOnAgain]],
    ["the first agent speaking again after its result", false, ["held"], [...background("a"), answered, used("held", "a"), says()]],
    ["an agent in the background of one that goes on", false, ["held"], [...background("a"), ...background("b", "a"), answered, used("held", "b")]],
    ["an agent in the background of one that has ended", true, ["held"], [...background("a"), ...background("b", "a"), answered, over("a"), used("held", "b")]],
    ["an agent in the foreground of one in the background", true, ["held"], [...background("a"), ...agent("b", "a"), answered, used("held", "b")]],
  ])("says of %s whether the run only waits: %s", (_what, isWaiting, held, lines) => {
    expect(steps(...lines).isOnlyWaiting(held)).toBe(isWaiting);
  });
});

describe("one name's share", () => {
  it("keeps a name's second session waiting while another name's runs, and starts it when the first ends", async () => {
    const host = hostRuns(3, { atOncePerName: 1 });
    const [a1, a2, b1] = [start(host, "a"), start(host, "a"), start(host, "b")];
    expect(standing([a1, a2, b1])).toEqual(["running", "behind", "running"]);
    expect(record(a2).place).toBeUndefined();
    await end(host, a1);
    expect(standing([a1, a2, b1])).toEqual(["done", "running", "running"]);
    expect(record(a2).behindName).toBeUndefined();
  });

  it("numbers the others so that 1 is the next, and drops the word when it no longer holds", async () => {
    const host = hostRuns(2, { atOncePerName: 1 });
    const [a1, c1, a2, b1, d1] = [start(host, "a"), start(host, "c"), start(host, "a"), start(host, "b"), start(host, "d")];
    expect(standing([a2, b1, d1])).toEqual(["behind", 1, 2]);
    await end(host, c1);
    expect(standing([a2, b1, d1])).toEqual(["behind", "running", 1]);
    await end(host, b1);
    expect(standing([a2, d1])).toEqual(["behind", "running"]);
    await end(host, d1);
    expect(standing([a2])).toEqual(["behind"]);
    await end(host, a1);
    expect(standing([a2])).toEqual(["running"]);
  });

  it("holds up no other name with ten sessions in the line, and keeps the order inside the name", async () => {
    const host = hostRuns(3, { atOncePerName: 1 });
    const ofA = startMany(host, 11, "a");
    const [b1, n1, n2] = [start(host, "b"), start(host), start(host)];
    expect(runningOf([...ofA, b1, n1, n2])).toEqual([ofA[0], b1, n1]);
    expect(standing([ofA[1], ofA[10], n2])).toEqual(["behind", "behind", 1]);
    for (let at = 0; at < 10; at += 1) {
      await end(host, ofA[at]);
      if (at === 0) {
        // The place went to the oldest that might take it, which is the name's next one.
        expect(runningOf([...ofA, n2])).toEqual([ofA[1]]);
      }
      expect(runningOf(ofA)).toEqual([ofA[at + 1]]);
    }
  });

  it("never holds back the sessions without a name, and counts a question like a session", () => {
    const host = hostRuns(10, { atOncePerName: 1 });
    expect(runningOf(startMany(host, 3))).toHaveLength(3);
    const asked = host.ask({ words: "What is this?", name: "a" });
    const id = "session" in asked ? asked.session.id : "";
    expect(standing([id, start(host, "a")])).toEqual(["running", "behind"]);
  });

  it("lets a second setting stand alone: with waiting freed, a name has no limit of its own", () => {
    const host = hostRuns(3, WAITING);
    expect(runningOf(startMany(host, 3, "a"))).toHaveLength(3);
  });
});

describe("a session that waits for its person", () => {
  it.each([undefined, false])("keeps its place where the setting is %s", async (waitingHoldsNoPlace) => {
    const host = hostRuns(1, { atOncePerName: 1, ...(waitingHoldsNoPlace === undefined ? {} : { waitingHoldsNoPlace }) });
    const [a1, b1] = [start(host, "a"), start(host, "b")];
    await holds(a1);
    expect(standing([b1])).toEqual([1]);
  });

  it("holds none with it, and goes on at once when answered, so that nobody new starts until the number is right", async () => {
    const host = hostRuns(1, WAITING);
    const [a1, b1, c1] = [start(host, "a"), start(host, "b"), start(host, "c")];
    await holds(a1);
    expect(standing([a1, b1, c1])).toEqual(["running", "running", 1]);
    allow(host, a1);
    expect(record(a1).state).toBe("running");
    await end(host, b1);
    expect(standing([c1])).toEqual([1]);
    await end(host, a1);
    expect(standing([c1])).toEqual(["running"]);
  });

  it("frees its name's place too", async () => {
    const host = hostRuns(5, { atOncePerName: 1, ...WAITING });
    const [a1, a2, a3] = startMany(host, 3, "a");
    await holds(a1);
    expect(standing([a2, a3])).toEqual(["running", "behind"]);
    allow(host, a1);
    await end(host, a2);
    expect(standing([a3])).toEqual(["behind"]);
    await end(host, a1);
    expect(standing([a3])).toEqual(["running"]);
  });

  it("counts many answered at the same moment, and starts nobody before the number is right", async () => {
    const host = hostRuns(2, WAITING);
    const ids = ["a", "b", "c", "d"].map((name) => start(host, name));
    for (const id of ids) await holds(id);
    const [e, f] = [start(host, "e"), start(host, "f")];
    expect(runningOf([...ids, e, f])).toHaveLength(6);
    const g = start(host, "g");
    for (const id of ids) allow(host, id);
    expect(standing([g])).toEqual([1]);
    for (const id of ids.slice(0, 4)) await end(host, id);
    expect(standing([g])).toEqual([1]);
    await end(host, e);
    expect(standing([g])).toEqual(["running"]);
  });

  it("keeps its place beyond the number of a name, and takes the room when an older one is answered", async () => {
    const host = hostRuns(1, { ...WAITING, waitingAtMost: 2 });
    const a1 = start(host, "a");
    await holds(a1);
    const a2 = start(host, "a");
    await holds(a2);
    const a3 = start(host, "a");
    const [b1, c1] = [start(host, "b"), start(host, "c")];
    await holds(a3);
    expect(standing([a3, b1])).toEqual(["running", 1]);
    // The third takes the room of the one answered, which frees a place; the answered one goes on beside.
    allow(host, a1);
    expect(standing([b1])).toEqual([1]);
    await end(host, a1);
    expect(standing([b1, c1])).toEqual(["running", 1]);
    // Another name's waiting holds no place, whatever this name's number is.
    await holds(b1);
    expect(standing([c1])).toEqual(["running"]);
  });

  it("frees as many of a name as the number, whichever began to wait first", async () => {
    const host = hostRuns(2, { ...WAITING, waitingAtMost: 1, atOncePerName: 1 });
    const a1 = start(host, "a");
    const b1 = start(host, "b");
    await holds(b1);
    await holds(a1);
    const a2 = start(host, "a");
    await holds(a2);
    const [a3] = [start(host, "a")];
    expect(standing([a3])).toEqual(["behind"]);
    allow(host, a1);
    // The second takes the room the first one left, so the name still has one that counts: the first.
    expect(standing([a3])).toEqual(["behind"]);
    await end(host, a1);
    expect(standing([a3])).toEqual(["running"]);
  });

  it("holds none for five of a name when the number is left out, and the sessions without a name share it", async () => {
    const host = hostRuns(1, WAITING);
    for (let count = 0; count < 5; count += 1) await holds(start(host));
    const sixth = start(host);
    await holds(sixth);
    expect(standing([start(host)])).toEqual([1]);
    expect(open.size).toBe(6);
  });

  it("counts again in its next run, though the last ended while it waited", async () => {
    const host = hostRuns(1, WAITING);
    const a = start(host, "a");
    await holds(a);
    await host.stop(a, "a");
    host.send(a, "Again.", "a");
    expect(standing([a, start(host, "b")])).toEqual(["running", 1]);
  });

  it("gives its room on when it is stopped", async () => {
    const host = hostRuns(1, { ...WAITING, waitingAtMost: 1 });
    const a1 = start(host, "a");
    await holds(a1);
    const a2 = start(host, "a");
    await holds(a2);
    const b1 = start(host, "b");
    expect(standing([b1])).toEqual([1]);
    await host.stop(a1, "a");
    expect(standing([a1, b1])).toEqual(["done", "running"]);
  });
});

describe("the steps beside the held one", () => {
  /** One session at once, one that waits in the line behind it. */
  async function pair(): Promise<{ host: HostRuns; a: string; b: string }> {
    const host = hostRuns(1, WAITING);
    const [a, b] = [start(host, "a"), start(host, "b")];
    return { host, a, b };
  }

  it("keep the place while one works, and the next starts the moment it ends", async () => {
    const { a, b } = await pair();
    use(a, "s1");
    use(a, "s2");
    await ask(a, "s1");
    expect(standing([b])).toEqual([1]);
    result(a, "s2");
    expect(order).toEqual([a, b]);
  });

  it("count one inside an agent, at any depth, and not the steps that started those agents", async () => {
    const { a, b } = await pair();
    use(a, "agent", null, "Agent");
    task(a, "task_started", "t1", { tool_use_id: "agent", is_backgrounded: false });
    use(a, "deeper", "agent", "Agent");
    task(a, "task_started", "t2", { tool_use_id: "deeper", is_backgrounded: false });
    use(a, "held", "deeper");
    use(a, "beside", "agent");
    await ask(a, "held");
    expect(standing([b])).toEqual([1]);
    result(a, "beside");
    expect(standing([b])).toEqual(["running"]);
  });

  it("count an agent that runs in the background after its step has its result", async () => {
    const { a, b } = await pair();
    use(a, "agent", null, "Agent");
    task(a, "task_started", "t1", { tool_use_id: "agent", is_backgrounded: true });
    result(a, "agent");
    await holds(a, "mine");
    expect(standing([b])).toEqual([1]);
    task(a, "task_notification", "t1", { tool_use_id: "agent", status: "completed" });
    expect(standing([b])).toEqual(["running"]);
  });

  it("count the first agent while it goes on beside a background agent that asks, until it has printed its result", async () => {
    const { a, b } = await pair();
    use(a, "agent", null, "Agent");
    task(a, "task_started", "t1", { tool_use_id: "agent", is_backgrounded: true });
    result(a, "agent");
    use(a, "inside", "agent");
    await ask(a, "inside");
    expect(standing([b])).toEqual([1]);
    run(a).say({ type: "result", subtype: "success" });
    expect(standing([b])).toEqual(["running"]);
  });

  it("count a background agent that asks as no wait until the first agent holds a step of its own", async () => {
    const { a, b } = await pair();
    use(a, "agent", null, "Agent");
    task(a, "task_started", "t1", { tool_use_id: "agent", is_backgrounded: true });
    result(a, "agent");
    use(a, "inside", "agent");
    await ask(a, "inside");
    use(a, "mine");
    expect(standing([b])).toEqual([1]);
    await ask(a, "mine");
    expect(standing([b])).toEqual(["running"]);
  });

  it("count a command in the background", async () => {
    const { a, b } = await pair();
    use(a, "bg");
    task(a, "task_started", "t1", { tool_use_id: "bg", is_backgrounded: true });
    result(a, "bg");
    await holds(a, "mine");
    expect(standing([b])).toEqual([1]);
    task(a, "task_updated", "t1", { patch: { status: "completed" } });
    expect(standing([b])).toEqual(["running"]);
  });

  it("are not known to be none while the held step's own line is still to come from inside an agent", async () => {
    const { a, b } = await pair();
    use(a, "agent", null, "Agent");
    await ask(a, "inside");
    expect(standing([b])).toEqual([1]);
    use(a, "inside", "agent");
    expect(standing([b])).toEqual(["running"]);
  });

  it("do not free a place where nothing is held, though every step has ended", async () => {
    const { a, b } = await pair();
    use(a, "s1");
    result(a, "s1");
    expect(standing([b])).toEqual([1]);
  });

  it("are not known to be none where the request comes before the line of the only step", async () => {
    const { a, b } = await pair();
    await ask(a, "s1");
    expect(standing([b])).toEqual([1]);
    use(a, "s1");
    expect(standing([b])).toEqual(["running"]);
  });

  it("count a step the host refused without showing it until its result", async () => {
    const { a, b } = await pair();
    use(a, "bad");
    writeFileSync(join(askingFoldersOf(sessionFolder(root, a)).asked, "bad.json"), "{}");
    await until(() => readEvents(root, a).some((event) => "host" in event && event.host.startsWith("The host refused")), "the refusal");
    expect(standing([b])).toEqual([1]);
    await holds(a, "shown");
    expect(standing([b])).toEqual([1]);
    result(a, "bad");
    expect(standing([b])).toEqual(["running"]);
  });

  it("are none with two held at once, and not before the second is held", async () => {
    const { host, a, b } = await pair();
    use(a, "s1");
    use(a, "s2");
    await ask(a, "s1");
    expect(standing([b])).toEqual([1]);
    await ask(a, "s2");
    expect(standing([b])).toEqual(["running"]);
    allow(host, a, "s1");
    const c = start(host, "c");
    await end(host, b);
    // The answered step runs now, beside the one still held.
    expect(standing([c])).toEqual([1]);
    result(a, "s1");
    expect(standing([c])).toEqual(["running"]);
  });

  it("are those of the run that goes, and nothing a run before left open", async () => {
    const host = hostRuns(1, WAITING);
    const a = start(host, "a");
    use(a, "left");
    task(a, "task_started", "t1", { tool_use_id: "left" });
    host.send(a, "Go on.", "a");
    await end(host, a);
    await until(() => open.has(a) && record(a).runs === 2, "the second run");
    const b = start(host, "b");
    await holds(a, "mine");
    expect(standing([b])).toEqual(["running"]);
  });
});

describe("a session that goes on or is tried again", () => {
  it("takes its turn again for its waiting message, and counts once", async () => {
    const host = hostRuns(2, { atOncePerName: 1, ...WAITING });
    const a1 = start(host, "a");
    host.send(a1, "More.", "a");
    const b1 = start(host, "b");
    await end(host, a1);
    await until(() => record(a1).runs === 2, "the second run");
    expect(standing([a1, b1, start(host, "c")])).toEqual(["running", "running", 1]);
  });

  it("counts while its start is tried again after it could not be written", async () => {
    const said = jest.spyOn(console, "error").mockImplementation(() => {});
    const host = hostRuns(1, { atOncePerName: 1 });
    const [b1, a1] = [start(host, "b"), start(host, "a")];
    chmodSync(sessionFolder(root, a1), 0o500);
    await end(host, b1);
    const c1 = start(host, "c");
    // Looked at within the pause, before the start is tried again.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(standing([c1])).toEqual([1]);
    expect(open.size).toBe(0);
    chmodSync(sessionFolder(root, a1), 0o700);
    await until(() => open.size > 0, "a start");
    said.mockRestore();
  });
});

describe("a session that is passed over", () => {
  it("leaves the line on a stop and on a message taken back, with no word left behind", async () => {
    const host = hostRuns(3, { atOncePerName: 1 });
    const [a1, a2, a3, a4] = startMany(host, 4, "a");
    await host.stop(a2, "a");
    await until(() => record(a2).state === "done", "the stop");
    expect(record(a2)).toMatchObject({ lastEnd: { how: "stopped" } });
    expect(written(a2)).not.toContain("behindName");
    expect(host.takeBack(a3, record(a3).waiting[0].id, "a")).toHaveProperty("takenBack");
    expect(record(a3).state).toBe("done");
    expect(written(a3)).not.toContain("behindName");
    await end(host, a1);
    expect(standing([a2, a3, a4])).toEqual(["done", "done", "running"]);
  });

  it("is told of without the word where the record could not be written at its stop", async () => {
    const said = jest.spyOn(console, "error").mockImplementation(() => {});
    const host = hostRuns(3, { atOncePerName: 1 });
    const [, a2] = startMany(host, 2, "a");
    chmodSync(sessionFolder(root, a2), 0o500);
    await host.stop(a2, "a");
    const told = host.asItStands?.(record(a2)) as HostSessionRecord;
    expect(told.state).toBe("done");
    expect(told).not.toHaveProperty("behindName");
    chmodSync(sessionFolder(root, a2), 0o700);
    said.mockRestore();
  });

  it("is left out of the line by the host's end as every session is, and a new host starts afresh", async () => {
    const host = hostRuns(1, { atOncePerName: 1, ...WAITING });
    const a1 = start(host, "a");
    await holds(a1);
    const [b1, b2, c1] = [start(host, "b"), start(host, "b"), start(host, "c")];
    expect(standing([b1, b2, c1])).toEqual(["running", "behind", 1]);
    await host.endAll();
    expect([a1, b1, b2, c1].map((id) => record(id).state)).toEqual(["interrupted", "interrupted", "done", "done"]);
    for (const id of [b2, c1]) expect(written(id)).not.toMatch(/behindName|"place"/);
    await recoverSessions(root);
    const next = hostRuns(1, { atOncePerName: 1, ...WAITING });
    next.goOn(a1, "a");
    next.send(b2, "More.", "b");
    next.send(b1, "Go on.", "b");
    expect(standing([a1, b2, b1])).toEqual(["running", 1, "behind"]);
  });

  it("is left out by the start after a host that was killed", async () => {
    const host = hostRuns(2, { atOncePerName: 1 });
    const [, a2] = startMany(host, 2, "a");
    expect(record(a2).behindName).toBe(true);
    await recoverSessions(root);
    expect(record(a2).state).toBe("done");
    expect(written(a2)).not.toContain("behindName");
  });
});

describe("the records of the line", () => {
  const person = (extra: Partial<HostRunsContext> = {}): HostRuns => hostRuns(1, undefined, { runBy: "person", ...extra });
  const told = (id: string): unknown => {
    const { state, place, behindName, changedAt } = record(id);
    return { state, place, behindName, changedAt };
  };

  it("are written without the two settings as they always were: each place, at each look", async () => {
    const host = person();
    const [a, b, c] = [start(host), start(host), start(host)];
    expect(standing([a, b, c])).toEqual(["running", 1, 2]);
    await holds(a);
    expect(standing([b, c])).toEqual([1, 2]);
    const before = record(b).changedAt;
    const d = start(host);
    expect(record(b).changedAt > before).toBe(true);
    expect(standing([b, c, d])).toEqual([1, 2, 3]);
    allow(host, a);
    await end(host, a);
    expect(standing([b, c, d])).toEqual(["running", 1, 2]);
    expect(written(c)).not.toContain("behindName");
    expect(Object.keys(JSON.parse(written(c)) as object)).toEqual(["format", "id", "project", "firstWords", "modelClass", "state", "startedAt", "changedAt", "conversation", "waiting", "place", "runs", "tokens", "costUsd"]);
  });

  it("keep their time on a program's host where only a place moved", async () => {
    const host = hostRuns(1);
    const [a, b, c] = [start(host, "a"), start(host, "b"), start(host, "c")];
    const before = [told(b), told(c)] as { changedAt: string }[];
    const d = start(host, "d");
    expect([told(b), told(c)]).toEqual(before);
    await end(host, a);
    expect(standing([b, c, d])).toEqual(["running", 1, 2]);
    expect(record(c).changedAt).toBe(before[1].changedAt);
  });

  it("are written with a new time where what they say of themselves changed, on a program's host", async () => {
    const host = hostRuns(2, { atOncePerName: 1 });
    const [b1, b2, a1, a2] = [start(host, "b"), start(host, "a"), start(host, "a"), start(host, "a")];
    expect(standing([b1, b2, a1, a2])).toEqual(["running", "running", "behind", "behind"]);
    const [first, second] = [record(a1).changedAt, record(a2).changedAt];
    await end(host, b1);
    expect([record(a1).changedAt, record(a2).changedAt]).toEqual([first, second]);
    await end(host, b2);
    expect(standing([a1, a2])).toEqual(["running", "behind"]);
  });

  it("are written with a new time where the word of its name goes and the session stays in the line", async () => {
    const host = hostRuns(1, { atOncePerName: 1 });
    const [, a1, a2] = [start(host, "b"), start(host, "a"), start(host, "a")];
    const before = record(a2).changedAt;
    host.takeBack(a1, record(a1).waiting[0].id, "a");
    expect(standing([a2])).toEqual([1]);
    expect(record(a2).changedAt > before).toBe(true);
  });
});

describe("the settings of a program's host", () => {
  it("reach its line", async () => {
    const passFile = join(base, "pass");
    const pass = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";
    writeFileSync(passFile, `${pass}\n`, { mode: 0o600 });
    const host = await startHost(root, 0, {
      program: { passFile, atOncePerName: 1 },
      runs: { program: ["claude"], approvalProgram: ["/usr/bin/node", "/engine/index.js"], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } },
    });
    if (!host.started) throw new Error(host.sentence);
    try {
      const program = standInProgram(host.handle.port, pass);
      const ask = async (name: string): Promise<string> => (JSON.parse((await program.ask("POST /api/session-start", { body: { project: null, words: "Hello.", name } })).text) as { session: { id: string } }).session.id;
      const [first, second] = [await ask("a"), await ask("a")];
      expect(standing([first, second])).toEqual(["running", "behind"]);
    } finally {
      await endHost(root, host);
    }
  });
});

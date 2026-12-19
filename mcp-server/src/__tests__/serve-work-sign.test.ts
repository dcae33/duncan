import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { drawSign, durationWords, signTimeWords, signWords } from "../dashboard/session-script";
import { appendEvent, createSession, updateSession, type HostSessionRecord, type RunEnd } from "../host/sessions";

/** The sign of work on a session's page, in the drawing the server makes, under a clock the test sets. */

let handle: ServeHandle;
let clock: Date;
const START = Date.parse("2026-12-16T02:22:38.900Z");
const moment = (seconds: number): string => new Date(START + seconds * 1000).toISOString();

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-work-sign-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  clock = new Date(START);
  handle = await startServer(0, { vendorFolder: join(TEST_ROOT, "vendor"), now: () => clock });
});

afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<string> => (await fetch(`http://127.0.0.1:${handle.port}${path}`)).text();

/** A session whose run 1 started at the moment 0, in the state given. */
function session(change: Partial<HostSessionRecord> = {}): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Find the port." });
  updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "running", runs: 1, running: { number: 1, startedAt: moment(0), host: { pid: 1, processStarted: null, pidSpace: null } }, ...change }));
  return id;
}

const line = (id: string, seconds: number, value: unknown): void => appendEvent(TEST_ROOT, id, { run: 1, at: moment(seconds), line: JSON.stringify(value) });
const ready = { type: "system", subtype: "init", model: "sonnet", session_id: "c1" };

/** The place of the sign in a whole page: from its opening to the controls after it. */
const signOf = (page: string): string => page.slice(page.indexOf('<div id="work-sign">'), page.indexOf('<div id="held-apart">')).trim();
const partOf = async (id: string): Promise<string> => (JSON.parse(await get(`/sessions/${id}/items?after=0`)) as { "work-sign": string })["work-sign"];

describe("the sign in the first drawing of the page", () => {
  it("is at the end of the conversation, above the box for the next message, before any script runs, and the word of the state at the top stays", async () => {
    const id = session();
    line(id, 2.3, ready);
    clock = new Date(START + 45_300);
    const page = await get(`/sessions/${id}`);
    const at = { conversation: page.indexOf('<div class="conversation"'), sign: page.indexOf('<div id="work-sign">'), box: page.indexOf('<form class="card message"'), script: page.indexOf("<script") };
    expect(at.conversation).toBeGreaterThan(0);
    expect(at.sign).toBeGreaterThan(at.conversation);
    expect(at.box).toBeGreaterThan(at.sign);
    expect(at.script).toBeGreaterThan(at.box);
    expect(page).toContain('<span class="pill prog">Running</span>');
    expect(signOf(page)).toBe(
      `<div id="work-sign"><p class="work-sign" data-kind="thinking" data-moving data-since="${moment(2.3)}" data-host-now="${moment(45.3)}"><span class="work-mark" aria-hidden="true"></span><span class="work-words">Thinking</span> <span class="work-time muted">last sign of life 43 s ago</span></p></div>`,
    );
  });

  it("carries the moment of the last event of the run, also when the conversation does not show it", async () => {
    const id = session();
    line(id, 2.3, ready);
    line(id, 30, { type: "system", subtype: "hook_started", hook_name: "PreToolUse" });
    clock = new Date(START + 35_000);
    const page = await get(`/sessions/${id}`);
    expect(page).not.toContain("PreToolUse");
    expect(signOf(page)).toContain(`data-since="${moment(30)}"`);
    expect(signOf(page)).toContain("last sign of life 5 s ago");
  });
});

describe("the sign for each state", () => {
  const drawn = async (change: Partial<HostSessionRecord>, lines: [number, unknown][], seconds: number): Promise<string> => {
    const id = session(change);
    for (const [at, value] of lines) line(id, at, value);
    clock = new Date(START + seconds * 1000);
    return signOf(await get(`/sessions/${id}`));
  };

  it("says starting before the command line is ready, and moves", async () => {
    const sign = await drawn({}, [], 5);
    expect(sign).toContain('data-kind="starting" data-moving');
    expect(sign).toContain('<span class="work-words">Starting the agent</span> <span class="work-time muted">last sign of life 5 s ago</span>');
  });

  it("names the step that runs as the conversation's step line does, and several open with the latest", async () => {
    const use = (stepId: string, command: string): unknown => ({ type: "assistant", message: { content: [{ type: "tool_use", id: stepId, name: "Bash", input: { command } }] } });
    expect(await drawn({}, [[2.3, ready], [3, use("toolu_1", "npm test")]], 4)).toContain('<span class="work-words">Running a step: Bash: npm test</span>');
    expect(await drawn({}, [[2.3, ready], [3, use("toolu_1", "npm test")], [3, use("toolu_2", "ls")], [3, use("toolu_3", "git status")]], 4)).toContain('<span class="work-words">Running 3 steps, the latest Bash: git status</span>');
  });

  it("says that a call failed and is tried again, with the attempt, and the status only when the line gave one", async () => {
    const retry = (attempt: number, status: number | null): unknown => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 600, error_status: status, error: "unknown" });
    expect(await drawn({}, [[2.3, ready], [10, retry(2, 529)]], 12)).toContain('<span class="work-words">A call to the service failed. Trying again, attempt 2 of 10 (status 529)</span>');
    const unknown = await drawn({}, [[2.3, ready], [10, retry(1, null)]], 12);
    expect(unknown).toContain('<span class="work-words">A call to the service failed. Trying again, attempt 1 of 10</span>');
    expect(unknown).toContain("data-moving");
  });

  it("says that the session waits for the person, for how long, and does not move", async () => {
    const sign = await drawn({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "rm x" }, at: moment(10), run: 1 }] }, [[2.3, ready]], 74);
    expect(sign).toContain('data-kind="waiting-for-person" data-since');
    expect(sign).not.toContain("data-moving");
    expect(sign).toContain('<span class="work-words">Waits for your answer</span> <span class="work-time muted">for 1 min 4 s</span>');
  });

  it("gives the place in the line while the session waits its turn, with no time, and does not move", async () => {
    const sign = await drawn({ state: "waiting-turn", place: 2 }, [], 10);
    expect(sign).toBe('<div id="work-sign"><p class="work-sign" data-kind="waiting-turn"><span class="work-mark" aria-hidden="true"></span><span class="work-words">Waits for a free place: number 2 in the line.</span></p></div>');
  });

  it("is gone after every way a run ends, and its place stays empty for the script", async () => {
    const ends: RunEnd[] = ["answered", "stopped", "failed", "cut", "refused"];
    for (const how of ends) {
      const id = session({ state: "done", lastEnd: { how, at: moment(9) } });
      updateSession(TEST_ROOT, id, ({ running: _running, ...record }) => record);
      line(id, 2.3, ready);
      expect(signOf(await get(`/sessions/${id}`))).toBe('<div id="work-sign"></div>');
      expect(await partOf(id)).toBe('<div id="work-sign"></div>');
    }
    const interrupted = session({ state: "interrupted" });
    updateSession(TEST_ROOT, interrupted, ({ running: _running, ...record }) => record);
    expect(signOf(await get(`/sessions/${interrupted}`))).toBe('<div id="work-sign"></div>');
  });
});

describe("the part the page asks for while it follows", () => {
  it("carries the sign, which changes with the events and the host's clock", async () => {
    const id = session();
    clock = new Date(START + 1000);
    expect(await partOf(id)).toContain("Starting the agent");
    line(id, 2.3, ready);
    clock = new Date(START + 10_300);
    expect(await partOf(id)).toContain(`<span class="work-words">Thinking</span> <span class="work-time muted">last sign of life 8 s ago</span>`);
    expect(await partOf(id)).toContain(`data-host-now="${moment(10.3)}"`);
  });
});

describe("the wording, one function used by the host and the browser", () => {
  it("counts in seconds up to a minute, then in minutes and seconds, and still so over an hour", () => {
    expect([5, 59.9, 64, 3665, -2].map(durationWords)).toEqual(["5 s", "59 s", "1 min 4 s", "61 min 5 s", "0 s"]);
    expect(signTimeWords({ kind: "thinking" }, 5)).toBe("last sign of life 5 s ago");
    expect(signTimeWords({ kind: "retrying", attempt: 1, most: 10 }, 64)).toBe("last sign of life 1 min 4 s ago");
    expect(signTimeWords({ kind: "waiting-for-person", since: "x" }, 3665)).toBe("for 61 min 5 s");
  });

  it("draws nothing when no run is going, and keeps a session's words as text", () => {
    expect(drawSign({ doing: { kind: "none" } })).toBe("");
    expect(signWords({ kind: "none" })).toBe("");
    expect(drawSign({ doing: { kind: "step", tool: "Bash", what: "echo <b>", open: 1 } })).toContain("Running a step: Bash: echo &lt;b&gt;");
  });
});

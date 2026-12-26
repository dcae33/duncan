import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedLine } from "../host/approvals";
import type { PlacedEvent } from "../host/follow";
import { appendEvent, createSession, sessionFolder, updateSession, type HeldStep, type HostSessionRecord, type SessionEvent } from "../host/sessions";
import { signWords } from "../dashboard/session-script";
import { readWorkSign, workSignOf, type WorkSign } from "../host/work-sign";

/** What a run is doing, read from events made for the test alone. */

let root: string;
let id: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "host-work-sign-"));
  id = createSession(root, { project: null, firstWords: "Look at the notes.", state: "running" }).id;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const START = Date.parse("2026-12-16T02:22:38.900Z");
const moment = (seconds: number): string => new Date(START + seconds * 1000).toISOString();

/** The record of a session whose run number 2 started at the moment 0. */
function running(change: Partial<HostSessionRecord> = {}): HostSessionRecord {
  return (
    updateSession(root, id, (record) => ({
      ...record,
      state: "running",
      runs: 2,
      running: { number: 2, startedAt: moment(0), host: { pid: 1, processStarted: null, pidSpace: null } },
      ...change,
    })) ?? (undefined as never)
  );
}

const ready = { type: "system", subtype: "init", model: "claude-sonnet-made-for-the-test", session_id: "c1" };
const hookLine = { type: "system", subtype: "hook_started", hook_name: "SessionStart" };
const retry = (attempt: number, status: number | null = null): unknown => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 600, error_status: status, error: "unknown" });
const thinkingTokens = (estimated: number): unknown => ({ type: "system", subtype: "thinking_tokens", estimated_tokens: estimated, estimated_tokens_delta: estimated });
const said = (text: string): unknown => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const use = (stepId: string, name: string, input: Record<string, unknown>): unknown => ({ type: "assistant", message: { content: [{ type: "tool_use", id: stepId, name, input }] } });
const result = (stepId: string): unknown => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: stepId, content: "done" }] } });

/** Events written one by one, each with the second it came at, read back with their places. */
function events(...written: [number, unknown, number?][]): PlacedEvent[] {
  return written.map(([seconds, value, run], index) => {
    const event: SessionEvent = typeof value === "string" ? { run: run ?? 2, at: moment(seconds), host: value } : { run: run ?? 2, at: moment(seconds), line: JSON.stringify(value) };
    return { place: index + 1, event };
  });
}

/** The seconds from the last sign of life to the moment read. */
const silence = (sign: WorkSign, seconds: number): number => (START + seconds * 1000 - Date.parse(sign.lastSignOfLife ?? "")) / 1000;

describe("the answer for each state of a run", () => {
  it("says starting before the command line has given any line, with the run's start as the last sign of life", () => {
    expect(workSignOf(running(), [])).toEqual({ doing: { kind: "starting" }, lastSignOfLife: moment(0) });
  });

  it("says starting after a hook's line and before the command line is ready", () => {
    expect(workSignOf(running(), events([1.8, hookLine]))).toEqual({ doing: { kind: "starting" }, lastSignOfLife: moment(1.8) });
  });

  it("says thinking once the command line is ready and nothing else is known", () => {
    expect(workSignOf(running(), events([1.8, hookLine], [2.3, ready]))).toEqual({ doing: { kind: "thinking" }, lastSignOfLife: moment(2.3) });
  });

  it("names the open step as the conversation does, and thinks again once its result came", () => {
    const opened = events([2.3, ready], [5, use("toolu_1", "Bash", { command: "ls -la" })]);
    expect(workSignOf(running(), opened).doing).toEqual({ kind: "step", tool: "Bash", what: "ls -la", open: 1 });
    expect(workSignOf(running(), events([2.3, ready], [5, use("toolu_1", "Bash", { command: "ls -la" })], [6, result("toolu_1")])).doing).toEqual({ kind: "thinking" });
  });

  it("counts the steps open and names the latest", () => {
    const opened = events([2.3, ready], [5, use("toolu_1", "Read", { file_path: "notes.md" })], [5.1, use("toolu_2", "Grep", { pattern: "total" })]);
    expect(workSignOf(running(), opened).doing).toEqual({ kind: "step", tool: "Grep", what: "total", open: 2 });
  });

  it("says trying again with the attempt and the status while the retry is the last line, and no longer once output follows", () => {
    expect(workSignOf(running(), events([2.3, ready], [10, retry(2, 529)])).doing).toEqual({ kind: "retrying", attempt: 2, most: 10, status: 529 });
    expect(workSignOf(running(), events([2.3, ready], [10, retry(2, 529)], [12, said("Here it is.")])).doing).toEqual({ kind: "thinking" });
  });

  it("says that the session waits for the person, since the step was held", () => {
    const step: HeldStep = { id: "toolu_1", tool: "Bash", input: { command: "rm notes.md" }, at: moment(5), run: 2 };
    const record = running({ state: "waiting-for-person", held: [step] });
    expect(workSignOf(record, events([2.3, ready], [5, use("toolu_1", "Bash", { command: "rm notes.md" })], [5, askedLine(step)]))).toEqual({ doing: { kind: "waiting-for-person", since: moment(5) }, lastSignOfLife: moment(5) });
  });

  it("gives the place in the line while the session waits its turn", () => {
    const record = updateSession(root, id, (present) => ({ ...present, state: "waiting-turn", place: 2 }));
    expect(record === undefined ? undefined : workSignOf(record, [])).toEqual({ doing: { kind: "waiting-turn", place: 2 } });
    const behind = updateSession(root, id, (present) => ({ ...present, state: "waiting-turn", place: undefined, behindName: true }));
    expect(behind === undefined ? undefined : workSignOf(behind, [])).toEqual({ doing: { kind: "waiting-turn", behindName: true } });
    expect(signWords({ kind: "waiting-turn", behindName: true })).toBe("Waits its turn: another session of its name is before it.");
  });

  it("says that no run is going once the run ended, however it ended", () => {
    for (const state of ["done", "interrupted"] as const) {
      const record = updateSession(root, id, ({ running: _running, ...present }) => ({ ...present, state, runs: 2 }));
      expect(record === undefined ? undefined : workSignOf(record, events([2.3, ready], [9, said("Done.")]))).toEqual({ doing: { kind: "none" } });
    }
  });
});

describe("the last sign of life", () => {
  it("is the last event of the going run of any kind, a line the conversation does not show and a sentence of the host among them", () => {
    expect(workSignOf(running(), events([2.3, ready], [20, thinkingTokens(12)])).lastSignOfLife).toBe(moment(20));
    expect(workSignOf(running(), events([2.3, ready], [30, "The run was not started: the limit was reached."])).lastSignOfLife).toBe(moment(30));
  });

  it("is not moved by events of earlier runs or by lines that cannot be read", () => {
    const placed = events([1, said("An earlier answer."), 1], [2.3, ready], [40, said("Later, in the earlier run."), 1]);
    placed.push({ place: 4, event: { run: 2, at: moment(50), line: "not a line of the command line" } });
    expect(workSignOf(running(), placed)).toEqual({ doing: { kind: "thinking" }, lastSignOfLife: moment(2.3) });
  });

  it("reads the files as they are and rewrites nothing", () => {
    running();
    appendEvent(root, id, { run: 2, at: moment(2.3), line: JSON.stringify(ready) });
    appendFileSync(join(sessionFolder(root, id), "events.jsonl"), "half a line\n");
    expect(readWorkSign(root, id)).toEqual({ doing: { kind: "thinking" }, lastSignOfLife: moment(2.3) });
    expect(readWorkSign(root, "0".repeat(32))).toBeUndefined();
  });
});

describe("the silence of 2026-12-16, in events of its shape made for the test", () => {
  // Ready at 2.3 s, nothing for 43 s, a retry with no status, 20 s, two thinking_tokens lines and the first output.
  const timeline: [number, unknown][] = [
    [1.8, hookLine],
    [2.3, ready],
    [46, retry(1)],
    [66.1, thinkingTokens(40)],
    [66.1, thinkingTokens(80)],
    [66.3, said("The port is 8080.")],
  ];
  const upTo = (seconds: number): PlacedEvent[] => events(...timeline.filter(([at]) => at <= seconds));

  it("gives at each set moment a sign with its state and a growing time since the last sign of life", () => {
    const readAt = (seconds: number): { doing: string; silence: number } => {
      const sign = workSignOf(running(), upTo(seconds));
      return { doing: sign.doing.kind, silence: Math.round(silence(sign, seconds) * 10) / 10 };
    };
    expect([0.5, 2, 5, 25, 45, 47, 60, 66.2, 70].map(readAt)).toEqual([
      { doing: "starting", silence: 0.5 },
      { doing: "starting", silence: 0.2 },
      { doing: "thinking", silence: 2.7 },
      { doing: "thinking", silence: 22.7 },
      { doing: "thinking", silence: 42.7 },
      { doing: "retrying", silence: 1 },
      { doing: "retrying", silence: 14 },
      { doing: "thinking", silence: 0.1 },
      { doing: "thinking", silence: 3.7 },
    ]);
  });

  it("names the failed call with its attempt and no status while it lasts", () => {
    expect(workSignOf(running(), upTo(50)).doing).toEqual({ kind: "retrying", attempt: 1, most: 10 });
  });
});

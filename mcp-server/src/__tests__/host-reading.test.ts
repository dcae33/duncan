import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answeredLine, askedLine, droppedLine } from "../host/approvals";
import type { StepAnswer } from "../host/asking";
import { readSessionItems, type ReadingItem, type StepItem } from "../host/reading";
import { appendEvent, appendSent, createSession, sessionFolder, type HeldStep } from "../host/sessions";

/** A session's events, written as the host writes them, read as a person reads them. */

let root: string;
let id: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "host-reading-"));
  id = createSession(root, { project: null, firstWords: "Look at the notes.", state: "running" }).id;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = "2026-12-15T10:00:00.000Z";
const line = (run: number, value: unknown): void => appendEvent(root, id, { run, at, line: JSON.stringify(value) });
const host = (run: number, sentence: string): void => appendEvent(root, id, { run, at, host: sentence });
const said = (text: string): unknown => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const use = (stepId: string, name: string, input: Record<string, unknown>): unknown => ({ type: "assistant", message: { content: [{ type: "tool_use", id: stepId, name, input }] } });
const result = (stepId: string, content: unknown, isError = false): unknown => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: stepId, content, is_error: isError }] } });
const ended = (cost: number): unknown => ({ type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: cost, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3 } });
const items = (after = 0): ReadingItem[] => readSessionItems(root, id, after)?.items ?? [];
const steps = (after = 0): StepItem[] => items(after).filter((item): item is StepItem => item.kind === "step");
const held = (stepId: string, tool: string, input: Record<string, unknown>, questions?: HeldStep["questions"]): HeldStep => ({ id: stepId, tool, input, at, run: 1, ...(questions === undefined ? {} : { questions }) });
const answer = (stepId: string, given: Partial<StepAnswer> & Pick<StepAnswer, "decision">): StepAnswer => ({ format: 1, id: stepId, at, ...given }) as StepAnswer;

describe("each kind of item", () => {
  it("gives the message sent, what the agent said, a step with its result, the host's sentence and the run's end, in order, each with its place", () => {
    appendSent(root, id, { run: 1, at, text: "Look at the notes." });
    line(1, { type: "system", subtype: "hook_started", hook_name: "SessionStart" });
    line(1, { type: "system", subtype: "hook_response", output: "memory" });
    line(1, { type: "system", subtype: "init", session_id: "c1" });
    line(1, said("I will read them."));
    line(1, use("toolu_1", "Read", { file_path: "notes.md" }));
    line(1, result("toolu_1", [{ type: "text", text: "# Notes" }]));
    host(1, "The run was stopped on the person's word.");
    line(1, ended(0.25));
    expect(items()).toEqual([
      { key: "sent-1-0", kind: "sent", place: 1, last: 1, run: 1, at, text: "Look at the notes." },
      { key: "said-4-0", kind: "said", place: 4, last: 4, run: 1, at, text: "I will read them." },
      { key: "step-toolu_1", kind: "step", place: 5, last: 6, run: 1, at, id: "toolu_1", tool: "Read", what: "notes.md", input: { file_path: "notes.md" }, result: { text: "# Notes", failed: false } },
      { key: "host-7", kind: "host", place: 7, last: 7, run: 1, at, text: "The run was stopped on the person's word." },
      { key: "end-8", kind: "end", place: 8, last: 8, run: 1, at, how: "success", failed: false, tokens: { input: 10, output: 5, cacheRead: 3, cacheCreation: 0 }, costUsd: 0.25 },
    ]);
  });

  it("tells the host's message from the person's, and reads a message kept before it was told as the person's", () => {
    appendSent(root, id, { run: 1, at, text: "The host's words.", by: "host" });
    appendSent(root, id, { run: 1, at, text: "The person's words." });
    appendSent(root, id, { run: 1, at, text: "Kept before it was told." });
    line(1, said("Going on."));
    const sent = items().filter((item) => item.kind === "sent");
    expect(sent).toMatchObject([{ text: "The host's words.", by: "host" }, { text: "The person's words." }, { text: "Kept before it was told." }]);
    expect(sent.map((item) => "by" in item)).toEqual([true, false, false]);
  });

  it("leaves out the hooks' events and the lines that only say the run started, so a run of those alone gives only its message", () => {
    appendSent(root, id, { run: 1, at, text: "Hello." });
    line(1, { type: "system", subtype: "hook_started" });
    line(1, { type: "system", subtype: "init" });
    expect(items().map((item) => item.kind)).toEqual(["sent"]);
  });

  it("names an image in a tool's answer and does not show it", () => {
    line(1, use("toolu_1", "Read", { file_path: "a.png" }));
    line(1, result("toolu_1", [{ type: "image", source: { data: "AAAA" } }]));
    expect(steps()[0].result).toEqual({ text: "(an image, not shown)", failed: false });
  });

  it("shows the words the session started with when no message was kept", () => {
    line(1, said("Hi."));
    expect(items()[0]).toMatchObject({ kind: "sent", text: "Look at the notes.", place: 1 });
  });
});

describe("a step", () => {
  it("is joined to its result across other events, and says when it failed", () => {
    line(1, use("toolu_1", "Bash", { command: "ls" }));
    line(1, use("toolu_2", "Bash", { command: "false" }));
    line(1, said("Waiting."));
    line(1, result("toolu_2", "exit 1", true));
    line(1, result("toolu_1", "a.md"));
    expect(steps().map((step) => [step.id, step.what, step.place, step.last, step.result])).toEqual([
      ["toolu_1", "ls", 1, 5, { text: "a.md", failed: false }],
      ["toolu_2", "false", 2, 4, { text: "exit 1", failed: true }],
    ]);
  });

  it("with no result yet is open", () => {
    line(1, use("toolu_1", "Bash", { command: "sleep 9" }));
    expect(steps()[0]).not.toHaveProperty("result");
  });

  it("held for the person says so, and how it was answered, from the host's own lines", () => {
    const step = held("toolu_1", "Bash", { command: "truncate -s 5 a.txt" });
    line(1, use("toolu_1", "Bash", step.input));
    host(1, askedLine(step));
    expect(steps()[0].asked).toEqual({});
    host(1, answeredLine(step, answer("toolu_1", { decision: "refuse", words: "Not this one." })));
    expect(steps()[0]).toMatchObject({ asked: { answer: "The person refused Bash: truncate -s 5 a.txt. Their words: Not this one." }, last: 3 });
    expect(items().map((item) => item.kind)).toEqual(["sent", "step"]);
  });

  it("allowed, and a question answered, and a step dropped with its run", () => {
    const allowed = held("toolu_1", "Bash", { command: "touch a" });
    const questions = [{ question: "Which format?", options: [{ label: "Summary" }] }];
    const question = held("toolu_2", "AskUserQuestion", { questions }, questions);
    const dropped = held("toolu_3", "Write", { file_path: "b.md", content: "x" });
    line(1, use("toolu_1", "Bash", allowed.input));
    host(1, askedLine(allowed));
    host(1, answeredLine(allowed, answer("toolu_1", { decision: "allow", input: allowed.input })));
    line(1, use("toolu_2", "AskUserQuestion", question.input));
    host(1, askedLine(question));
    host(1, answeredLine(question, answer("toolu_2", { decision: "answer", questions, answers: { "Which format?": "Summary" } })));
    line(1, use("toolu_3", "Write", dropped.input));
    host(1, askedLine(dropped));
    host(1, droppedLine(dropped));
    expect(steps().map((step) => step.asked?.answer)).toEqual([
      "The person allowed Bash: touch a.",
      'The person answered: "Which format?" with "Summary".',
      "The run ended before the person answered: the request to use Write: b.md was dropped.",
    ]);
    expect(items().filter((item) => item.kind === "host")).toEqual([]);
  });

  it("asked for by a request no step of the run made leaves the host's sentence as it is", () => {
    host(1, askedLine(held("toolu_9", "Bash", { command: "rm -rf x" })));
    expect(items()).toMatchObject([{ kind: "sent" }, { kind: "host", text: "The session waits for the person: it asks to use Bash: rm -rf x." }]);
  });
});

describe("runs", () => {
  it("two runs, each with its message before its first event and its end", () => {
    appendSent(root, id, { run: 1, at, text: "First." });
    line(1, said("One."));
    line(1, ended(0.1));
    appendSent(root, id, { run: 2, at, text: "Second." });
    line(2, said("Two."));
    line(2, ended(0.3));
    expect(items().map((item) => [item.kind, item.run, item.place, "text" in item ? item.text : "costUsd" in item ? item.costUsd : undefined])).toEqual([
      ["sent", 1, 1, "First."],
      ["said", 1, 1, "One."],
      ["end", 1, 2, 0.1],
      ["sent", 2, 3, "Second."],
      ["said", 2, 3, "Two."],
      ["end", 2, 4, 0.3],
    ]);
  });

  it("gives a message sent for a run that has written nothing yet only once the run writes", () => {
    appendSent(root, id, { run: 1, at, text: "First." });
    line(1, ended(0.1));
    appendSent(root, id, { run: 2, at, text: "Second." });
    expect(items().map((item) => item.kind)).toEqual(["sent", "end"]);
  });
});

describe("from a place on", () => {
  it("gives nothing before the place, and again whole a step whose result came after it", () => {
    line(1, use("toolu_1", "Bash", { command: "ls" }));
    line(1, said("Before."));
    line(1, said("After."));
    line(1, result("toolu_1", "a.md"));
    const reading = readSessionItems(root, id, 2);
    expect(reading?.last).toBe(4);
    expect(reading?.items.map((item) => item.key)).toEqual(["step-toolu_1", "said-3-0"]);
    expect(reading?.items[0]).toMatchObject({ place: 1, last: 4, result: { text: "a.md", failed: false } });
  });

  it("answers the place asked from when nothing came after it, and nothing for a session that is not there", () => {
    line(1, said("One."));
    expect(readSessionItems(root, id, 7)).toEqual({ items: [], last: 7 });
    expect(readSessionItems(root, "0".repeat(32))).toBeUndefined();
    expect(readSessionItems(root, "../x")).toBeUndefined();
  });
});

describe("a line that cannot be read", () => {
  it("keeps its place and is left out alone", () => {
    line(1, said("One."));
    appendFileSync(join(sessionFolder(root, id), "events.jsonl"), "{not json\n");
    line(1, said("Three."));
    expect(items().filter((item) => item.kind === "said").map((item) => [item.place, "text" in item ? item.text : ""])).toEqual([
      [1, "One."],
      [3, "Three."],
    ]);
  });
});

describe("a failed call that was tried again", () => {
  const retry = (attempt: number, status: number | null = null): unknown => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 600, error_status: status, error: "unknown" });
  const retries = (after = 0): ReadingItem[] => items(after).filter((item) => item.kind === "retry");
  const keysOf = (given: ReadingItem[]): [string, number][] => given.map((item) => [item.key, "attempts" in item ? item.attempts : 0]);

  it("gives one item for one retry, with no status when the line gave none", () => {
    line(1, { type: "system", subtype: "init", session_id: "c1" });
    line(1, retry(1));
    expect(retries()).toEqual([{ key: "retry-2", kind: "retry", place: 2, last: 2, run: 1, at, attempts: 1, most: 10 }]);
  });

  it("gives one item for three in a row, changed in place under the same key, so a page that drew the first is given it again", () => {
    line(1, retry(1));
    line(1, retry(2, 529));
    line(1, { type: "system", subtype: "hook_started" });
    line(1, retry(3, 529));
    expect(retries()).toEqual([{ key: "retry-1", kind: "retry", place: 1, last: 4, run: 1, at, attempts: 3, most: 10, status: 529 }]);
    expect(keysOf(retries(1))).toEqual([["retry-1", 3]]);
  });

  it("leaves the row as it stands when output follows, and a retry after the output makes a new one", () => {
    line(1, retry(1));
    line(1, said("Part of the answer."));
    line(1, retry(1, 529));
    expect(keysOf(retries())).toEqual([
      ["retry-1", 1],
      ["retry-3", 1],
    ]);
  });

  it("gives no item for any other line of the system", () => {
    line(1, { type: "system", subtype: "thinking_tokens", estimated_tokens: 40, estimated_tokens_delta: 40 });
    line(1, { type: "system", subtype: "status", status: "compacting" });
    expect(items().filter((item) => item.kind !== "sent")).toEqual([]);
  });
});

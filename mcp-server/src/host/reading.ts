import { tokensOf } from "../metrics/hosts/claude-transcripts.js";
import { QUESTION_TOOL } from "./asking.js";
import { eventsAfter, type PlacedEvent } from "./follow.js";
import { whatOf } from "./recovery.js";
import { readSent, readSession, type SentMessage, type SessionTokens } from "./sessions.js";

/**
 * A session's events as a person reads them, and nothing of a page: the messages sent, what the agent
 * said, each step joined to its result, the host's own sentences and the end of each run, in the order
 * they happened. Every item carries the place of the event it came from and the place of the last event
 * that changed it, so a page that has drawn up to a place asks for what came after and replaces an item
 * it has, such as a step that got its result, by its key.
 */

interface ItemBase {
  /** Stays the same when the item is given again changed. */
  key: string;
  /** The place of the event it came from. */
  place: number;
  /** The place of the last event that changed it. */
  last: number;
  run: number;
  at: string;
}

export interface StepResult {
  text: string;
  failed: boolean;
}

/** A step the person was asked about, and the host's sentence of how it was answered once it was. */
export interface StepAsked {
  answer?: string;
}

export type ReadingItem =
  | (ItemBase & { kind: "sent"; text: string; by?: "host" })
  | (ItemBase & { kind: "said"; text: string })
  | (ItemBase & { kind: "step"; id: string; tool: string; what: string; input: Record<string, unknown>; result?: StepResult; asked?: StepAsked })
  | (ItemBase & { kind: "host"; text: string })
  | (ItemBase & { kind: "retry"; attempts: number; most: number; status?: number | string })
  | (ItemBase & { kind: "end"; how: string; failed: boolean; tokens: SessionTokens; costUsd?: number });

export type StepItem = Extract<ReadingItem, { kind: "step" }>;
export type RetryItem = Extract<ReadingItem, { kind: "retry" }>;

export interface Reading {
  items: ReadingItem[];
  /** The place of the last event read, or the place asked from when nothing came after it. */
  last: number;
}

interface Block {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
  tool_use_id?: unknown;
  content?: unknown;
  is_error?: unknown;
}

/** A line of the command line's output, as far as the reading looks into it. */
export interface OutputLine {
  type?: unknown;
  isMeta?: unknown;
  isCompactSummary?: unknown;
  message?: { content?: unknown };
  subtype?: unknown;
  is_error?: unknown;
  usage?: unknown;
  total_cost_usd?: unknown;
  attempt?: unknown;
  max_retries?: unknown;
  error_status?: unknown;
}

/** The command line's line that says a call to the service failed and is tried again. */
const RETRY_SUBTYPE = "api_retry";

/** A retry line's figures, or undefined for any other line; the status only when the line gives one. */
export function retryOf(line: OutputLine | undefined): { attempt?: number; most: number; status?: number | string } | undefined {
  if (line?.type !== "system" || line.subtype !== RETRY_SUBTYPE) return undefined;
  const status = line.error_status;
  return {
    ...(typeof line.attempt === "number" ? { attempt: line.attempt } : {}),
    most: typeof line.max_retries === "number" ? line.max_retries : 0,
    ...(typeof status === "number" || (typeof status === "string" && status !== "") ? { status } : {}),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A tool's answer as text; what is not text is named, never shown. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block: Block) => (block.type === "text" && typeof block.text === "string" ? block.text : block.type === "image" ? "(an image, not shown)" : ""))
    .filter((text) => text !== "")
    .join("\n");
}

/** The words of a message the person sent, when the line is one: a transcript keeps them, the stream of a run does not. */
function sentText(line: OutputLine): string | undefined {
  if (line.isMeta === true || line.isCompactSummary === true) return undefined;
  const content = line.message?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || content.some((block: Block) => block.type === "tool_result")) return undefined;
  const text = content.map((block: Block) => (block.type === "text" && typeof block.text === "string" ? block.text : "")).join("\n");
  return text === "" ? undefined : text;
}

/** Whether a sentence of the host is the one it writes when this step is held for the person. */
function asksFor(step: StepItem, sentence: string): boolean {
  if (step.tool === QUESTION_TOOL) return sentence.startsWith("The session waits for the person to answer: ");
  return sentence === `The session waits for the person: it asks to use ${step.tool}: ${step.what}.`;
}

/** Whether a sentence of the host says how this held step was answered, or that it was dropped. */
function answers(step: StepItem, sentence: string): boolean {
  if (sentence === `The run ended before the person answered: the request to use ${step.tool}: ${step.what} was dropped.`) return true;
  if (step.tool === QUESTION_TOOL) return sentence.startsWith("The person answered: ") || sentence.startsWith("The person refused to answer.");
  return sentence.startsWith(`The person allowed ${step.tool}: ${step.what}.`) || sentence.startsWith(`The person refused ${step.tool}: ${step.what}.`);
}

/**
 * Every item of the events, with the messages sent each put before the first event of its run. A
 * message whose run has written nothing yet waits for that run's first event.
 */
export function readingOf(events: PlacedEvent[], sent: readonly SentMessage[] = [], after = 0): Reading {
  const items: ReadingItem[] = [];
  const steps = new Map<string, StepItem>();
  const runsSeen = new Set<number>();
  /** The row of retries output has not yet followed, which the next retry changes in place. */
  let retries: RetryItem | undefined;

  for (const { place, event } of events) {
    const base = { place, last: place, run: event.run, at: event.at };
    if (!runsSeen.has(event.run)) {
      runsSeen.add(event.run);
      sent.forEach((message, index) => {
        if (message.run === event.run) items.push({ ...base, key: `sent-${message.run}-${index}`, kind: "sent", at: message.at, text: message.text, ...(message.by === undefined ? {} : { by: message.by }) });
      });
    }
    if ("host" in event) {
      const ofRun = [...steps.values()].filter((step) => step.run === event.run);
      const asked = ofRun.filter((step) => step.asked === undefined && asksFor(step, event.host)).at(-1);
      const answered = asked === undefined ? ofRun.find((step) => step.asked !== undefined && step.asked.answer === undefined && answers(step, event.host)) : undefined;
      if (asked !== undefined) {
        asked.asked = {};
        asked.last = place;
      } else if (answered !== undefined) {
        answered.asked = { answer: event.host };
        answered.last = place;
      } else items.push({ ...base, key: `host-${place}`, kind: "host", text: event.host });
      continue;
    }

    let line: OutputLine;
    try {
      const parsed: unknown = JSON.parse(event.line);
      if (!isRecord(parsed)) continue;
      line = parsed as OutputLine;
    } catch {
      continue;
    }
    const content = Array.isArray(line.message?.content) ? (line.message.content as Block[]) : [];
    const retry = retryOf(line);
    if (retry !== undefined) {
      const attempts = retry.attempt ?? (retries?.run === event.run ? retries.attempts + 1 : 1);
      if (retries?.run === event.run) {
        retries.attempts = attempts;
        retries.most = retry.most;
        retries.last = place;
        if (retry.status !== undefined) retries.status = retry.status;
      } else {
        retries = { ...base, key: `retry-${place}`, kind: "retry", attempts, most: retry.most, ...(retry.status === undefined ? {} : { status: retry.status }) };
        items.push(retries);
      }
      continue;
    }
    if (line.type !== "system") retries = undefined;

    if (line.type === "assistant") {
      content.forEach((block, index) => {
        if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "") items.push({ ...base, key: `said-${place}-${index}`, kind: "said", text: block.text });
        if (block.type === "tool_use" && typeof block.id === "string" && !steps.has(block.id)) {
          const input = isRecord(block.input) ? block.input : {};
          const step: StepItem = { ...base, key: `step-${block.id}`, kind: "step", id: block.id, tool: typeof block.name === "string" ? block.name : "a tool", what: whatOf(input), input };
          steps.set(block.id, step);
          items.push(step);
        }
      });
    } else if (line.type === "user") {
      const text = sentText(line);
      if (text !== undefined) items.push({ ...base, key: `sent-${place}`, kind: "sent", text });
      for (const block of content) {
        const step = block.type === "tool_result" && typeof block.tool_use_id === "string" ? steps.get(block.tool_use_id) : undefined;
        if (step === undefined || step.result !== undefined) continue;
        step.result = { text: resultText(block.content), failed: block.is_error === true };
        step.last = place;
      }
    } else if (line.type === "result") {
      items.push({
        ...base,
        key: `end-${place}`,
        kind: "end",
        how: typeof line.subtype === "string" ? line.subtype : "ended",
        failed: line.is_error === true,
        tokens: tokensOf(line.usage),
        ...(typeof line.total_cost_usd === "number" ? { costUsd: line.total_cost_usd } : {}),
      });
    }
  }
  return { items: items.filter((item) => item.last > after), last: Math.max(after, events.at(-1)?.place ?? 0) };
}

/** A session of the host read from its files, from a place on; undefined when there is no such session. */
export function readSessionItems(rootDir: string, id: string, after = 0): Reading | undefined {
  const record = readSession(rootDir, id);
  if (record === undefined) return undefined;
  const sent = readSent(rootDir, id);
  // A session from before the messages were kept still shows the words it started with.
  const known = sent.length > 0 ? sent : [{ run: 1, at: record.startedAt, text: record.firstWords }];
  return readingOf(eventsAfter(rootDir, id, 0), known, after);
}

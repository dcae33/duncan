import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appendPlain } from "../utils/plain-write.js";

/**
 * One line of machine data for each refusal, question, saying, breach seen after a step and failure of
 * a rule: the rule, the kind of step, the time and the session. Never the text of the step, which may hold something private.
 * A record that cannot be written changes no decision.
 */

export const RULES_EVENTS_FILE = "assistant/rules/events.jsonl";

export const EVENT_KINDS = ["refused", "asked", "said", "broken", "cannot-judge", "failed"] as const;
export type RuleEventKind = (typeof EVENT_KINDS)[number];

export interface RuleEvent {
  at: string;
  kind: RuleEventKind;
  rule: string;
  place: string;
  /** The tool of the step (Bash, Read, Write, Edit, Agent), prompt for a saying at the person's prompt, message for what was written to the person, or commit for a message git itself had checked. */
  step: string;
  session: string | null;
  /** Set when the step was a subagent's. */
  agent?: string;
}

/** Append the events; true when they were written. */
export function recordEvents(rootDir: string, events: RuleEvent[]): boolean {
  if (events.length === 0) return true;
  const file = join(rootDir, RULES_EVENTS_FILE);
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendPlain(file, events.map((event) => `${JSON.stringify(event)}\n`).join(""));
    return true;
  } catch {
    return false;
  }
}

function isEvent(value: unknown): value is RuleEvent {
  const event = value as Partial<RuleEvent> | null;
  return (
    typeof event === "object" &&
    event !== null &&
    typeof event.at === "string" &&
    typeof event.rule === "string" &&
    typeof event.place === "string" &&
    typeof event.step === "string" &&
    EVENT_KINDS.includes(event.kind as RuleEventKind)
  );
}

/** The events recorded, with how many lines could not be read. */
export function readEvents(rootDir: string): { events: RuleEvent[]; broken: number } {
  let text: string;
  try {
    text = readFileSync(join(rootDir, RULES_EVENTS_FILE), "utf-8");
  } catch {
    return { events: [], broken: 0 };
  }
  const events: RuleEvent[] = [];
  let broken = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isEvent(parsed)) events.push(parsed);
      else broken++;
    } catch {
      broken++;
    }
  }
  return { events, broken };
}

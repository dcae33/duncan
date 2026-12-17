import { withoutHostBlocks, type PastAct, type PastWords } from "../metrics/hosts/claude-transcripts.js";
import { withoutBlocks } from "./patterns.js";
import { countForbidden, forbiddenShown, type Forbidden } from "./text-checks.js";

/**
 * A person's own words in the past weeks, and how often a sign stands in them: a sign a person uses is
 * no sign of a machine's text. What counts as their own is narrower than a prompt, and whatever cannot
 * be told to be theirs is left out. No word of a message is given back, only signs, days and counts.
 */

/** A message with the words in it that are its writer's own. */
export interface OwnMessage {
  act: PastWords;
  words: string;
}

/** The prompts the person typed, each without what the host marks as pasted or added, its fenced blocks, its quoted lines and the lines an agent wrote earlier in the session; those with nothing left are not given. */
export function personsMessages(acts: PastAct[]): OwnMessage[] {
  const agentLines = new Map<string, Set<string>>();
  const messages: OwnMessage[] = [];
  for (const act of acts) {
    if (act.kind === "step") continue;
    const written = agentLines.get(act.sessionId) ?? new Set<string>();
    agentLines.set(act.sessionId, written);
    if (act.kind === "message") {
      for (const line of act.text.split("\n")) if (line.trim() !== "") written.add(line.trim());
      continue;
    }
    if (act.isTyped !== true) continue;
    const words = withoutBlocks(withoutHostBlocks(act.text))
      .split("\n")
      .map((line) => (written.has(line.trim()) ? "" : line))
      .join("\n");
    if (words.trim() !== "") messages.push({ act, words });
  }
  return messages;
}

/** In how many messages a sign stands, on how many days and when last. */
export interface SignCount {
  shown: string;
  messages: number;
  days: number;
  last?: string;
}

/** The signs counted over messages, the most recent first, until the time is up; `read` is how many were. */
export function countSigns(signs: Forbidden[], messages: OwnMessage[], isTimeUp: () => boolean): { signs: SignCount[]; read: number } {
  const days = signs.map(() => [] as string[]);
  let read = 0;
  for (const { act, words } of [...messages].reverse()) {
    if (isTimeUp()) break;
    read++;
    for (const [index, sign] of signs.entries()) if (countForbidden(words, sign) > 0) days[index].push(act.ts.slice(0, 10));
  }
  return { signs: signs.map((sign, index) => ({ shown: forbiddenShown(sign), messages: days[index].length, days: new Set(days[index]).size, ...(days[index].length === 0 ? {} : { last: days[index][0] }) })), read };
}

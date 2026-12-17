import { readTurnMessages } from "../metrics/hosts/claude-transcripts.js";
import { recordEvents, type RuleEvent, type RuleEventKind } from "./events.js";
import { loadRules, type LoadedRule, type RulesPlaces } from "./load.js";
import { listenerOf } from "./moments.js";
import { readRulesSettings } from "./settings.js";
import { keepSlips, readSlips, type Slip } from "./slips.js";
import { slipsIn } from "./text-checks.js";
import { weakInMessage } from "./weak.js";

/**
 * The look at what the agent wrote to the person in the turn that just ended, against the rules that
 * name the conversation. A slip is recorded and noted for the agent's next message, and so are weak
 * signs that stand together, which are no breach and recorded once they are said; the turn is never
 * stopped and no message is written twice. A subagent's report goes to an agent and is not looked at.
 */

/** The step a slip is recorded under. */
const MESSAGE_STEP = "message";

/** The rules that hold for what is written to the person, those that are off left out. */
export function rulesOnConversation(rules: LoadedRule[], off: string[]): LoadedRule[] {
  return rules.filter((rule) => rule.level === "checked" && rule.check?.kind === "text" && rule.check.conversation === true && !off.includes(rule.name));
}

/** The messages of the turn that were not looked at yet; the host's own copy of the last one stands in for a record that cannot be read. */
async function messagesToJudge(input: Record<string, unknown>, upTo: string | undefined, at: string): Promise<{ ts: string; text: string }[]> {
  try {
    const messages = await readTurnMessages(String(input.transcript_path));
    return upTo === undefined ? messages : messages.filter(({ ts }) => Date.parse(ts) > Date.parse(upTo));
  } catch (error) {
    if (typeof input.last_assistant_message !== "string") throw error;
    return [{ ts: at, text: input.last_assistant_message }];
  }
}

/** The Stop hook's look; it prints nothing, whatever it finds. */
export async function runTurnLook(input: string, places: RulesPlaces, now = Date.now()): Promise<void> {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = JSON.parse(input) as Record<string, unknown> | null;
  } catch {
    return;
  }
  if (parsed === null || parsed.hook_event_name !== "Stop" || typeof parsed.agent_id === "string") return;
  const { rules } = loadRules(places);
  const onConversation = rulesOnConversation(rules, readRulesSettings(places.rootDir, rules.map((rule) => rule.name)).off);
  if (onConversation.length === 0) return;

  const session = typeof parsed.session_id === "string" ? parsed.session_id : null;
  const listener = listenerOf(session ?? "");
  const at = new Date(now).toISOString();
  const event = (rule: LoadedRule, kind: RuleEventKind): RuleEvent => ({ at, kind, rule: rule.name, place: rule.source.place, step: MESSAGE_STEP, session });
  try {
    const messages = await messagesToJudge(parsed, readSlips(places.rootDir, listener)?.upTo, at);
    const events: RuleEvent[] = [];
    const slips: Slip[] = [];
    for (const { text } of messages) {
      for (const rule of onConversation) {
        if (rule.check?.kind !== "text") continue;
        const slip = { rule: rule.name, place: rule.source.place, line: rule.rule, ...(rule.instead === undefined ? {} : { instead: rule.instead }) };
        const found = slipsIn(rule.check, text);
        if (found.length > 0) {
          events.push(event(rule, "broken"));
          slips.push({ ...slip, found });
        }
        const together = weakInMessage(rule.check, text);
        if (together.length > 0) slips.push({ ...slip, found: together, weak: true });
      }
    }
    recordEvents(places.rootDir, events);
    if (slips.length > 0) keepSlips(places.rootDir, listener, messages[messages.length - 1].ts, slips);
  } catch {
    recordEvents(places.rootDir, onConversation.map((rule) => event(rule, "failed")));
  }
}

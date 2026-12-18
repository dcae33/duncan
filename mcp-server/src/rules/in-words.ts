import { PATTERNS } from "./patterns.js";
import type { Check, Moment, Rule, RuleSources } from "./record.js";
import { forbiddenBy, type Forbidden, type TextValues } from "./text-checks.js";

/** How a rule holds, as a person reads it: its level in plain words, with its check or its moment said as a sentence. */

const listed = (values: readonly string[], joint = "or"): string => (values.length < 2 ? (values[0] ?? "") : `${values.slice(0, -1).join(", ")} ${joint} ${values[values.length - 1]}`);
const quoted = (values: readonly string[]): string => listed(values.map((value) => `"${value}"`));
const given = <Value>(values: readonly Value[] | undefined): values is readonly Value[] => values !== undefined && values.length > 0;

const signInWords = ({ text, kind }: Forbidden): string => (kind === "pattern" ? `the pattern ${text}` : `"${text}"`);
const signsInWords = (named: Parameters<typeof forbiddenBy>[0]): string => listed(forbiddenBy(named).map(signInWords));

/** What a check stops, as the thing a step does. */
export function checkInWords(check: Check): string {
  switch (check.kind) {
    case "command":
      return [
        `a run of ${check.program}${given(check.subcommands) ? ` ${listed(check.subcommands)}` : ""}`,
        ...(given(check.options) || given(check.arguments) ? [`with ${listed([...(check.options ?? []), ...(check.arguments ?? [])])}`] : []),
        ...(given(check.required) ? [`${given(check.options) || given(check.arguments) ? "or " : ""}without ${listed(check.required)}`] : []),
      ].join(" ");
    case "path":
      return `a step that writes, moves or removes ${listed(check.paths)}`;
    case "delete":
      return `a step that deletes ${listed([...(given(check.paths) ? [`something in ${listed(check.paths)}`] : []), ...(check.outside === true ? ["anything outside Duncan's root and the temporary folders"] : [])])}`;
    case "step-before":
      return `a run of ${check.program}${check.subcommand === undefined ? "" : ` ${check.subcommand}`} while no file ${check.needs} is there`;
    case "message":
      return `a commit whose message ${listed([
        ...(check["max-lines"] === undefined ? [] : [`has more than ${check["max-lines"]} ${check["max-lines"] === 1 ? "line" : "lines"}`]),
        ...(check["max-length"] === undefined ? [] : [`has a line of more than ${check["max-length"]} characters`]),
        ...(check["no-trailer"] === true ? ["ends with a trailer"] : []),
        ...(given(check.words) || given(check.patterns) ? [`holds ${signsInWords(check)}`] : []),
      ])}`;
    case "text":
      return `${textsInWords(check)} that adds ${signsInWords(check)}`;
    case "agent-order":
      return `an order to an agent that ${listed([...(given(check["must-hold"]) ? [`does not hold ${listed(check["must-hold"].map((phrase) => `"${phrase}"`), "and")}`] : []), ...(given(check.models) ? [`names a model other than ${listed(check.models)}`] : [])])}`;
  }
}

/** When a moment calls, as the end of a sentence. */
export function momentInWords(when: Moment): string {
  const moments = [
    ...(when.commands.length > 0 ? [`before a run of ${listed(when.commands)}`] : []),
    ...(when.commandPatterns.length > 0 ? ["before a command its trigger names"] : []),
    ...(when.reads.length > 0 ? [`when ${listed(when.reads)} is read`] : []),
    ...(when.changes.length > 0 ? [`when ${listed(when.changes)} is changed`] : []),
    ...(when.steps.length > 0 ? [`at the workflow's ${listed(when.steps)}`] : []),
    ...(when.prompts.length > 0 ? [`when a prompt holds ${quoted(when.prompts)}`] : []),
  ];
  const narrowed = [...(when.projects.length > 0 ? [`in the project ${listed(when.projects)}`] : []), ...(when.workspaces.length > 0 ? [`in the workspace ${listed(when.workspaces)}`] : [])];
  return `${listed(moments)}${narrowed.length === 0 ? "" : `, only ${narrowed.join(" and ")}`}`;
}

/** The texts a check reads. */
const textsInWords = (check: TextValues): string => listed([...(check.files === undefined ? [] : [`a text written to ${listed(check.files)}${given(check["except-files"]) ? ` (but not to ${listed(check["except-files"])})` : ""}`]), ...(check.conversation === true ? ["a message to you"] : [])]);

/** The weak signs with the number from which they count, and that they stop nothing. */
function weakInWords(check: TextValues, weak: NonNullable<TextValues["weak"]>): string {
  const signs = forbiddenBy(weak).map((sign) => `${signInWords(sign)}${weak.times?.[sign.text] === undefined ? "" : ` (from ${weak.times[sign.text]} times on)`}`);
  return `From ${weak.together} of these together in one section of ${textsInWords(check)}, the agent is shown them and asked to read it again, and nothing is stopped: ${listed(signs, "and")}.`;
}

function textInWords(check: TextValues, acts: string): string {
  const { files, conversation, weak } = check;
  const refused = forbiddenBy(check).length === 0 ? [] : [
    ...(files === undefined ? [] : [`${acts} ${checkInWords({ ...check, conversation: undefined })}.`]),
    ...(conversation === true ? [`A message to you that holds ${signsInWords(check)} is recorded, and the agent is reminded before its next one.`] : []),
  ];
  const sentences = [...refused, ...(weak === undefined ? [] : [weakInWords(check, weak)])].join(" ");
  return `${sentences.charAt(0).toLowerCase()}${sentences.slice(1)}`;
}

function holdsInWords(rule: Rule): string {
  if (rule.for === "main-session") return "Always present in a main session alone: it is given the rule at its start, and no subagent is given it.";
  if (rule.level === "always") return "Always present: every session is given it at its start.";
  if (rule.level === "moment") return `Said when it applies: ${momentInWords(rule.when as Moment)}.`;
  const check = rule.check as Check;
  const acts = `it ${rule.acts === "ask" ? "asks you about" : "refuses"}`;
  const patterns = check.kind === "text" ? [...(check.patterns ?? []), ...(check.weak?.patterns ?? [])] : check.kind === "message" ? (check.patterns ?? []) : [];
  return [`Checked by code: ${check.kind === "text" ? textInWords(check, acts) : `${acts} ${checkInWords(check)}.`}`, ...patterns.map((name) => `The pattern ${name}: ${PATTERNS[name].finds}`)].join("\n");
}

const PARTS: Record<keyof RuleSources, string> = { refused: "what is refused", weak: "the signs that count only together", judgement: "what is left to judgement" };

/** The level of a rule with its check or its moment, and a line for each source a part of it names. */
export function levelInWords(rule: Rule): string {
  const sources = (Object.keys(PARTS) as (keyof RuleSources)[]).flatMap((part) => (rule.sources?.[part] ?? []).map((source) => `Source of ${PARTS[part]}: ${source}`));
  return [holdsInWords(rule), ...sources].join("\n");
}

/** What a person reads of a rule, each with its heading; every field an agent acts on is there. */
export const ruleInWords = (rule: Rule): Map<string, string> =>
  new Map([
    ["The rule", rule.rule],
    ["How it holds", levelInWords(rule)],
    ...(rule.applies === undefined ? [] : ([["When it applies", rule.applies]] as [string, string][])),
    ...(rule.instead === undefined ? [] : ([["What the agent is told to do instead", rule.instead]] as [string, string][])),
    ...(rule.letsThrough.length === 0 ? [] : ([["What it lets through", rule.letsThrough.join("; ")]] as [string, string][])),
  ]);

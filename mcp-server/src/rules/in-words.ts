import type { Check, Moment, Rule } from "./record.js";
import { forbiddenBy } from "./text-checks.js";

/** How a rule holds, as a person reads it: its level in plain words, with its check or its moment said as a sentence. */

const listed = (values: readonly string[], joint = "or"): string => (values.length < 2 ? (values[0] ?? "") : `${values.slice(0, -1).join(", ")} ${joint} ${values[values.length - 1]}`);
const quoted = (values: readonly string[]): string => listed(values.map((value) => `"${value}"`));
const given = <Value>(values: readonly Value[] | undefined): values is readonly Value[] => values !== undefined && values.length > 0;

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
    case "step-before":
      return `a run of ${check.program}${check.subcommand === undefined ? "" : ` ${check.subcommand}`} while no file ${check.needs} is there`;
    case "message":
      return `a commit whose message ${listed([
        ...(check["max-lines"] === undefined ? [] : [`has more than ${check["max-lines"]} ${check["max-lines"] === 1 ? "line" : "lines"}`]),
        ...(check["max-length"] === undefined ? [] : [`has a line of more than ${check["max-length"]} characters`]),
        ...(check["no-trailer"] === true ? ["ends with a trailer"] : []),
        ...(given(check.words) ? [`holds ${quoted(check.words)}`] : []),
      ])}`;
    case "text":
      return `${listed([...(check.files === undefined ? [] : [`a text written to ${listed(check.files)}`]), ...(check.conversation === true ? ["a message to you"] : [])])} that adds ${quoted(forbiddenBy(check).map(({ text }) => text))}`;
    case "agent-order":
      return `an order to an agent that ${listed([...(given(check["must-hold"]) ? [`does not hold ${listed(check["must-hold"].map((phrase) => `"${phrase}"`), "and")}`] : []), ...(given(check.models) ? [`names a model other than ${listed(check.models)}`] : [])])}`;
  }
}

/** When a moment calls, as the end of a sentence. */
export function momentInWords(when: Moment): string {
  const moments = [
    ...(when.commands.length > 0 ? [`before a run of ${listed(when.commands)}`] : []),
    ...(when.reads.length > 0 ? [`when ${listed(when.reads)} is read`] : []),
    ...(when.changes.length > 0 ? [`when ${listed(when.changes)} is changed`] : []),
    ...(when.steps.length > 0 ? [`at the workflow's ${listed(when.steps)}`] : []),
    ...(when.prompts.length > 0 ? [`when a prompt holds ${quoted(when.prompts)}`] : []),
  ];
  const narrowed = [...(when.projects.length > 0 ? [`in the project ${listed(when.projects)}`] : []), ...(when.workspaces.length > 0 ? [`in the workspace ${listed(when.workspaces)}`] : [])];
  return `${listed(moments)}${narrowed.length === 0 ? "" : `, only ${narrowed.join(" and ")}`}`;
}

export function levelInWords(rule: Rule): string {
  if (rule.level === "always") return "Always present: every session is given it at its start.";
  if (rule.level === "moment") return `Said when it applies: ${momentInWords(rule.when as Moment)}.`;
  const check = rule.check as Check;
  const stops = (stopped: Check): string => `it ${rule.acts === "ask" ? "asks you about" : "refuses"} ${checkInWords(stopped)}`;
  if (check.kind !== "text" || check.conversation !== true) return `Checked by code: ${stops(check)}.`;
  const inFiles = check.files === undefined ? "" : `${stops({ ...check, conversation: undefined })}. `;
  return `Checked by code: ${inFiles}${inFiles === "" ? "a" : "A"} message to you that holds ${quoted(forbiddenBy(check).map(({ text }) => text))} is recorded, and the agent is reminded before its next one.`;
}

import { agentVariableOf } from "../utils/agent-session.js";
import { MEMORY_RULE, twoStepsFor } from "./memory-guard.js";
import { isOfMemory, openProposal, ProposalFault, wasAsked, type ProposalKind } from "./proposals.js";
import { readRulesSettings } from "./settings.js";

/** The owner turned the question for the memory off by the rule's own switch. */
const needsNoQuestion = (kind: ProposalKind, rootDir: string): boolean => isOfMemory(kind) && readRulesSettings(rootDir).off.includes(MEMORY_RULE);

/**
 * A keep in an agent's session needs the note the guard left when it put the question for that mark. A
 * line that saves and keeps in one go shows the guard no mark to ask about, so the look at the line
 * alone cannot hold it. A person's own terminal, and a host that sets no such variable, need no note.
 */
export function refuseUnasked(data: unknown, rootDir: string, environment: NodeJS.ProcessEnv = process.env): void {
  if (agentVariableOf(environment, []) === undefined) return;
  const { name, mark } = (data ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || typeof mark !== "string") return;
  const { content } = openProposal(rootDir, name, mark);
  if (needsNoQuestion(content.kind, rootDir)) return;
  if (wasAsked(rootDir, mark)) return;
  throw new ProposalFault(
    `The person was not asked about the proposal ${name}, so nothing was kept. Run ./duncan keep '<json>' as a line of its own, as the saving answered it, and the guard asks them. ` +
      "Where no question comes, the guard does not run in this session or could not write its note: ask the person to run the line in their own terminal.",
  );
}

/** A command that keeps from its whole input is the person's: the guard refuses it to an agent, and this holds a line the guard cannot read. */
export function refuseWholeInput(command: string, kind: ProposalKind, rootDir: string, environment: NodeJS.ProcessEnv = process.env): void {
  if (agentVariableOf(environment, []) === undefined || needsNoQuestion(kind, rootDir)) return;
  throw new ProposalFault(`${command} with its whole input is the person's own command, since nobody is asked about it, so nothing was changed. ${twoStepsFor(command)}`);
}

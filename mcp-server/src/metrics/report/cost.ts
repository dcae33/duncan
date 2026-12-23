import type { AgentEventTokens } from "../../utils/token-counts.js";
import type { AttributedEvent } from "../attribution.js";
import { type ReportRow, type SectionContext, type SectionDraft, tokensOf } from "./index.js";

/**
 * Cost, images and subagents: what work cost in the tokens the host reported, and two things that
 * multiply that cost without showing in a task list — images, and work handed to subagents.
 *
 * Every API message's tokens sit on exactly one event, so these sums count each message once. A
 * subagent's events carry the milestone and task it inherited from the session that spawned it, so
 * its cost lands where the work was meant to go.
 */

const UNATTRIBUTED = "(unattributed)";
const NO_MILESTONE = "(no milestone)";
const NO_TASK = "(no task open)";

const ZERO = (): AgentEventTokens => ({ input: 0, cacheRead: 0, cacheCreation: 0, output: 0 });

const inputOf = (tokens: AgentEventTokens | undefined): number =>
  tokens === undefined ? 0 : tokens.input + tokens.cacheRead + tokens.cacheCreation;

const share = (part: number, whole: number): number | null => (whole === 0 ? null : part / whole);

/** The phase of a task id: its number before the first dot, `P2.3` and `T2.3` alike being phase 2. */
export function phaseOf(task: string): string | undefined {
  return task.match(/^[A-Za-z]*(\d+)\./)?.[1];
}

interface Tally {
  key: string;
  project: string;
  milestone?: string;
  tokens: AgentEventTokens;
}

function addTo(tallies: Map<string, Tally>, tally: Omit<Tally, "tokens">, tokens: AgentEventTokens): void {
  const id = `${tally.project}\u0000${tally.milestone ?? ""}\u0000${tally.key}`;
  const existing = tallies.get(id) ?? { ...tally, tokens: ZERO() };
  for (const field of Object.keys(tokens) as (keyof AgentEventTokens)[]) existing.tokens[field] += tokens[field];
  tallies.set(id, existing);
}

function costRows(by: string, tallies: Map<string, Tally>, total: number): ReportRow[] {
  return [...tallies.values()]
    .map((tally) => {
      const sum = tally.tokens.input + tally.tokens.cacheRead + tally.tokens.cacheCreation + tally.tokens.output;
      return {
        by,
        project: tally.project,
        ...(tally.milestone === undefined ? {} : { milestone: tally.milestone }),
        key: tally.key,
        ...tally.tokens,
        total: sum,
        share: share(sum, total),
      };
    })
    .sort((a, b) => b.total - a.total);
}

/**
 * Measured tokens per project, milestone, task, phase, basis and workflow command, each with its
 * share of the filtered total. The basis rows say what each project's total rests on: a claim, a
 * handoff or inheritance, an event's own path, or a project kept from earlier in the session. Time
 * inside a milestone with no task open is its own row, so the task rows of a milestone sum to the
 * milestone; so do its phase rows. The workflow-command rows hold only the messages that issued a
 * workflow call, and do not sum to the total.
 */
export function costSection(context: SectionContext): SectionDraft {
  const byProject = new Map<string, Tally>();
  const byMilestone = new Map<string, Tally>();
  const byTask = new Map<string, Tally>();
  const byPhase = new Map<string, Tally>();
  const byBasis = new Map<string, Tally>();
  const byCommand = new Map<string, Tally>();
  const total = ZERO();

  for (const event of context.events) {
    if (event.tokens === undefined) continue;
    const { project = UNATTRIBUTED, milestone, task, basis } = event.attribution;
    for (const field of Object.keys(total) as (keyof AgentEventTokens)[]) total[field] += event.tokens[field];

    const inMilestone = milestone ?? NO_MILESTONE;
    const outsideTasks = milestone === undefined ? NO_MILESTONE : NO_TASK;
    addTo(byProject, { project, key: project }, event.tokens);
    addTo(byMilestone, { project, key: inMilestone }, event.tokens);
    addTo(byTask, { project, milestone: inMilestone, key: task ?? outsideTasks }, event.tokens);
    const phase = task === undefined ? outsideTasks : (phaseOf(task) ?? task);
    addTo(byPhase, { project, milestone: inMilestone, key: phase }, event.tokens);
    addTo(byBasis, { project, key: basis }, event.tokens);
    if (event.workflow !== undefined) {
      const commands = event.workflow.map((call) => call.command).join("+");
      addTo(byCommand, { project, key: commands }, event.tokens);
    }
  }

  const sum = total.input + total.cacheRead + total.cacheCreation + total.output;
  const unattributed = context.shares.tokens.unattributed;
  const windowTokens = context.window.reduce((all, event) => all + tokensOf(event), 0);
  const carriedTokens = context.window
    .filter((event) => event.attribution.basis === "kept" || event.attribution.basis === "opening")
    .reduce((all, event) => all + tokensOf(event), 0);
  const rows: ReportRow[] = [
    { by: "total", key: "filtered", ...total, total: sum, share: 1, windowUnattributedShare: unattributed },
    ...costRows("project", byProject, sum),
    ...costRows("milestone", byMilestone, sum),
    ...costRows("task", byTask, sum),
    ...costRows("phase", byPhase, sum),
    ...costRows("basis", byBasis, sum),
    ...costRows("command", byCommand, sum),
  ];
  return {
    rows,
    basis: "measured",
    notes: [
      `unattributed: ${(unattributed * 100).toFixed(1)}% of the window's tokens have no project`,
      `carried: ${((share(carriedTokens, windowTokens) ?? 0) * 100).toFixed(1)}% of the window's tokens rest on a kept or opening project, not a claim, handoff or path`,
      `"${NO_TASK}" is time inside a milestone between tasks; command rows hold only messages that made a workflow call`,
    ],
    groupBy: ["by"],
  };
}

/**
 * Images read, and their estimated tokens, per project and milestone, with the share of all input
 * tokens they were. The estimate is of each image entering context once; an image stays in context
 * and is re-read from cache on later turns, which the share does not count.
 */
export function imagesSection(context: SectionContext): SectionDraft {
  const groups = new Map<string, { project: string; milestone: string; images: number; imageTokens: number; input: number }>();
  const all = { images: 0, imageTokens: 0, input: 0 };
  for (const event of context.events) {
    const project = event.attribution.project ?? UNATTRIBUTED;
    const milestone = event.attribution.milestone ?? NO_MILESTONE;
    const key = `${project}\u0000${milestone}`;
    const group = groups.get(key) ?? { project, milestone, images: 0, imageTokens: 0, input: 0 };
    groups.set(key, group);
    const input = inputOf(event.tokens);
    group.input += input;
    all.input += input;
    if (event.images !== undefined) {
      group.images += event.images.count;
      group.imageTokens += event.images.estimatedTokens;
      all.images += event.images.count;
      all.imageTokens += event.images.estimatedTokens;
    }
  }
  const rows: ReportRow[] = [...groups.values()]
    .filter((group) => group.images > 0)
    .sort((a, b) => b.imageTokens - a.imageTokens)
    .map((group) => ({
      list: "milestones",
      project: group.project,
      milestone: group.milestone,
      images: group.images,
      imageTokens: group.imageTokens,
      inputShare: share(group.imageTokens, group.input),
    }));
  return {
    rows: [{ list: "total", images: all.images, imageTokens: all.imageTokens, inputShare: share(all.imageTokens, all.input) }, ...rows],
    basis: "estimated",
    notes: ["image tokens are estimated from dimensions where known; input is measured, and counts each image once"],
    groupBy: ["list"],
  };
}

/**
 * Tokens spent in subagent sessions per token spent in the sessions that spawned them, per milestone
 * and overall. Parent tokens are those of sessions that spawned at least one subagent in the window,
 * in the same milestone; sessions that spawned none do not dilute the figure.
 */
export function subagentsSection(context: SectionContext): SectionDraft {
  const parents = new Set<string>();
  for (const event of context.window) if (event.parentSessionId !== undefined) parents.add(event.parentSessionId);

  type Group = { project: string; milestone: string; subagents: Set<string>; subagentTokens: number; parentTokens: number };
  const groups = new Map<string, Group>();
  const all: Group = { project: "", milestone: "", subagents: new Set(), subagentTokens: 0, parentTokens: 0 };
  const add = (group: Group, event: AttributedEvent): void => {
    if (event.parentSessionId !== undefined) {
      group.subagents.add(event.sessionId);
      group.subagentTokens += tokensOf(event);
    } else if (parents.has(event.sessionId)) group.parentTokens += tokensOf(event);
  };
  for (const event of context.events) {
    const project = event.attribution.project ?? UNATTRIBUTED;
    const milestone = event.attribution.milestone ?? NO_MILESTONE;
    const key = `${project}\u0000${milestone}`;
    const group = groups.get(key) ?? { project, milestone, subagents: new Set(), subagentTokens: 0, parentTokens: 0 };
    groups.set(key, group);
    add(group, event);
    add(all, event);
  }

  const row = (group: Group): ReportRow => ({
    subagents: group.subagents.size,
    subagentTokens: group.subagentTokens,
    parentTokens: group.parentTokens,
    multiplier: share(group.subagentTokens, group.parentTokens),
  });
  const rows: ReportRow[] = [...groups.values()]
    .filter((group) => group.subagents.size > 0)
    .sort((a, b) => b.subagentTokens - a.subagentTokens)
    .map((group) => ({ list: "milestones", project: group.project, milestone: group.milestone, ...row(group) }));
  return {
    rows: [{ list: "total", ...row(all) }, ...rows],
    basis: "measured",
    notes: ["multiplier is subagent tokens per token of the sessions that spawned them; null where the parent spent none in that milestone"],
    groupBy: ["list"],
  };
}

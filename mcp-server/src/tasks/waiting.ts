import { join } from "node:path";
import type { DoneWhenEntry } from "../templates/plan.js";

/** What only the person can judge waits to the end of a plan: built, a plan's looks are shown in one round, and the person's yes to all makes it done. */

/** A part of done that only the person can judge: what to open, what to see there, and what it is for. */
export interface Look {
  outcome: string;
  open: string;
  see: string;
}

/** A plan whose proofs all passed and whose looks wait for the person, as the milestone's state keeps it. */
export interface Built {
  /** The moment it was built, which the person's yes names, so that a yes is to this build only. */
  at: string;
  looks: Look[];
  summaryNotes?: string;
  /** Who read the proofs against what done means, and did not build the plan, with what they found; kept for the close the yes makes. */
  reader?: { by: string; found: string };
  /** What the comparison of that reader's session with the plan's builders found when the reader was given; the later close repeats it. */
  readerComparison?: ReaderComparison;
  /** The day of the person's yes to every look. */
  settledOn?: string;
}

/** What the person says yes to: the looks of one build of one plan. */
export interface LooksInput {
  project: string;
  milestone: string;
  builtAt: string;
  looks: Look[];
}

export const looksOf = (doneWhen: readonly DoneWhenEntry[]): Look[] =>
  doneWhen.flatMap((entry) => (entry.look === undefined ? [] : [{ outcome: entry.outcome, open: entry.look.open, see: entry.look.see }]));

export const isWaiting = (built: Built | undefined): built is Built => built !== undefined && built.settledOn === undefined;

/** A change of a task takes the plan back from built, so that its looks are shown again only after that change's proof. */
export function takeBackBuild(state: { built?: Built }): void {
  if (isWaiting(state.built)) delete state.built;
}

/** Whether the state still holds the build the person was shown. */
export const isSameBuild = (built: Built | undefined, input: LooksInput): built is Built =>
  isWaiting(built) && built.at === input.builtAt && JSON.stringify(built.looks) === JSON.stringify(input.looks);

/** The round as the person reads it: each look with what to open and what to see there, and what a yes does. */
export function looksText({ project, milestone, builtAt, looks }: LooksInput): string {
  return [
    `Every proof of the plan ${milestone} of the project ${project} passed (built at ${builtAt}). These parts of done wait for your own eye:`,
    ...looks.flatMap((look, index) => [`${index + 1}. ${look.outcome}`, `   Open: ${look.open}`, `   See there: ${look.see}`]),
    "",
    "A yes says that each is as it should be, and makes the plan done today.",
    "Anything you want changed is a task of this plan: its proof runs, and the looks are shown to you again.",
  ].join("\n");
}

/** A plan whose looks wait for the person, as the start of a session, the console and a release name it. */
export interface WaitingPlan {
  project: string;
  milestone: string;
  builtAt: string;
  looks: Look[];
}

/** The plans whose looks wait for the person, of one project or of every project here; a state that cannot be read is passed over. */
export async function waitingPlans(project?: string): Promise<WaitingPlan[]> {
  const { readdir } = await import("node:fs/promises");
  const { currentInstance, projectPath, readYaml } = await import("../utils/files.js");
  const { listProjects } = await import("../workspaces/resolve.js");
  const projects = project === undefined ? [...new Set(listProjects(currentInstance()).map((ref) => ref.project))].sort() : [project];
  const found: WaitingPlan[] = [];
  for (const name of projects) {
    try {
      const folder = projectPath(name, "state", "milestones");
      for (const file of (await readdir(folder)).filter((entry) => entry.endsWith(".yaml")).sort()) {
        const state = await readYaml<{ milestone?: string; built?: Built }>(join(folder, file)).catch(() => undefined);
        if (isWaiting(state?.built)) found.push({ project: name, milestone: state?.milestone ?? file.slice(0, -5), builtAt: state.built.at, looks: state.built.looks });
      }
    } catch {
      continue;
    }
  }
  return found;
}

/** What the start of a session says of the waiting plans, one line each within a limit; those that do not fit are counted. */
export function waitingLines(plans: readonly WaitingPlan[], limit: number): string {
  if (plans.length === 0) return "";
  const head = "Plans built whose looks wait for the person: tell the person. complete on one shows its looks and the yes to give.";
  const lines = plans.map((plan) => `- ${plan.milestone} (project ${plan.project}): ${plan.looks.length} ${plan.looks.length === 1 ? "look" : "looks"}, built ${plan.builtAt.slice(0, 10)}`);
  const tail = (left: number): string => `- and ${left} more ${left === 1 ? "plan" : "plans"}: ./duncan looks '{}' lists them all.`;
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    const rest = index === lines.length - 1 ? "" : `\n${tail(lines.length - index - 1)}`;
    if ([head, ...kept, line].join("\n").length + rest.length > limit) break;
    kept.push(line);
  }
  return [head, ...kept, ...(kept.length < lines.length ? [tail(lines.length - kept.length)] : [])].join("\n");
}

/** What the close found when it compared the session that names the reader with the sessions that built the plan. */
export interface ReaderComparison {
  /** builder: that session claimed tasks of the plan; other: it claimed none; not-compared: with the reason. */
  finding: "builder" | "other" | "not-compared";
  sentence: string;
  /** builder and other: how many of the plan's tasks that session claimed, and of how many. */
  claimed?: number;
  tasks?: number;
  reason?: string;
}

export interface ReaderComparisonOptions {
  /** The host's transcript root; without it there is no record to compare with. */
  transcriptRoot?: string;
  project: string;
  milestone: string;
  /** How many tasks the plan has. */
  tasks: number;
  /** The day the plan was started, so the events read begin there; all events without it. */
  started?: string;
}

export const NO_RECORD = "there is no record of this host's sessions";

export const notCompared = (reason: string): ReaderComparison => ({
  finding: "not-compared",
  reason,
  sentence: `The reader was not compared with the builders: ${reason}.`,
});

import { bashQuote } from "../night/install.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import type { MigrationPlan } from "./plan.js";

/**
 * What only the operator can do after an applied run, as exact commands in order with the real
 * paths. Nothing here runs a command: it only builds the text.
 */

export interface SwitchStep {
  what: string;
  commands: string[];
}

export interface SwitchGuide {
  /** What to know before running the commands. */
  before: string[];
  steps: SwitchStep[];
}

/** The folder the old root is renamed to, beside it. */
export const keptName = (oldRoot: string): string => `${oldRoot}-before-migration`;

/** The files the migration added inside a workspace, as paths from that workspace: carried content and items moved into it. */
function addedIn(plan: MigrationPlan, workspacePath: string): string[] {
  const prefix = `${workspacePath}/`;
  const moved = plan.table.filter((item) => ["layer-home", "default-workspace", "placed"].includes(item.kind)).map((item) => item.to);
  return [...new Set([...moved, ...plan.writes.map((write) => write.to)])]
    .filter((path) => path.startsWith(prefix))
    .map((path) => path.slice(prefix.length))
    .sort();
}

export function switchGuide(plan: MigrationPlan): SwitchGuide {
  const { oldRoot, newRoot } = plan;
  const kept = keptName(oldRoot);
  const workspaces = plan.inventory.instance.workspaces.filter((workspace) => plan.trees.find((tree) => tree.path === workspace.path)?.staysWhereItIs === undefined);
  return {
    before: [
      "The new folder is a copy taken at one moment. Run the switch in the same sitting, with nothing written in the old folder in between: no agent session open on it, since a session writes its records there.",
      `If the old folder did change, the check (migrate-instance with check true) names the files, and the way forward is a new run into another empty folder, never an overwrite.`,
    ],
    steps: [
      {
        what: "Make the new folder a repository and commit it for the first time, if you want its history.",
        commands: [`git -C ${bashQuote(newRoot)} init`, `git -C ${bashQuote(newRoot)} add -A`, `git -C ${bashQuote(newRoot)} commit -m 'First commit of the install'`],
      },
      { what: "Rename the old folder, then give the new folder the old name.", commands: [`mv ${bashQuote(oldRoot)} ${bashQuote(kept)}`, `mv ${bashQuote(newRoot)} ${bashQuote(oldRoot)}`] },
      { what: "Create the scheduled task again from the output of night-shift-install, which now names the launcher.", commands: [`${bashQuote(`${oldRoot}/${LAUNCHER_FILE}`)} night-shift-install '{}'`] },
      ...workspaces.flatMap((workspace): SwitchStep[] => {
        const added = addedIn(plan, workspace.path);
        if (added.length === 0) return [];
        const repository = bashQuote(`${oldRoot}/${workspace.path}`);
        return [{ what: `Commit the files the migration added in the workspace ${workspace.name}.`, commands: [`git -C ${repository} add -- ${added.map(bashQuote).join(" ")}`, `git -C ${repository} commit -m 'Add what the migration carried into this workspace'`] }];
      }),
      { what: "To go back, rename the two folders again.", commands: [`mv ${bashQuote(oldRoot)} ${bashQuote(newRoot)}`, `mv ${bashQuote(kept)} ${bashQuote(oldRoot)}`] },
    ],
  };
}

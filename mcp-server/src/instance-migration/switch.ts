import { existsSync } from "node:fs";
import { join } from "node:path";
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

/** The folder the lived-at folder is renamed to, beside it. */
export const keptName = (livedAt: string): string => `${livedAt}-before-migration`;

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
  const { oldRoot, livedAt, keepName, newRoot } = plan;
  const kept = keptName(livedAt);
  // The folder the install has once the switch is done.
  const installRoot = keepName ? newRoot : livedAt;
  const workspaces = plan.inventory.instance.workspaces.filter((workspace) => plan.trees.find((tree) => tree.path === workspace.path)?.staysWhereItIs === undefined);
  return {
    before: [
      "The new folder is a copy taken at one moment. Run the switch in the same sitting, with nothing written in the old folder in between: no agent session open on it, since a session writes its records there.",
      `If the old folder did change, the check (migrate-instance with check true) names the files, and the way forward is a new run into another empty folder, never an overwrite.`,
      ...(oldRoot === livedAt ? [] : [`The source ${oldRoot} is a copy of the folder the instance lived in, ${livedAt}. No command of the switch renames or removes the copy: you may remove it yourself once the check has passed.`]),
    ],
    steps: [
      {
        what: "Make the new folder a repository and commit it for the first time, if you want its history.",
        commands: [`git -C ${bashQuote(newRoot)} init`, `git -C ${bashQuote(newRoot)} add -A`, `git -C ${bashQuote(newRoot)} commit -m 'First commit of the install'`],
      },
      ...(keepName ? [] : [{ what: "Rename the folder the instance lived in, then give the new folder its name.", commands: [`mv ${bashQuote(livedAt)} ${bashQuote(kept)}`, `mv ${bashQuote(newRoot)} ${bashQuote(livedAt)}`] }]),
      {
        what: `If a host registered the MCP server for the folder the instance lived in, ${livedAt}, remove that registration from inside that folder, then register the launcher of the install, ${installRoot}/${LAUNCHER_FILE}, as the command reference of the MCP server describes. Registering and removing change the host's own configuration, so you run them, not an agent session.`,
        commands: [],
      },
      { what: "Create the scheduled task again from the output of night-shift-install, which now names the launcher.", commands: [`${bashQuote(`${installRoot}/${LAUNCHER_FILE}`)} night-shift-install '{}'`] },
      ...workspaces.flatMap((workspace): SwitchStep[] => {
        const added = addedIn(plan, workspace.path);
        if (added.length === 0) return [];
        const repository = bashQuote(`${installRoot}/${workspace.path}`);
        const initLines = existsSync(join(oldRoot, workspace.path, ".git")) ? [] : [`git -C ${repository} init`];
        return [{ what: `Commit the files the migration added in the workspace ${workspace.name}.`, commands: [...initLines, `git -C ${repository} add -- ${added.map(bashQuote).join(" ")}`, `git -C ${repository} commit -m 'Add what the migration carried into this workspace'`] }];
      }),
      keepName
        ? { what: `To go back, stop using the new folder: nothing was renamed, so ${livedAt} is as it was.`, commands: [] }
        : { what: "To go back, rename the two folders again.", commands: [`mv ${bashQuote(livedAt)} ${bashQuote(newRoot)}`, `mv ${bashQuote(kept)} ${bashQuote(livedAt)}`] },
    ],
  };
}

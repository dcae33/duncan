import { relative, resolve, sep } from "node:path";
import { readRulesSettings } from "../rules/settings.js";
import { realOf } from "../secrets/install-folders.js";
import { boundaryOf } from "../workspaces/folders.js";
import { readingsOf } from "./names.js";
import type { LoadedInstance } from "../workspaces/instance.js";

/** Text of a workspace marked never-leaves goes only to a receiver the person allowed for that workspace. */

export const ALLOWANCE_ACTIONS = ["allow", "take-back"] as const;

export interface AllowanceChange {
  action: (typeof ALLOWANCE_ACTIONS)[number];
  workspace: string;
  receiver: string;
  /** The folders the setting of hand-over names for the receiver, as they are shown. */
  folders: string[];
}

export function allowanceText({ action, workspace, receiver, folders }: AllowanceChange): string {
  const where = folders.map((folder) => `in the folder ${folder}`).join(" and ");
  return action === "allow"
    ? `Allow that text of the workspace ${workspace}, which never leaves otherwise, may then be handed to ${receiver} ${where}, each time with your yes.`
    : `Take back that text of the workspace ${workspace} may be handed to ${receiver} ${where}.`;
}


/** The words of a source with a path written one way, whatever stands around it. */
const written = (source: string): string =>
  readingsOf(source).slice(-1)[0].text.replace(/["'`]/g, "").replace(/\\/g, "/").replace(/\/(\.?\/)+/g, "/").toLowerCase();

function namesFolder(source: string, folder: string): boolean {
  const escaped = folder.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}\\p{N}_-])${escaped}($|[^\\p{L}\\p{N}_-])`, "u").test(source);
}

/** The workspace of the project, and that of every piece whose source names a mounted workspace's folder. */
export function workspacesOfText(instance: LoadedInstance, projectWorkspace: string, sources: readonly string[]): string[] {
  const held = sources.flatMap((source) => {
    const path = realOf(resolve(instance.rootDir, source));
    const words = written(source);
    return instance.workspaces
      .filter((workspace) => {
        const folders = [relative(instance.rootDir, workspace.dir), workspace.dir, realOf(workspace.dir)].filter((folder) => folder !== "");
        return path.startsWith(`${realOf(workspace.dir)}${sep}`) || folders.some((folder) => namesFolder(words, folder));
      })
      .map((workspace) => workspace.name);
  });
  return [...new Set([projectWorkspace, ...held])];
}

/** A mark that cannot be read counts as never-leaves. */
export function neverLeavesAmong(instance: LoadedInstance, workspaces: readonly string[]): string[] {
  return workspaces.filter((name) => {
    const workspace = instance.workspaces.find((one) => one.name === name);
    return workspace === undefined || (boundaryOf(workspace.dir) ?? "never-leaves") === "never-leaves";
  });
}

/** The workspaces among them marked never-leaves, each of which has to allow this receiver in this folder; a mark that cannot be read counts as never-leaves. */
export function refuseUnallowed(instance: LoadedInstance, workspaces: readonly string[], receiver: string, folder: string): string[] {
  const marked = neverLeavesAmong(instance, workspaces);
  const { allowed = [] } = readRulesSettings(instance.rootDir);
  const missing = marked.find((name) => !allowed.some((entry) => entry.workspace === name && entry.receiver === receiver && resolve(entry.folder) === resolve(folder)));
  if (missing !== undefined) {
    const change = JSON.stringify({ kind: "hand-over-allowance", input: { action: "allow", workspace: missing, receiver } });
    throw new Error(
      `The workspace ${missing} is marked never-leaves, and ${receiver} is not allowed for it in the folder ${folder}. ` +
        `Only the person allows it: tell them why, save the change with ./duncan proposal-save '${change}' and run the keep command it answers, which asks for their yes.`,
    );
  }
  return marked;
}

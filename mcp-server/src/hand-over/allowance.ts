import { z } from "zod";
import type { KeepPlaces } from "../rules/keep.js";
import { changeAllowance } from "../rules/set.js";
import { issueLines } from "../utils/errors.js";
import { ALLOWANCE_ACTIONS, type AllowanceChange } from "./allowed.js";
import { readHandOverSetting } from "./settings.js";

/** The proposed change of who a workspace marked never-leaves may hand text to, and its keeping. */

const proposed = z.strictObject({ action: z.enum(ALLOWANCE_ACTIONS), workspace: z.string(), receiver: z.string() });

const foldersOf = (rootDir: string, receiver: string): string[] => {
  const { receivers, takesFrom } = readHandOverSetting(rootDir);
  return [...receivers, ...takesFrom].filter((entry) => entry.name === receiver).map((entry) => entry.folder);
};

/** The input with the folders the setting names, so that no agent says which folder is shown. */
export function proposedAllowance(data: unknown, places: KeepPlaces): AllowanceChange {
  const read = proposed.safeParse(data);
  if (!read.success) throw new Error(`A proposal of the kind hand-over-allowance takes action, workspace and receiver: ${issueLines(read.error).join("; ")}`);
  const { action, workspace, receiver } = read.data;
  if (!places.instance.workspaces.some((one) => one.name === workspace)) throw new Error(`No workspace is named ${workspace} (mounted: ${places.instance.workspaces.map((one) => one.name).join(", ")}).`);
  const folders = foldersOf(places.rootDir, receiver);
  if (folders.length === 0) throw new Error(`handOver in config.json names nobody ${receiver}, so there is no folder to allow.`);
  return { action, workspace, receiver, folders };
}

export function keepAllowance(change: AllowanceChange, places: KeepPlaces): { said: string; file: string } {
  if (change.action === "allow" && foldersOf(places.rootDir, change.receiver).join("\n") !== change.folders.join("\n")) {
    throw new Error(`Nothing was written: the folder of ${change.receiver} is not the one shown. Save the change again.`);
  }
  return changeAllowance(change, places.rootDir);
}

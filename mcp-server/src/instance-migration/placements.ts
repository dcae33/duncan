import { lstat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { normalizePath } from "../product/manifest.js";
import type { Destination } from "./destinations.js";
import type { Inventory, InventoryFile, TreeEntry } from "./inventory.js";

/**
 * The operator's placements: a path of the old root with a destination in the new install or the
 * word leave with a reason, and an own entry of the host settings left by its text. A placement
 * replaces the rule for that path, and a placement on a folder covers what is under it. Nothing here
 * writes.
 */

export class PlacementError extends Error {
  constructor(readonly reasons: string[]) {
    super(`Placements refused: ${reasons.join("; ")}`);
    this.name = "PlacementError";
  }
}

const placementSchema = z.union([
  z.strictObject({ path: z.string(), destination: z.string() }),
  z.strictObject({ path: z.string(), leave: z.string() }),
  z.strictObject({ settingsEntry: z.string(), leave: z.string() }),
]);

export const placementsSchema = z.array(placementSchema);

export interface AcceptedPlacement {
  path?: string;
  destination?: string;
  leave?: string;
  settingsEntry?: string;
  /** The destination lies in a workspace that may sync, so the report lists it. */
  intoMaySync?: true;
}

export interface LeftByPlacement {
  path: string;
  reason: string;
}

export interface PlacementResult {
  table: Destination[];
  accepted: AcceptedPlacement[];
  /** Paths the operator left behind, with the reason given. */
  left: LeftByPlacement[];
  /** Own entries of the host settings the operator left, by their text. */
  leftSettingsEntries: { entry: string; reason: string }[];
}

type Covered = { kind: "files"; files: InventoryFile[] } | { kind: "inside-tree"; tree: TreeEntry; isFolder: boolean };

const covers = (placed: string, path: string): boolean => path === placed || path.startsWith(`${placed}/`);
const PLACEABLE = new Set(["changed-engine", "instance", "unmatched"]);

async function coveredBy(inventory: Inventory, path: string): Promise<Covered | string> {
  const tree = inventory.trees.find((entry) => entry.kind !== "left" && covers(entry.path, path));
  if (tree !== undefined) {
    if (path !== tree.path && tree.staysWhereItIs !== undefined) return `${path} lies inside ${tree.path}, which stays where it is`;
    try {
      const stats = await lstat(join(inventory.oldRoot, path));
      return { kind: "inside-tree", tree, isFolder: stats.isDirectory() };
    } catch {
      return `${path} is not in the inventory`;
    }
  }
  const files = inventory.files.filter((file) => covers(path, file.path));
  if (files.length === 0) return `${path} is not in the inventory`;
  const wrong = files.find((file) => !PLACEABLE.has(file.class));
  if (wrong !== undefined) return `${wrong.path} is ${wrong.class === "carried" ? "carried" : wrong.class}, which follows its own rule and is not placed by hand`;
  return { kind: "files", files };
}

/** The destination as a path relative to the new folder, or the reason it is refused. */
function destinationOf(destination: string, newRoot: string, engineDir: string): { path: string } | { refusal: string } {
  const absolute = resolve(newRoot, destination);
  const inside = relative(newRoot, absolute);
  if (inside === "" || inside.startsWith("..")) return { refusal: `the destination ${destination} is outside the new folder` };
  if (absolute === engineDir || absolute.startsWith(engineDir + sep)) return { refusal: `the destination ${destination} is inside the engine folder, which is never written` };
  return { path: inside.split(sep).join("/") };
}

/** Apply the operator's placements to the rule table. Every refusal is named, and one refusal stops them all. */
export async function applyPlacements(inventory: Inventory, table: Destination[], input: unknown, newRoot: string, engineDir: string): Promise<PlacementResult> {
  const parsed = placementsSchema.safeParse(input ?? []);
  if (!parsed.success) throw new PlacementError(parsed.error.issues.map((issue) => `placements.${issue.path.join(".")}: ${issue.message}`));

  const refusals: string[] = [];
  const result: PlacementResult = { table: table.map((item) => ({ ...item })), accepted: [], left: [], leftSettingsEntries: [] };
  const seen = new Set<string>();
  const placed: string[] = [];

  for (const placement of parsed.data) {
    if ("settingsEntry" in placement) {
      if (placement.leave.trim() === "") refusals.push(`leaving the settings entry ${placement.settingsEntry} needs a reason`);
      else if (result.leftSettingsEntries.some((item) => item.entry === placement.settingsEntry)) refusals.push(`the settings entry ${placement.settingsEntry} has two placements`);
      else {
        result.leftSettingsEntries.push({ entry: placement.settingsEntry, reason: placement.leave });
        result.accepted.push({ settingsEntry: placement.settingsEntry, leave: placement.leave });
      }
      continue;
    }
    const path = normalizePath(placement.path).replace(/\/$/, "");
    if (path === "" || path.split("/").includes("..")) {
      refusals.push(`${placement.path} is not a path inside the old root`);
      continue;
    }
    if (seen.has(path)) {
      refusals.push(`${path} has two placements`);
      continue;
    }
    seen.add(path);
    if ("leave" in placement && placement.leave.trim() === "") {
      refusals.push(`leaving ${path} needs a reason`);
      continue;
    }
    if (placed.some((other) => covers(other, path) || covers(path, other))) {
      refusals.push(`${path} lies inside or around another placement, which is ambiguous`);
      continue;
    }
    const found = await coveredBy(inventory, path);
    if (typeof found === "string") {
      refusals.push(found);
      continue;
    }

    if ("leave" in placement) {
      placed.push(path);
      result.accepted.push({ path, leave: placement.leave });
      result.left.push({ path, reason: placement.leave });
      if (found.kind === "inside-tree") {
        const tree = result.table.find((item) => item.from === found.tree.path)!;
        tree.exclude = [...(tree.exclude ?? []), path];
      } else {
        result.table = result.table.filter((item) => !covers(path, item.from));
      }
      continue;
    }

    const target = destinationOf(placement.destination, newRoot, engineDir);
    if ("refusal" in target) {
      refusals.push(target.refusal);
      continue;
    }
    const sourceWorkspace = inventory.trees.find((tree) => tree.kind === "workspace" && covers(tree.path, path));
    const destinationWorkspace = inventory.instance.workspaces.find((workspace) => covers(workspace.path, target.path));
    if (sourceWorkspace?.boundary === "never-leaves" && destinationWorkspace?.boundary === "may-sync") {
      refusals.push(`${path} comes from the never-leaves workspace ${sourceWorkspace.workspace} and cannot go into the may-sync workspace ${destinationWorkspace.name}`);
      continue;
    }
    placed.push(path);
    result.accepted.push({ path, destination: target.path, ...(destinationWorkspace?.boundary === "may-sync" ? { intoMaySync: true as const } : {}) });
    if (found.kind === "inside-tree") {
      const tree = result.table.find((item) => item.from === found.tree.path)!;
      tree.exclude = [...(tree.exclude ?? []), path];
      result.table.push({ from: path, to: target.path, kind: "placed", ...(found.isFolder ? { tree: true as const } : {}) });
      continue;
    }
    result.table = result.table.filter((item) => !covers(path, item.from));
    for (const file of found.files) {
      result.table.push({ from: file.path, to: file.path === path ? target.path : `${target.path}/${file.path.slice(path.length + 1)}`, kind: "placed" });
    }
  }
  if (refusals.length > 0) throw new PlacementError(refusals);
  result.table.sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
  return result;
}

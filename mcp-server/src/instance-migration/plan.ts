import { existsSync, readFileSync } from "node:fs";
import { lstat, readFile, readlink } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import { ENGINE_FOLDER } from "../config-root.js";
import { readRecord } from "../release/record.js";
import { installIgnoreText } from "../workspaces/install-init.js";
import { INSTANCE_FILE } from "../workspaces/instance.js";
import { carryConventions, carrySettings, type ConventionsCarry, type SettingsCarry } from "./carry.js";
import { destinationTable, homeRules, type Destination } from "./destinations.js";
import { OLD_IGNORE_FILE, carryHostSettings, carryStandingJobs, flagSettingsEntries, ownIgnoreLines, readIfPresent, type FlaggedEntry, type HostSettingsCarry, type StandingJobsCarry } from "./host-files.js";
import { InventoryError, STANDING_JOBS_FILE, hashFile, listTree, takeInventory, type ChangedEngine, type Inventory, type InventoryFile, type TreeEntry } from "./inventory.js";
import { findStalePaths, livedRootOf, movedPaths, type StalePaths } from "./stale-paths.js";
import { scanWorktrees, type WorktreeScan } from "./worktrees.js";
import { applyPlacements, type AcceptedPlacement, type LeftByPlacement, PlacementError } from "./placements.js";

/**
 * The plan of a migration: for every file of the old root what happens to it and where, what is
 * written new, what is left behind and why, the changed engine files, the placements and the
 * conflicts. Reading the plan writes nothing in either folder and never runs git.
 */

export class MigrationRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationRefusal";
  }
}

/** The apply keeps this file in the new folder while its run is unfinished. */
export const RECEIPT_FILE = "migration-receipt.yaml";

export interface Receipt {
  status: "unfinished" | "finished";
  from: string;
}

export function readReceipt(newRoot: string): Receipt | undefined {
  try {
    const parsed = parseYaml(readFileSync(join(newRoot, RECEIPT_FILE), "utf-8")) as Partial<Receipt> | null;
    return parsed?.status === "unfinished" || parsed?.status === "finished" ? { status: parsed.status, from: String(parsed.from) } : undefined;
  } catch {
    return undefined;
  }
}

export type Answer = "engine" | "changed-engine" | "left-by-release-rule" | "generated" | "copy" | "carried" | "placed" | "left";

export interface PlannedFile {
  path: string;
  answer: Answer;
  to?: string;
  reason?: string;
}

export interface Conflict {
  path: string;
  reason: string;
}

export interface PlannedWrite {
  to: string;
  text: string;
  /** Files of the old root whose content this holds. */
  from: string[];
}

export interface MigrationPlan {
  /** The folder the command reads: the old root, or a staging copy of it. */
  oldRoot: string;
  /** Where the instance lived and what its files name; the source unless the run says otherwise. */
  livedAt: string;
  /** The new folder keeps its own name at the switch instead of taking the lived-at folder's. */
  keepName: boolean;
  newRoot: string;
  engineDir: string;
  version: string;
  files: PlannedFile[];
  /** The trees copied whole, with where they go. */
  trees: (TreeEntry & { to?: string; exclude?: string[] })[];
  /** Content written new: the carried files. The install's own files are laid down by the apply and are not listed. */
  writes: PlannedWrite[];
  table: Destination[];
  changedEngine: ChangedEngine;
  placements: AcceptedPlacement[];
  left: LeftByPlacement[];
  carried: { conventions: ConventionsCarry; settings: SettingsCarry; hostSettings: Omit<HostSettingsCarry, "generated" | "localText">; standingJobs: Omit<StandingJobsCarry, "text"> };
  conflicts: Conflict[];
  /** The lines of the old root's ignore file that the install's ignore file does not hold. */
  ignoreLines: string[];
  /** Own settings entries carried unchanged that name a path the plan moves, or the lived-at root with keepName. */
  settingsEntriesFlagged: FlaggedEntry[];
  /** Mentions of paths that no longer resolve, found in files that are copied unchanged. */
  stale: StalePaths;
  /** The git worktrees under codebases, with the pointer files they hold. */
  worktrees: WorktreeScan;
  /** A previous run of this command stopped halfway in the new folder. */
  resumes: boolean;
  inventory: Inventory;
}

export interface PlanInput {
  oldRoot: string;
  engineDir: string;
  placements?: unknown;
  /** An absolute path; the source when absent. */
  livedAt?: string;
  keepName?: boolean;
  /** The home folder the stale scan reads a path with a tilde against; the environment's when absent. */
  homeFolder?: string;
  /** The new folder is already an install, as when the migration is checked: no refusal for its instance file and no conflict scan. */
  installed?: true;
}

const inside = (parent: string, child: string): boolean => child === parent || child.startsWith(parent + sep);

/** The new folder of an engine folder that sits in engine/{version}/, with the checks every run makes. */
export function checkFolders(oldRoot: string, engineDir: string, installed = false, livedAt = oldRoot): { newRoot: string; version: string } {
  const record = readRecord(engineDir);
  if (record === null) throw new MigrationRefusal(`The engine folder ${engineDir} has no release record: unpack a release archive into it first.`);
  if (basename(dirname(engineDir)) !== ENGINE_FOLDER || basename(engineDir) !== record.version) {
    throw new MigrationRefusal(`This command sits in ${engineDir}, not in ${ENGINE_FOLDER}/${record.version}/ of the new folder.`);
  }
  const newRoot = dirname(dirname(engineDir));
  if (inside(oldRoot, newRoot)) throw new MigrationRefusal(`The new folder ${newRoot} lies inside the old root ${oldRoot}.`);
  if (inside(newRoot, oldRoot)) throw new MigrationRefusal(`The old root ${oldRoot} lies inside the new folder ${newRoot}.`);
  if (inside(livedAt, newRoot)) throw new MigrationRefusal(`The new folder ${newRoot} lies inside the folder the instance lived at, ${livedAt}.`);
  if (inside(newRoot, livedAt)) throw new MigrationRefusal(`The folder the instance lived at, ${livedAt}, lies inside the new folder ${newRoot}.`);
  if (!installed && existsSync(join(newRoot, INSTANCE_FILE))) {
    const receipt = readReceipt(newRoot);
    if (receipt?.status !== "unfinished" || receipt.from !== oldRoot) {
      throw new MigrationRefusal(`The new folder ${newRoot} already holds an ${INSTANCE_FILE}${receipt === undefined ? "" : ` and the receipt of a run that ${receipt.status === "finished" ? "finished" : `was taken from ${receipt.from}`}`}, so it is not migrated into.`);
    }
  }
  return { newRoot, version: record.version };
}

async function differs(path: string, source: { hash?: string; link?: string; text?: string }): Promise<boolean> {
  let stats;
  try {
    stats = await lstat(path);
  } catch {
    return false;
  }
  if (source.link !== undefined) return !stats.isSymbolicLink() || (await readlink(path)) !== source.link;
  if (stats.isSymbolicLink() || stats.isDirectory()) return true;
  if (source.text !== undefined) return (await readFile(path, "utf-8")) !== source.text;
  return (await hashFile(path)) !== source.hash;
}

async function copyConflicts(plan: Pick<MigrationPlan, "oldRoot" | "newRoot">, item: Destination, exclude: string[]): Promise<Conflict[]> {
  const target = join(plan.newRoot, item.to);
  if (!(await lstat(target).then(() => true, () => false))) return [];
  const source = join(plan.oldRoot, item.from);
  const asConflict = (path: string): Conflict => ({ path, reason: "a file of the new folder differs from what the plan would write there" });
  const stats = await lstat(source);
  if (stats.isDirectory()) {
    const found: Conflict[] = [];
    for (const file of await listTree(source, (path) => exclude.some((skipped) => skipped === `${item.from}/${path}` || `${item.from}/${path}`.startsWith(`${skipped}/`)))) {
      const sourcePath = join(source, file.path);
      const own = await lstat(sourcePath);
      const same = !(await differs(join(target, file.path), own.isSymbolicLink() ? { link: await readlink(sourcePath) } : { hash: await hashFile(sourcePath) }));
      if (!same) found.push(asConflict(join(item.to, file.path).split(sep).join("/")));
    }
    return found;
  }
  const whole = stats.isSymbolicLink() ? { link: await readlink(source) } : { hash: await hashFile(source) };
  return (await differs(target, whole)) ? [asConflict(item.to)] : [];
}

function answerFor(file: InventoryFile, table: Destination[], left: LeftByPlacement[]): PlannedFile {
  const placedAway = left.find((item) => file.path === item.path || file.path.startsWith(`${item.path}/`));
  if (placedAway !== undefined) return { path: file.path, answer: "left", reason: placedAway.reason };
  const entry = table.find((item) => item.from === file.path);
  if (entry?.kind === "carried") return { path: file.path, answer: "carried", to: entry.to, ...(file.reason === undefined ? {} : { reason: file.reason }) };
  if (entry?.kind === "placed") return { path: file.path, answer: "placed", to: entry.to };
  if (entry !== undefined) return { path: file.path, answer: "copy", to: entry.to };
  return { path: file.path, answer: file.class as Answer, ...(file.reason === undefined ? {} : { reason: file.reason }) };
}

/** Put the whole migration together. Nothing is written. */
export async function planMigration(input: PlanInput): Promise<MigrationPlan> {
  const oldRoot = resolve(input.oldRoot);
  const engineDir = resolve(input.engineDir);
  const livedAt = input.livedAt === undefined ? oldRoot : resolve(input.livedAt);
  const { newRoot, version } = checkFolders(oldRoot, engineDir, input.installed === true, livedAt);
  const inventory = await takeInventory(oldRoot, engineDir);
  let placed;
  try {
    placed = await applyPlacements(inventory, destinationTable(inventory, newRoot, engineDir), input.placements, newRoot, engineDir);
  } catch (error) {
    if (error instanceof PlacementError) throw new MigrationRefusal(error.message);
    throw error;
  }

  const unsettled = inventory.files.filter((file) => file.class === "unmatched" && !placed.accepted.some((placement) => placement.path !== undefined && (file.path === placement.path || file.path.startsWith(`${placement.path}/`)))).map((file) => file.path);
  if (unsettled.length > 0) {
    throw new InventoryError(`${unsettled.length} files of ${oldRoot} match no rule (for example ${unsettled.slice(0, 5).join(", ")}), so nothing is planned. A placement settles each: give the file, or a folder above it, a destination in the new folder or leave with a reason.`, unsettled.sort());
  }

  const rules = homeRules(inventory.instance, newRoot, engineDir);
  const conventions = await carryConventions(oldRoot, rules.conventionsFile);
  const settings = await carrySettings(oldRoot, engineDir);
  const host = await carryHostSettings(oldRoot, newRoot, engineDir, placed.leftSettingsEntries);
  const standingText = existsSync(join(oldRoot, STANDING_JOBS_FILE)) ? carryStandingJobs(readFileSync(join(oldRoot, STANDING_JOBS_FILE), "utf-8")) : undefined;

  const writes: PlannedWrite[] = [];
  const conflicts: Conflict[] = [
    ...conventions.conflicts.map((heading) => ({ path: conventions.path, reason: `a section "${heading}" with other text is already there` })),
    ...host.conflicts.map((entry) => ({ path: ".claude/settings.local.json", reason: `the local settings hold another value for ${entry}` })),
  ];
  const carriedFrom = (kind: string): string[] => inventory.files.filter((file) => file.carried === kind).map((file) => file.path);
  if (conventions.text !== undefined) writes.push({ to: conventions.path, text: conventions.text, from: carriedFrom("conventions") });
  if (settings.text !== undefined) writes.push({ to: settings.path, text: settings.text, from: carriedFrom("settings") });
  if (host.localText !== undefined) writes.push({ to: ".claude/settings.local.json", text: host.localText, from: [...carriedFrom("host-settings"), ...carriedFrom("local-settings")] });
  if (standingText !== undefined) writes.push({ to: STANDING_JOBS_FILE, text: standingText.text, from: [STANDING_JOBS_FILE] });

  // A tree copy leaves out the files whose carried content is written instead, and a workspace's compiled caches.
  const table = placed.table
    .filter((item) => item.kind !== "carried" || writes.some((write) => write.to === item.to))
    .map((item) => {
      const carriedInside = item.tree === true ? writes.filter((write) => write.to.startsWith(`${item.to}/`)).map((write) => write.to) : [];
      const caches = inventory.trees.find((tree) => tree.path === item.from)?.compiledCache ?? [];
      return carriedInside.length + caches.length === 0 ? item : { ...item, exclude: [...(item.exclude ?? []), ...carriedInside, ...caches] };
    });

  for (const write of input.installed === true ? [] : writes) {
    if (await differs(join(newRoot, write.to), { text: write.text })) conflicts.push({ path: write.to, reason: "a file of the new folder differs from what the plan would write there" });
  }
  for (const item of input.installed === true ? [] : table.filter((entry) => entry.kind !== "carried")) {
    conflicts.push(...(await copyConflicts({ oldRoot, newRoot }, item, item.exclude ?? [])));
  }
  const targets = new Map<string, string>();
  for (const item of table.filter((entry) => entry.kind !== "carried" && entry.tree !== true)) {
    const earlier = targets.get(item.to);
    if (earlier !== undefined) conflicts.push({ path: item.to, reason: `both ${earlier} and ${item.from} would be written there` });
    targets.set(item.to, item.from);
  }

  const treeDestination = new Map(table.filter((item) => item.tree === true).map((item) => [item.from, item]));
  const trees = inventory.trees.map((tree) => ({ ...tree, ...(treeDestination.has(tree.path) ? { to: treeDestination.get(tree.path)!.to, exclude: treeDestination.get(tree.path)!.exclude } : {}) }));
  const files = inventory.files.map((file) => answerFor(file, table, placed.left));
  const lived = livedRootOf({ livedAt, keepName: input.keepName === true, newRoot, homeFolder: input.homeFolder });
  return {
    oldRoot,
    livedAt,
    keepName: input.keepName === true,
    newRoot,
    engineDir,
    version,
    files,
    trees,
    writes,
    table,
    changedEngine: inventory.changedEngine,
    placements: placed.accepted,
    left: placed.left,
    carried: {
      conventions,
      settings,
      hostSettings: { kept: host.kept, carried: host.carried, left: host.left, conflicts: host.conflicts },
      standingJobs: { rewritten: standingText?.rewritten ?? [], leftOut: standingText?.leftOut ?? [] },
    },
    conflicts,
    ignoreLines: ownIgnoreLines(await readIfPresent(join(oldRoot, OLD_IGNORE_FILE)), await installIgnoreText(engineDir)),
    settingsEntriesFlagged: flagSettingsEntries(host.kept, movedPaths({ table, files, version }), oldRoot, lived),
    stale: await findStalePaths({ oldRoot, livedAt, keepName: input.keepName === true, newRoot, table, files, trees, version, released: new Set(readRecord(engineDir)!.files.map((entry) => entry.path)), homeFolder: input.homeFolder }),
    worktrees: await scanWorktrees(oldRoot, livedAt, input.keepName === true),
    resumes: readReceipt(newRoot)?.status === "unfinished",
    inventory,
  };
}

const countBy = <Item>(items: Item[], key: (item: Item) => string): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1;
  return counts;
};

/** The plan in short form: counts and the things a person must read. The full plan is the report file. */
export function summarizePlan(plan: MigrationPlan): Record<string, unknown> {
  return {
    from: plan.oldRoot,
    livedAt: plan.livedAt,
    into: plan.newRoot,
    keepName: plan.keepName,
    engine: `${ENGINE_FOLDER}/${plan.version}`,
    resumes: plan.resumes,
    files: countBy(plan.files, (file) => file.answer),
    trees: plan.trees.map((tree) => ({ path: tree.path, kind: tree.kind, files: tree.fileCount, bytes: tree.bytes, ...(tree.staysWhereItIs === undefined ? {} : { staysWhereItIs: tree.staysWhereItIs }), ...(tree.compiledCacheFiles === undefined ? {} : { compiledCacheLeftOut: tree.compiledCacheFiles }), ...(tree.reason === undefined ? {} : { reason: tree.reason }) })),
    written: plan.writes.map((write) => write.to),
    changedEngineFolders: plan.changedEngine.folders,
    placements: plan.placements,
    // The files left by the release's rule are counted above and listed in the report file; naming hundreds here hides the rest.
    left: plan.files.filter((file) => file.answer === "left").map((file) => ({ path: file.path, reason: file.reason })),
    stale: { scanned: plan.stale.scanned, files: plan.stale.files.length, mentions: plan.stale.files.reduce((sum, file) => sum + file.mentions.length, 0), records: plan.stale.records, notListed: plan.stale.notListed },
    worktrees: {
      count: plan.worktrees.worktrees.length,
      pointerFiles: plan.worktrees.pointerFiles,
      namedRoots: plan.worktrees.namedRoots,
      namingNeither: plan.worktrees.namingNeither,
      rewritten: plan.worktrees.rewritten,
      sentence: plan.worktrees.sentence,
    },
    standingJobsLeftOut: plan.carried.standingJobs.leftOut,
    settingsEntriesLeft: plan.carried.hostSettings.left,
    ignoreLines: plan.ignoreLines,
    settingsEntriesFlagged: plan.settingsEntriesFlagged,
    conflicts: plan.conflicts,
  };
}

/** The full plan for the report file: everything but the raw inventory, which the files and trees already hold. */
export function fullReport(plan: MigrationPlan): Record<string, unknown> {
  const { inventory: _inventory, ...rest } = plan;
  return { summary: summarizePlan(plan), ...rest };
}

export function assertReportOutside(oldRoot: string, report: string): string {
  const path = resolve(report);
  if (inside(resolve(oldRoot), path)) throw new MigrationRefusal(`The report file ${path} lies inside the old root, which is never written.`);
  return path;
}

/** One sentence when the report lies where the first commit of the new folder takes it; nothing otherwise. */
export function reportNote(newRoot: string, report: string): string | undefined {
  const path = resolve(report);
  if (!inside(newRoot, path) || inside(join(newRoot, ".ai", "scratch"), path)) return undefined;
  return `The report file ${path} lies inside the new folder and outside its .ai/scratch folder, so the first commit of the new folder would take it: write it under .ai/scratch inside the new folder, or in a place outside the new folder.`;
}

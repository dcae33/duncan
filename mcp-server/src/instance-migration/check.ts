import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseDocument } from "yaml";
import { sectionNames, splitSections } from "../product/export.js";
import { loadManifest } from "../product/manifest.js";
import { CONVENTIONS_FILE } from "../self-improving/paths.js";
import { entriesOf } from "../self-improving/host-settings.js";
import { applyMigration, type ApplyOptions, type ApplyResult } from "./apply.js";
import { COMPILED_CACHE_REASON, LOCAL_SETTINGS_FILE, STANDING_JOBS_FILE, hashFile, listTree } from "./inventory.js";
import { planMigration, type MigrationPlan, type PlanInput } from "./plan.js";
import { pointerRewrites } from "./worktrees.js";

/**
 * The check that nothing was lost, and the fingerprint of the old root. For each file of the old root
 * the check says one of: the same content is at its destination, its content was carried into a
 * named file (shown piece by piece), or it was left behind with its reason. Any other answer is a
 * loss. It writes nothing.
 */

export interface Carried {
  path: string;
  into: string;
  /** What was found in the named file: the learned sections, the settings keys, the own entries, the job ids. */
  pieces: string[];
}

export interface Loss {
  path: string;
  missing: string;
}

export interface CheckReport {
  ok: boolean;
  /** Files with the same content at their destination, trees included. */
  same: number;
  carried: Carried[];
  left: { path: string; reason: string }[];
  /** Files whose new content is the source's with one root replaced by the new folder, by the plan's rule. */
  rewritten: { path: string; replaced: string }[];
  losses: Loss[];
}

const readText = async (path: string): Promise<string | undefined> => readFile(path, "utf-8").catch(() => undefined);
const normalized = (text: string): string => text.replace(/\r\n/g, "\n").trim();

async function sameAt(oldPath: string, newPath: string): Promise<string | undefined> {
  let target;
  try {
    target = await lstat(newPath);
  } catch {
    return "is missing from the new install";
  }
  const source = await lstat(oldPath);
  if (source.isSymbolicLink()) return target.isSymbolicLink() && (await readlink(oldPath)) === (await readlink(newPath)) ? undefined : "differs in the new install";
  return !target.isSymbolicLink() && target.isFile() && (await hashFile(oldPath)) === (await hashFile(newPath)) ? undefined : "differs in the new install";
}

/** The pieces of a carried file that are in the file they went into, and those that are not. */
async function carriedPieces(plan: MigrationPlan, kind: string, into: string): Promise<{ found: string[]; missing: string[] }> {
  const found: string[] = [];
  const missing: string[] = [];
  const inNew = await readText(join(plan.newRoot, into));
  const note = (piece: string, present: boolean): void => void (present ? found : missing).push(piece);

  if (kind === "conventions") {
    const manifest = await loadManifest(plan.oldRoot);
    const entry = manifest.neutralized.find((candidate) => candidate.path === CONVENTIONS_FILE)!;
    const old = (await readText(join(plan.oldRoot, CONVENTIONS_FILE))) ?? "";
    for (const section of splitSections(old, sectionNames(entry)).sections) {
      const held = inNew === undefined ? undefined : splitSections(inNew, [section.heading]).sections.find((candidate) => candidate.heading === section.heading);
      note(`section "${section.heading}"`, held !== undefined && normalized(held.text) === normalized(section.text));
    }
  } else if (kind === "settings") {
    const old = JSON.parse((await readText(join(plan.oldRoot, "mcp-server/config.json"))) ?? "{}") as Record<string, unknown>;
    const current = inNew === undefined ? {} : (JSON.parse(inNew) as Record<string, unknown>);
    for (const key of plan.carried.settings.keys) note(`key ${key}`, isDeepStrictEqual(current[key], old[key]));
  } else if (kind === "host-settings" || kind === "local-settings") {
    const held = new Set(entriesOf(inNew === undefined ? {} : JSON.parse(inNew)).map((entry) => entry.text));
    const wanted = kind === "host-settings" ? plan.carried.hostSettings.kept : entriesOf(JSON.parse((await readText(join(plan.oldRoot, LOCAL_SETTINGS_FILE))) ?? "{}")).map((entry) => entry.text);
    for (const entry of wanted) note(entry, held.has(entry));
  } else if (kind === "standing-jobs") {
    const ids = (text: string | undefined): string[] => (parseDocument(text ?? "").toJS()?.jobs ?? []).map((job: { id: string }) => job.id);
    const oldIds = ids(await readText(join(plan.oldRoot, STANDING_JOBS_FILE)));
    const newIds = ids(inNew);
    const leftOut = plan.carried.standingJobs.leftOut.map((job) => job.id);
    for (const id of oldIds) note(`job ${id}`, newIds.includes(id) || leftOut.includes(id));
  }
  return { found, missing };
}

/** Compare the old root with the new install for the plan's table. Writes nothing. */
export async function checkPlan(plan: MigrationPlan): Promise<CheckReport> {
  const report: CheckReport = { ok: true, same: 0, carried: [], left: [], rewritten: [], losses: [] };
  const lose = (path: string, missing: string): void => void report.losses.push({ path, missing });
  const rewrites = pointerRewrites(plan.worktrees, plan.newRoot);
  const kinds = new Map(plan.inventory.files.map((file) => [file.path, file.carried]));

  for (const file of plan.files) {
    if (file.answer === "copy" || file.answer === "placed") {
      const problem = await sameAt(join(plan.oldRoot, file.path), join(plan.newRoot, file.to!));
      if (problem === undefined) report.same += 1;
      else lose(file.path, `its copy ${file.to} ${problem}`);
    } else if (file.answer === "carried") {
      const into = plan.table.find((item) => item.from === file.path)?.to;
      if (into === undefined) {
        report.left.push({ path: file.path, reason: "nothing of it is carried: it equals what the engine ships" });
        continue;
      }
      const { found, missing } = await carriedPieces(plan, kinds.get(file.path)!, into);
      for (const piece of missing) lose(file.path, `${piece} is not in ${into}`);
      report.carried.push({ path: file.path, into, pieces: found });
    } else {
      report.left.push({ path: file.path, reason: file.reason ?? file.answer });
    }
  }

  for (const tree of plan.trees.filter((entry) => entry.kind !== "left" && entry.to !== undefined)) {
    const source = join(plan.oldRoot, tree.path);
    const skipped = (path: string): boolean => (tree.exclude ?? []).some((left) => `${tree.path}/${path}` === left || `${tree.path}/${path}`.startsWith(`${left}/`));
    if (tree.staysWhereItIs !== undefined) {
      const problem = await sameAt(source, join(plan.newRoot, tree.to!));
      if (problem === undefined) report.same += 1;
      else lose(tree.path, `its link ${problem}`);
      continue;
    }
    for (const entry of await listTree(source, skipped)) {
      const rewrite = rewrites.get(`${tree.path}/${entry.path}`);
      if (rewrite !== undefined && (await readText(join(plan.newRoot, tree.to!, entry.path))) === rewrite.text) {
        report.rewritten.push({ path: `${tree.path}/${entry.path}`, replaced: rewrite.replaced });
        continue;
      }
      const problem = await sameAt(join(source, entry.path), join(plan.newRoot, tree.to!, entry.path));
      if (problem === undefined) report.same += 1;
      else lose(`${tree.path}/${entry.path}`, `its copy ${tree.to}/${entry.path} ${problem}`);
    }
  }
  for (const tree of plan.trees) for (const path of tree.compiledCache ?? []) report.left.push({ path, reason: COMPILED_CACHE_REASON });
  for (const tree of plan.trees.filter((entry) => entry.kind === "left")) report.left.push({ path: tree.path, reason: tree.reason! });
  report.ok = report.losses.length === 0;
  return report;
}

/** The check in short form: counts, and every loss. The full report has each carried piece and each file left behind. */
export function summarizeCheck(report: CheckReport): Record<string, unknown> {
  const reasons: Record<string, number> = {};
  for (const item of report.left) reasons[item.reason] = (reasons[item.reason] ?? 0) + 1;
  return { ok: report.ok, sameContent: report.same, carried: report.carried.map((item) => ({ path: item.path, into: item.into, pieces: item.pieces.length })), leftBehind: reasons, rewrittenByRule: report.rewritten.length, losses: report.losses.length };
}

/** The new folder is already an install: plan again from the old root and compare. */
export async function checkMigration(input: Omit<PlanInput, "installed">): Promise<CheckReport> {
  return checkPlan(await planMigration({ ...input, installed: true }));
}

export interface RootFingerprint {
  digest: string;
  files: number;
}

/** Every file's path and content hash under a root, links by their target, in one digest; reads in a stable order and writes nothing. */
export async function fingerprintRoot(root: string): Promise<RootFingerprint> {
  const digest = createHash("sha256");
  let files = 0;
  const visit = async (prefix: string): Promise<void> => {
    const entries = (await readdir(join(root, prefix), { withFileTypes: true })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await visit(path);
      else {
        // A socket or a pipe in a folder that is left behind is named by its path alone: reading one can wait forever.
        const content = entry.isSymbolicLink() ? `link ${await readlink(join(root, path))}` : entry.isFile() ? await hashFile(join(root, path)) : "special";
        digest.update(`${path}\0${content}\n`);
        files += 1;
      }
    }
  };
  await visit("");
  return { digest: digest.digest("hex"), files };
}

export interface MigrationRun {
  applied: ApplyResult;
  fingerprint: { before: RootFingerprint; after: RootFingerprint; equal: boolean };
  check: CheckReport;
}

/** Apply the plan between two fingerprints of the old root, and end with the check. */
export async function runMigration(plan: MigrationPlan, options: ApplyOptions = {}): Promise<MigrationRun> {
  const before = await fingerprintRoot(plan.oldRoot);
  const applied = await applyMigration(plan, options);
  const after = await fingerprintRoot(plan.oldRoot);
  return { applied, fingerprint: { before, after, equal: before.digest === after.digest }, check: await checkPlan(plan) };
}

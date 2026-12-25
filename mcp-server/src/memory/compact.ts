/**
 * Applying a compaction plan to one workspace. This is the one path that persists memory without
 * per-item approval (decision 28), so it is bounded here and not by the model: a plan that would lose
 * track of a rule is refused whole with no file changed, anything major is left unapplied and listed,
 * originals are archived and never deleted, and each run is a commit that can be reverted.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { placesOf } from "../config-root.js";
import { SHEET_FILE, writeSheet } from "../rules/sheet.js";
import { scanTree } from "../product/scan.js";
import { GitWithheld, prepareGit } from "../utils/own-git.js";
import { git } from "../utils/run-git.js";
import { boundaryPatterns } from "../workspaces/boundary.js";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance.js";
import { MAX_REMINDER_CHARS, REMINDER_USE_LOG, parseReminder } from "./reminder.js";
import {
  ARCHIVE_DIR,
  CORE_FILE,
  INDEX_FILE,
  fingerprintsOf,
  MAP_FILE,
  memoryFileNames,
  metadataOf,
  readArchiveMap,
  readDocument,
  readUseLog,
  stringList,
  type ArchiveMap,
  type CompactionRun,
} from "./scan.js";
import { writePlain } from "../utils/plain-write.js";

const itemSchema = z.strictObject({
  kind: z.string().min(1),
  detail: z.string().min(1),
  files: z.array(z.string()).default([]),
});

export const compactPlanSchema = z.strictObject({
  workspace: z.string().min(1),
  /** New or updated topic files, whole. */
  writes: z.array(z.strictObject({ file: z.string(), content: z.string() })).default([]),
  /** Memory files to archive, each with the file that now holds its rules. */
  absorptions: z.array(z.strictObject({ file: z.string(), into: z.string() })).default([]),
  /** CORE.md, whole; each reworded line says which old line it replaces. */
  core: z
    .strictObject({
      text: z.string(),
      rewordings: z.array(z.strictObject({ from: z.string(), to: z.string() })).default([]),
    })
    .optional(),
  /** Worth the operator's eye, and applied or kept as the plan says. */
  flags: z.array(itemSchema).default([]),
  /** Left as they are for the operator to decide: a contradiction, a meaning that would change. */
  majors: z.array(itemSchema).default([]),
});

export type CompactPlan = z.infer<typeof compactPlanSchema>;
export type CompactItem = z.infer<typeof itemSchema>;

export class CompactRefused extends Error {
  constructor(public readonly refusals: string[]) {
    super(`memory-compact-apply refused the plan, and nothing changed:\n- ${refusals.join("\n- ")}`);
    this.name = "CompactRefused";
  }
}

export interface PlanCheck {
  ok: boolean;
  refusals: string[];
  /** Concrete details of an absorbed file not found in its absorber. Listed, not refused. */
  warnings: string[];
  majors: CompactItem[];
  /** The core rewrite is left unapplied because it removes a rule. */
  coreHeld: boolean;
  /** Nothing is applied, because the run would archive over half the workspace. */
  overHalf: boolean;
}

export interface CheckOptions {
  /** A first pass may archive more than half a workspace. Only the operator passes this. */
  firstPass?: boolean;
}

const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const TOPIC_NAME = /^topic_[a-z0-9_-]+\.md$/;
const CORRECTION_NAME = /^(feedback|pref)[_-]/;

const stem = (file: string): string => file.replace(/\.md$/, "");
const bulletsOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("- "));

/** Code spans, dates and figures: what a merge must not lose by accident. */
function concreteDetails(text: string): Set<string> {
  const body = readDocument(text).body;
  const found = new Set<string>();
  for (const match of body.matchAll(/`([^`\n]{3,60})`/g)) found.add(match[1]);
  for (const match of body.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) found.add(match[0]);
  for (const match of body.matchAll(/(?<![\w.])\d+(?:[.,]\d+)?\s?(?:k|KB|GB|MB|s|min|%|px)\b/g)) found.add(match[0]);
  return found;
}

const normal = (text: string): string => text.replace(/\s+/g, " ").toLowerCase();

function isCorrection(file: string, frontmatter: Record<string, unknown> | null): boolean {
  const type = metadataOf(frontmatter).type ?? frontmatter?.type;
  return type === "feedback" || CORRECTION_NAME.test(file);
}

function keysOf(frontmatter: Record<string, unknown> | null): string[] {
  const metadata = metadataOf(frontmatter);
  return [frontmatter?.["dedup-key"], metadata["dedup-key"], ...stringList(metadata["dedup-keys"])].filter((key): key is string => typeof key === "string" && key !== "");
}

function checkWrite(file: string, content: string, memoryDir: string, refusals: string[]): void {
  if (!FILE_NAME.test(file) || file === INDEX_FILE || file === CORE_FILE) {
    refusals.push(`"${file}" cannot be written: a plan writes plain memory files in the workspace's own memory folder`);
    return;
  }
  const document = readDocument(content);
  if (document.problem !== undefined) refusals.push(`${file}: ${document.problem}`);
  if (document.missing.length > 0) refusals.push(`${file}: missing ${document.missing.join(" and ")}`);
  if (document.doubled) refusals.push(`${file}: doubled frontmatter`);

  const metadata = metadataOf(document.frontmatter);
  if (metadata.triggers !== undefined) {
    const reminder = parseReminder(content, file, null);
    const declared = stringList((metadata.triggers as Record<string, unknown> | null)?.commands).length + stringList((metadata.triggers as Record<string, unknown> | null)?.prompts).length;
    if (reminder === null) refusals.push(`${file}: has triggers but no usable rule or trigger`);
    else if (reminder.rule.length > MAX_REMINDER_CHARS) refusals.push(`${file}: rule is ${reminder.rule.length} characters, over the ${MAX_REMINDER_CHARS} a reminder can say`);
    else if (reminder.commands.length + reminder.prompts.length < declared) refusals.push(`${file}: a command trigger is not a valid pattern`);
  }

  const path = join(memoryDir, file);
  if (!existsSync(path)) {
    if (!TOPIC_NAME.test(file)) refusals.push(`${file}: a plan creates only topic files (topic_*.md)`);
    return;
  }
  if (!TOPIC_NAME.test(file)) {
    refusals.push(`${file}: a plan rewrites only topic files; merge this one into a topic instead`);
    return;
  }
  // An update must not lose track of what the topic already absorbed.
  const before = metadataOf(readDocument(readFileSync(path, "utf-8")).frontmatter);
  for (const field of ["absorbed", "dedup-keys", "kept-from"]) {
    const lost = stringList(before[field]).filter((value) => !stringList(metadata[field]).includes(value));
    if (lost.length > 0) refusals.push(`${file}: the update drops ${field} ${lost.join(", ")}`);
  }
}

/**
 * Everything a plan must pass before anything is written. Read-only, so a model can run it on its own
 * draft and fix what it says.
 */
export async function checkPlan(plan: CompactPlan, instance: LoadedInstance, workspace: LoadedWorkspace, options: CheckOptions = {}): Promise<PlanCheck> {
  const memoryDir = join(workspace.personalDir, "memory");
  const refusals: string[] = [];
  const warnings: string[] = [];
  const majors = [...plan.majors];

  if (plan.workspace !== workspace.name) refusals.push(`the plan is for workspace "${plan.workspace}", and this run is for "${workspace.name}"`);

  const written = new Map(plan.writes.map((write) => [write.file, write.content]));
  if (written.size !== plan.writes.length) refusals.push("a file is written twice");
  for (const write of plan.writes) checkWrite(write.file, write.content, memoryDir, refusals);

  const absorbed = new Set(plan.absorptions.map((row) => row.file));
  if (absorbed.size !== plan.absorptions.length) refusals.push("a file is archived twice");
  const heldForOperator = new Set(plan.majors.flatMap((item) => item.files));

  for (const { file, into } of plan.absorptions) {
    if (!FILE_NAME.test(file) || file === INDEX_FILE || file === CORE_FILE) {
      refusals.push(`"${file}" cannot be archived`);
      continue;
    }
    const sourcePath = join(memoryDir, file);
    if (!existsSync(sourcePath)) {
      refusals.push(`${file}: no such memory in workspace ${workspace.name}`);
      continue;
    }
    if (into === "") {
      refusals.push(`${file}: archived with nothing absorbing it`);
      continue;
    }
    if (heldForOperator.has(file)) refusals.push(`${file}: named in a major item, so it stays until the operator decides`);
    if (written.has(file)) refusals.push(`${file}: both written and archived`);
    if (absorbed.has(into)) refusals.push(`${file}: its absorber ${into} is itself being archived`);
    if (into === file) refusals.push(`${file}: cannot absorb itself`);

    const absorberPath = join(memoryDir, into);
    const absorberText = written.get(into) ?? (FILE_NAME.test(into) && existsSync(absorberPath) ? readFileSync(absorberPath, "utf-8") : null);
    if (absorberText === null) {
      refusals.push(`${file}: its absorber ${into} does not exist`);
      continue;
    }

    const absorber = readDocument(absorberText);
    const metadata = metadataOf(absorber.frontmatter);
    const listed = stringList(metadata.absorbed);
    const keptFrom = stringList(metadata["kept-from"]);
    if (!listed.includes(file) && !listed.includes(stem(file))) refusals.push(`${into}: metadata.absorbed does not list ${file}`);
    if (!absorber.body.includes(stem(file))) refusals.push(`${into}: the body does not name its source ${stem(file)}`);

    const sourceText = readFileSync(sourcePath, "utf-8");
    const source = readDocument(sourceText);
    if (isCorrection(file, source.frontmatter)) {
      const keys = keysOf(source.frontmatter);
      const held = keys.some((key) => stringList(metadata["dedup-keys"]).includes(key)) || keptFrom.includes(file) || keptFrom.includes(stem(file));
      if (!held) refusals.push(`${file} is an operator correction: ${into} needs its dedup-key${keys.length === 0 ? "" : ` (${keys.join(", ")})`} or a kept-from note`);
    }
    for (const earlier of stringList(metadataOf(source.frontmatter).absorbed)) {
      if (!listed.includes(earlier)) refusals.push(`${into}: must carry over ${earlier}, which ${file} had absorbed`);
    }

    const target = normal(absorberText);
    const lost = [...concreteDetails(sourceText)].filter((detail) => !target.includes(normal(detail)));
    if (lost.length > 0) warnings.push(`${file} → ${into}: not found in the absorber: ${lost.slice(0, 8).join(", ")}`);
  }

  let coreHeld = false;
  if (plan.core !== undefined) {
    const corePath = join(memoryDir, CORE_FILE);
    const before = existsSync(corePath) ? readFileSync(corePath, "utf-8") : "";
    const beforeBullets = bulletsOf(before);
    const afterBullets = bulletsOf(plan.core.text);
    for (const { from, to } of plan.core.rewordings) {
      if (!beforeBullets.includes(from.trim())) refusals.push(`core rewording: "${from}" is not a current core rule`);
      if (!afterBullets.includes(to.trim())) refusals.push(`core rewording: "${to}" is not in the new core rules`);
    }
    const reworded = new Set(plan.core.rewordings.map((row) => row.from.trim()));
    const removed = beforeBullets.filter((line) => !afterBullets.includes(line) && !reworded.has(line));
    if (removed.length > 0) {
      coreHeld = true;
      majors.push({ kind: "core-rule-removed", detail: `The core rewrite would remove these rules, so CORE.md was left as it is: ${removed.join(" ")}`, files: [CORE_FILE] });
    }
  }

  const fileCount = memoryFileNames(memoryDir).length;
  const overHalf = options.firstPass !== true && plan.absorptions.length > fileCount / 2;
  if (overHalf) {
    majors.push({ kind: "over-half", detail: `The plan archives ${plan.absorptions.length} of ${fileCount} files, over half, so none of it was applied.`, files: [] });
  }

  if (workspace.boundary !== "never-leaves") refusals.push(...(await boundaryRefusals(plan, instance)));

  return { ok: refusals.length === 0, refusals, warnings, majors, coreHeld, overHalf };
}

/** A may-sync workspace never receives never-leaves content: the plan's own text is scanned before it lands. Names the file and pattern, never the text. */
async function boundaryRefusals(plan: CompactPlan, instance: LoadedInstance): Promise<string[]> {
  const directory = mkdtempSync(join(tmpdir(), "duncan-plan-"));
  try {
    for (const write of plan.writes) {
      if (FILE_NAME.test(write.file)) writePlain(join(directory, write.file), write.content);
    }
    if (plan.core !== undefined) writePlain(join(directory, CORE_FILE), plan.core.text);
    writePlain(join(directory, "plan-notes.md"), [...plan.flags, ...plan.majors].map((item) => item.detail).join("\n"));
    const patterns = await boundaryPatterns(instance);
    const report = await scanTree({ root: directory, denyList: { patterns } });
    return report.findings.filter((finding) => finding.kind === "deny-list").map((finding) => `${finding.file}:${finding.line}: matches boundary pattern ${finding.pattern}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export interface ApplyOptions extends CheckOptions {
  now: Date;
}

export interface ApplyResult {
  workspace: string;
  applied: boolean;
  absorbed: number;
  written: number;
  coreChanged: boolean;
  flags: number;
  majors: CompactItem[];
  warnings: string[];
  usesFolded: number;
  /** The commit to go back to, and the one that made this run. */
  before: string;
  after: string;
  /** Relative to the workspace, when the run had anything to report. */
  report?: string;
}

/** Say a file's new counts by editing only those lines, so a run does not reformat what it did not change. */
export function withUseCounts(text: string, uses: number, date: string): string {
  const match = /^---[ \t]*\r?\n([\s\S]*?)(\r?\n)---[ \t]*(?:\r?\n|$)/.exec(text);
  if (match === null) return text;
  const lines = match[1].split(/\r?\n/);
  const countAt = lines.findIndex((line) => /^use-count:/.test(line));
  const current = countAt === -1 ? 0 : Number(lines[countAt].split(":")[1]) || 0;
  const countLine = `use-count: ${current + uses}`;
  if (countAt === -1) lines.push(countLine);
  else lines[countAt] = countLine;
  const lastAt = lines.findIndex((line) => /^last-used:/.test(line));
  if (lastAt === -1) lines.push(`last-used: ${date}`);
  else lines[lastAt] = `last-used: ${date}`;
  const head = text.slice(0, text.indexOf(match[1]));
  return `${head}${lines.join(match[2])}${text.slice(text.indexOf(match[1]) + match[1].length)}`;
}

const RANK: Record<string, number> = { user: 0, pref: 1, feedback: 2, project: 3, reference: 4 };

const bracketFree = (text: string): string => text.replace(/\[/g, "(").replace(/\]/g, ")");

/** The index from the files: topics first, by topic, then the rest by kind. A kept file keeps the line it has. */
export function renderIndex(memoryDir: string, previous: string): string {
  const lineOf = new Map<string, string>();
  for (const line of previous.split("\n")) {
    const file = /^\s*-\s*\[[^\n]*?\]\(([^)]+\.md)\)/.exec(line)?.[1];
    if (file !== undefined) lineOf.set(file, line);
  }
  const names = memoryFileNames(memoryDir);
  const describe = (file: string): { name: string; description: string } => {
    const frontmatter = readDocument(readFileSync(join(memoryDir, file), "utf-8")).frontmatter;
    return {
      name: typeof frontmatter?.name === "string" ? frontmatter.name : stem(file),
      description: typeof frontmatter?.description === "string" ? frontmatter.description.replace(/\s+/g, " ").trim() : "",
    };
  };
  const topics = names.filter((file) => file.startsWith("topic_")).map((file) => `- [${bracketFree(describe(file).description || stem(file))}](${file})`);
  const rest = names
    .filter((file) => !file.startsWith("topic_"))
    .sort((a, b) => (RANK[a.split("_")[0]] ?? 5) - (RANK[b.split("_")[0]] ?? 5) || a.localeCompare(b))
    .map((file) => {
      const known = lineOf.get(file);
      if (known !== undefined) return known;
      const { name, description } = describe(file);
      return `- [${bracketFree(name)}](${file})${description === "" ? "" : ` — ${description}`}`;
    });
  return [
    "# Memory index",
    "",
    "Rules first, then projects and references. Merged memories are in `_archive/`, and `_archive/MAP.json` says what absorbed each.",
    "",
    ...topics,
    ...rest,
    "",
  ].join("\n");
}

function relink(memoryDir: string, redirect: Map<string, string>): void {
  if (redirect.size === 0) return;
  for (const name of readdirSync(memoryDir)) {
    if (!name.endsWith(".md")) continue;
    const path = join(memoryDir, name);
    const text = readFileSync(path, "utf-8");
    const updated = text.replace(/\[\[([^\]|]+)\]\]/g, (whole, target: string) => {
      const to = redirect.get(target.trim());
      return to === undefined ? whole : `[[${to}]]`;
    });
    if (updated !== text) writePlain(path, updated);
  }
}

function reportText(date: string, plan: CompactPlan, check: PlanCheck, firstPass: boolean, coreChanged: boolean, applied: boolean): string {
  const lines = [`# Memory compaction: ${date}`, ""];
  if (applied) {
    const topics = new Set(plan.absorptions.map((row) => row.into)).size;
    lines.push(`${plan.absorptions.length} files merged into ${topics} ${topics === 1 ? "topic" : "topics"}, ${plan.writes.length} topic files written, core rules ${coreChanged ? "changed" : "unchanged"}.${firstPass ? " This was a first pass, which may archive more than half of a workspace." : ""} Originals are unchanged in \`memory/_archive/\`, and \`_archive/MAP.json\` says what absorbed each. To undo the run, revert the commit that added this report.`);
  } else {
    lines.push("The plan was not applied. Nothing in memory changed apart from the run record.");
  }
  lines.push("");
  if (check.majors.length > 0) {
    lines.push("## For you to decide", "", "These were left as they are.", "");
    check.majors.forEach((item, number) => lines.push(`${number + 1}. **${item.kind}**${item.files.length === 0 ? "" : ` (${item.files.join(", ")})`}: ${item.detail}`));
    lines.push("");
  }
  if (plan.flags.length > 0) {
    lines.push("## Flagged", "");
    plan.flags.forEach((item, number) => lines.push(`${number + 1}. **${item.kind}**${item.files.length === 0 ? "" : ` (${item.files.join(", ")})`}: ${item.detail}`));
    lines.push("");
  }
  if (applied && check.warnings.length > 0) {
    lines.push("## Details not found in the absorber", "", "A code span, date or figure from the original is not in the topic, word for word. Often it was rephrased; the original is in the archive.", "");
    for (const warning of check.warnings) lines.push(`- ${warning}`);
    lines.push("");
  }
  if (applied && plan.absorptions.length > 0) {
    const byTopic = new Map<string, string[]>();
    for (const { file, into } of plan.absorptions) byTopic.set(into, [...(byTopic.get(into) ?? []), file]);
    lines.push("## Mapping", "");
    for (const [topic, files] of [...byTopic.entries()].sort()) lines.push(`- \`${topic}\`: ${files.sort().map((file) => `\`${file}\``).join(", ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

function freeReportName(reportsDir: string, date: string): string {
  const base = `${date}-memory-compaction`;
  if (!existsSync(join(reportsDir, `${base}.md`))) return `${base}.md`;
  for (let number = 2; ; number += 1) {
    if (!existsSync(join(reportsDir, `${base}-${number}.md`))) return `${base}-${number}.md`;
  }
}

function archiveName(archiveDir: string, file: string, date: string): string {
  if (!existsSync(join(archiveDir, file))) return file;
  for (let number = 1; ; number += 1) {
    const candidate = `${stem(file)}.${date}${number === 1 ? "" : `-${number}`}.md`;
    if (!existsSync(join(archiveDir, candidate))) return candidate;
  }
}

/** A run that git could not undo is refused before anything is touched. */
export async function refuseUnsafeRepository(directory: string): Promise<void> {
  const repository = await git(directory, ["rev-parse", "--is-inside-work-tree"]).then(() => true, () => false);
  if (!repository) throw new CompactRefused([`${directory} is not in a git repository, so a run could not be undone`]);
  const ignored = await git(directory, ["check-ignore", "--no-index", "-q", "memory/"]).then(() => true, () => false);
  if (ignored) throw new CompactRefused(["the memory folder is ignored by git, so a run could not be undone"]);
  const merging = await git(directory, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).then(() => true, () => false);
  if (merging) throw new CompactRefused(["the repository is in the middle of a merge"]);
  // Asked before anything is written: where the commit would not be run, nothing could be put back either.
  await prepareGit(directory, ["commit"], { checks: true }).catch((error: Error) => {
    if (error instanceof GitWithheld) throw new CompactRefused([error.message]);
    throw error;
  });
}

/** The logged uses per file, following a file that moved into its absorber. */
export function countUses(uses: { path: string; date: string }[], moved: Map<string, string> = new Map()): Map<string, { uses: number; date: string }> {
  const counts = new Map<string, { uses: number; date: string }>();
  for (const use of uses) {
    const target = moved.get(use.path) ?? use.path;
    const entry = counts.get(target);
    counts.set(target, { uses: (entry?.uses ?? 0) + 1, date: entry === undefined || use.date > entry.date ? use.date : entry.date });
  }
  return counts;
}

export const statusOf = async (directory: string, path: string): Promise<string> => (await git(directory, ["status", "--porcelain", "--", path])).trim();

/** Commit only these paths, so nothing else the operator has staged or changed in the repository goes with it. */
export async function commitPaths(directory: string, paths: string[], message: string): Promise<void> {
  await git(directory, ["add", "--", ...paths], {}, { makes: true, checks: true });
  await git(directory, ["commit", "-q", "-m", message, "--", ...paths], {}, { checks: true });
}

/**
 * Apply a plan to one workspace: a snapshot commit when memory has uncommitted changes, the writes, the
 * archive map, the use counts, the index, a report and one commit. Refuses the whole plan with no file
 * changed. An empty plan still folds the use log and records the run.
 */
export async function applyPlan(plan: CompactPlan, instance: LoadedInstance, workspace: LoadedWorkspace, options: ApplyOptions): Promise<ApplyResult> {
  const check = await checkPlan(plan, instance, workspace, options);
  if (!check.ok) throw new CompactRefused(check.refusals);

  const directory = workspace.personalDir;
  const memoryDir = join(directory, "memory");
  const archiveDir = join(memoryDir, ARCHIVE_DIR);
  const reportsDir = join(directory, "reports");
  const date = options.now.toISOString().slice(0, 10);

  await refuseUnsafeRepository(directory);

  if ((await statusOf(directory, "memory")) !== "") await commitPaths(directory, ["memory"], "Snapshot memory before compaction");
  const before = (await git(directory, ["rev-parse", "HEAD"])).trim();

  const applied = !check.overHalf;
  const effective: CompactPlan = applied ? plan : { ...plan, writes: [], absorptions: [], core: undefined };
  const coreChanged = effective.core !== undefined && !check.coreHeld;
  const uses = readUseLog(instance.rootDir, memoryDir);
  let reportName: string | undefined;

  try {
    mkdirSync(archiveDir, { recursive: true });
    const redirect = new Map<string, string>();
    const moved = new Map(effective.absorptions.map((row) => [row.file, row.into]));
    const map: ArchiveMap = readArchiveMap(memoryDir);
    const mapAbsorbed = { ...(map.absorbed ?? {}) };
    for (const { file, into } of effective.absorptions) {
      const frontmatter = readDocument(readFileSync(join(memoryDir, file), "utf-8")).frontmatter;
      redirect.set(stem(file), stem(into));
      if (typeof frontmatter?.name === "string") redirect.set(frontmatter.name, stem(into));
      const archived = archiveName(archiveDir, file, date);
      renameSync(join(memoryDir, file), join(archiveDir, archived));
      mapAbsorbed[archived] = into;
    }
    for (const write of effective.writes) writePlain(join(memoryDir, write.file), write.content);
    if (coreChanged && effective.core !== undefined) writePlain(join(memoryDir, CORE_FILE), effective.core.text);
    relink(memoryDir, redirect);

    const counts = countUses(uses, moved);
    for (const [file, entry] of counts) {
      const path = join(memoryDir, file);
      if (existsSync(path)) writePlain(path, withUseCounts(readFileSync(path, "utf-8"), entry.uses, entry.date));
    }

    const indexPath = join(memoryDir, INDEX_FILE);
    writePlain(indexPath, renderIndex(memoryDir, existsSync(indexPath) ? readFileSync(indexPath, "utf-8") : ""));

    const worthReporting = effective.absorptions.length > 0 || effective.writes.length > 0 || coreChanged || plan.flags.length > 0 || check.majors.length > 0;
    if (worthReporting) {
      mkdirSync(reportsDir, { recursive: true });
      reportName = freeReportName(reportsDir, date);
      writePlain(join(reportsDir, reportName), reportText(date, plan, check, options.firstPass === true, coreChanged, applied));
    }

    const run: CompactionRun = {
      date,
      absorbed: effective.absorptions.length,
      written: effective.writes.length,
      known: memoryFileNames(memoryDir),
      fingerprints: fingerprintsOf(memoryDir, memoryFileNames(memoryDir)),
      ...(reportName === undefined ? {} : { report: `reports/${reportName}` }),
    };
    writePlain(join(archiveDir, MAP_FILE), `${JSON.stringify({ ...map, absorbed: mapAbsorbed, runs: [...(map.runs ?? []), run] }, null, 1)}\n`);

    const message = effective.absorptions.length > 0 ? `Merge ${effective.absorptions.length} memories into topics` : effective.writes.length > 0 || coreChanged ? "Update memory topics and core rules" : "Record a memory compaction run";
    await commitPaths(directory, reportName === undefined ? ["memory"] : ["memory", `reports/${reportName}`], message);
  } catch (error) {
    // Everything under memory was committed before this began, so going back loses nothing of the operator's.
    await git(directory, ["reset", "-q", "HEAD", "--", "memory"]).catch(() => undefined);
    await git(directory, ["checkout", "-q", "HEAD", "--", "memory"]).catch(() => undefined);
    await git(directory, ["clean", "-fdq", "--", "memory"]).catch(() => undefined);
    if (reportName !== undefined) rmSync(join(reportsDir, reportName), { force: true });
    throw error;
  }

  // Only now that the counts are committed do their lines leave the log; a line added meanwhile stays.
  foldLog(instance.rootDir, new Set(uses.map((use) => use.index)));
  const sheetWarning = remakeSheet(instance);

  return {
    workspace: workspace.name,
    applied,
    absorbed: effective.absorptions.length,
    written: effective.writes.length,
    coreChanged,
    flags: plan.flags.length,
    majors: check.majors,
    warnings: sheetWarning === undefined ? check.warnings : [...check.warnings, sheetWarning],
    usesFolded: uses.length,
    before,
    after: (await git(directory, ["rev-parse", "HEAD"])).trim(),
    ...(reportName === undefined ? {} : { report: `reports/${reportName}` }),
  };
}

/** The core rules may have changed, so the sheet of the rules always present is made again; a fault to write it is a warning. */
function remakeSheet(instance: LoadedInstance): string | undefined {
  try {
    writeSheet(placesOf(instance));
    return undefined;
  } catch (error) {
    return `${SHEET_FILE} could not be made again (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}); the next start of a session makes it.`;
  }
}

export function foldLog(rootDir: string, consumed: Set<number>): void {
  if (consumed.size === 0) return;
  const path = join(rootDir, REMINDER_USE_LOG);
  const lines = readFileSync(path, "utf-8").split("\n");
  writePlain(path, lines.filter((_, index) => !consumed.has(index)).join("\n"));
}

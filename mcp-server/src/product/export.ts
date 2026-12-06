import { chmod, copyFile, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { SETUP_STATE_PATH, SETUP_STATE_VERSION } from "../setup/state.js";
import { classifyTree } from "./classify.js";
import { loadManifest, TEMPLATE_DIR, type Manifest, type NeutralizedEntry } from "./manifest.js";
import { buildRules, scanText, scanTree, summarize, type DenyList, type Finding, type ScanReport } from "./scan.js";

/**
 * The product export: build the clean product tree from this repository.
 *
 * It copies every engine path, writes the neutral version of each neutralized file (from its template,
 * with named sections removed, or regenerated from the exported tree), creates the folders the product
 * ships empty, writes a fresh setup state marked incomplete so the first-run gate routes a new user to
 * /start-here, and then scans the result with the deny-list. A finding fails the export and names the
 * files; the tree stays on disk for inspection.
 *
 * It never runs git: the operator or the orchestrator initialises and commits the child. Instance
 * files are never read, let alone copied; the deny-list itself stays with the instance.
 */

export class ExportError extends Error {
  constructor(
    message: string,
    readonly findings: Finding[] = [],
  ) {
    super(message);
  }
}

export type PlanAction = "copy" | "template" | "remove-section" | "regenerate" | "create-empty" | "generate";

export interface PlanEntry {
  /** Path in the product tree, relative to the target. */
  path: string;
  action: PlanAction;
  /** What it is made from: the source path, or the template file. */
  from?: string;
  /** For a section removal: the headings that were not found in the source (nothing to remove). */
  detail?: string;
}

export interface ExportOptions {
  /** The repository to export from. */
  sourceRoot: string;
  /** Where the product tree goes, absolute or relative to sourceRoot. */
  target: string;
  /** Default true: print the plan and write nothing. */
  dryRun?: boolean;
  /** Default false: refuse a target that already holds files. Never deletes anything. */
  overwrite?: boolean;
  /** The deny-list of the source instance. */
  denyList: DenyList;
}

export interface ExportReport {
  source: string;
  target: string;
  dryRun: boolean;
  plan: PlanEntry[];
  counts: Record<PlanAction, number>;
  /** Plan entries whose path already exists in the target (only with overwrite). */
  overwrites: number;
  /** Files written; 0 for a dry run. */
  written: number;
  /**
   * The scan. After a real export, the scan of the target on disk. For a dry run, a preview over the
   * text the plan would write (regenerated files are not previewed), so a planted identifier shows
   * before anything is written.
   */
  scan: Pick<ScanReport, "filesScanned" | "findings" | "byPattern" | "ok" | "summary"> & { preview: boolean };
  ok: boolean;
}

/** The setup state a fresh product starts with: incomplete, so the first-run gate applies. */
export function freshSetupState(): string {
  return stringifyYaml({ v: SETUP_STATE_VERSION, completed: false, acts: {} }, { indent: 2 });
}

// ---------------------------------------------------------------------------
// Neutral versions
// ---------------------------------------------------------------------------

interface Heading {
  level: number;
  text: string;
}

/** A markdown heading line outside a code fence, or null. */
function headingOf(line: string): Heading | null {
  const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
  return match ? { level: match[1].length, text: match[2] } : null;
}

/**
 * Split sections out of markdown. A section starts at a heading whose text equals a name or starts with
 * it, and runs to the next heading of the same or a higher level. Lines inside code fences are never
 * headings. Returns the rest of the text, the sections taken out whole (heading text and the lines
 * from the heading on) and the names that matched nothing.
 */
export function splitSections(markdown: string, names: string[]): { text: string; sections: { heading: string; text: string }[]; notFound: string[] } {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  const found = new Set<string>();
  const taken: { heading: string; lines: string[] }[] = [];
  let fenced = false;
  let skipLevel: number | null = null;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced || /^\s*(```|~~~)/.test(line) ? null : headingOf(line);
    if (skipLevel !== null) {
      if (heading !== null && heading.level <= skipLevel) skipLevel = null;
      else {
        taken[taken.length - 1].lines.push(line);
        continue;
      }
    }
    if (heading !== null) {
      const hit = names.find((name) => heading.text === name || heading.text.startsWith(name));
      if (hit !== undefined) {
        found.add(hit);
        skipLevel = heading.level;
        taken.push({ heading: heading.text, lines: [line] });
        continue;
      }
    }
    out.push(line);
  }
  // Removing the last section leaves trailing blank lines; keep exactly one final newline.
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  const sections = taken.map((section) => {
    while (section.lines[section.lines.length - 1].trim() === "") section.lines.pop();
    return { heading: section.heading, text: section.lines.join(eol) + eol };
  });
  return { text: out.join(eol) + eol, sections, notFound: names.filter((name) => !found.has(name)) };
}

/** Drop sections from markdown (see splitSections). Returns the text and the names that matched nothing. */
export function removeSections(markdown: string, names: string[]): { text: string; notFound: string[] } {
  const { text, notFound } = splitSections(markdown, names);
  return { text, notFound };
}

export function sectionNames(entry: NeutralizedEntry): string[] {
  return Array.isArray(entry.removeSection) ? entry.removeSection : entry.removeSection === undefined ? [] : [entry.removeSection];
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

async function hasEntries(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length > 0;
  } catch {
    return false;
  }
}

function emptyCounts(): Record<PlanAction, number> {
  return { copy: 0, template: 0, "remove-section": 0, regenerate: 0, "create-empty": 0, generate: 0 };
}

/** Refuse a target that would write into this repository's own files, or over someone's files. */
async function checkTarget(sourceRoot: string, target: string, sourceFiles: string[], overwrite: boolean): Promise<void> {
  if (target === sourceRoot || sourceRoot.startsWith(target + sep)) {
    throw new ExportError(`Refusing target ${target}: it is the source repository or contains it.`);
  }
  if (target.startsWith(sourceRoot + sep)) {
    const inside = relative(sourceRoot, target).split(sep).join("/");
    const clash = sourceFiles.find((file) => file === inside || file.startsWith(`${inside}/`));
    if (clash !== undefined) {
      throw new ExportError(`Refusing target ${target}: it is inside the source tree's own files (for example ${clash}).`);
    }
  }
  if (!overwrite && (await hasEntries(target))) {
    throw new ExportError(`Refusing target ${target}: it already holds files. Pass overwrite true to write over it (nothing is deleted).`);
  }
}

/** Does any planned path sit under this folder? */
function hasPlannedFileUnder(folder: string, paths: Set<string>): boolean {
  const prefix = `${folder}/`;
  for (const path of paths) if (path.startsWith(prefix)) return true;
  return false;
}

export async function exportProduct(options: ExportOptions): Promise<ExportReport> {
  const sourceRoot = resolve(options.sourceRoot);
  const target = isAbsolute(options.target) ? resolve(options.target) : resolve(sourceRoot, options.target);
  const dryRun = options.dryRun ?? true;
  const overwrite = options.overwrite ?? false;

  const manifest: Manifest = await loadManifest(sourceRoot);
  const { report: classified, files } = await classifyTree(sourceRoot, manifest);
  if (!classified.ok) {
    const shown = classified.unclassified.slice(0, 5).join(", ");
    throw new ExportError(`Refusing to export: ${classified.unclassified.length} paths are unclassified in engine-manifest.yaml (for example ${shown}). Run product-classify.`);
  }
  await checkTarget(sourceRoot, target, files.map((file) => file.path), overwrite);

  // The plan, in a stable order: engine copies, neutral versions, empty folders, the setup state.
  const plan: PlanEntry[] = [];
  const contents = new Map<string, string>();
  for (const file of files) {
    if (file.class === "engine") plan.push({ path: file.path, action: "copy", from: file.path });
  }
  for (const entry of manifest.neutralized) {
    if (entry.template !== undefined) {
      const templatePath = `${TEMPLATE_DIR}/${entry.template}`;
      let text: string;
      try {
        text = await readFile(join(sourceRoot, templatePath), "utf-8");
      } catch {
        throw new ExportError(`Neutralized ${entry.path} names the template ${templatePath}, which does not exist.`);
      }
      plan.push({ path: entry.path, action: "template", from: templatePath });
      contents.set(entry.path, text);
    } else if (entry.removeSection !== undefined) {
      let source: string;
      try {
        source = await readFile(join(sourceRoot, entry.path), "utf-8");
      } catch {
        throw new ExportError(`Neutralized ${entry.path} is not in the source tree, so its sections cannot be removed.`);
      }
      const { text, notFound } = removeSections(source, sectionNames(entry));
      plan.push({ path: entry.path, action: "remove-section", from: entry.path, ...(notFound.length > 0 ? { detail: `no such section: ${notFound.join("; ")}` } : {}) });
      contents.set(entry.path, text);
    } else if (entry.regenerate !== undefined) {
      plan.push({ path: entry.path, action: "regenerate", detail: `rebuilt by ${entry.regenerate} from the exported tree` });
    }
  }
  const planned = new Set(plan.map((item) => item.path));
  for (const folder of manifest.shipsEmpty) {
    if (!hasPlannedFileUnder(folder, planned)) plan.push({ path: `${folder}/.gitkeep`, action: "create-empty" });
  }
  plan.push({ path: SETUP_STATE_PATH, action: "generate", detail: "setup state, incomplete" });
  contents.set(SETUP_STATE_PATH, freshSetupState());

  const counts = emptyCounts();
  for (const item of plan) counts[item.action] += 1;
  let overwrites = 0;
  for (const item of plan) {
    try {
      await stat(join(target, item.path));
      overwrites += 1;
    } catch {
      /* not there yet */
    }
  }

  if (dryRun) {
    // A preview of the gate: the text the plan would write, run through the same rules.
    const rules = buildRules(options.denyList);
    const findings: Finding[] = [];
    let scanned = 0;
    for (const item of plan) {
      let text = contents.get(item.path);
      if (text === undefined && item.action === "copy") {
        const buffer = await readFile(join(sourceRoot, item.from ?? item.path));
        text = buffer.subarray(0, 8000).includes(0) ? "" : buffer.toString("utf-8");
      }
      if (item.action === "regenerate") continue;
      scanned += 1;
      findings.push(...scanText(item.path, text ?? "", rules));
    }
    const byPattern: Record<string, number> = {};
    for (const finding of findings) byPattern[finding.pattern] = (byPattern[finding.pattern] ?? 0) + 1;
    return {
      source: sourceRoot,
      target,
      dryRun: true,
      plan,
      counts,
      overwrites,
      written: 0,
      scan: { filesScanned: scanned, findings, byPattern, ok: findings.length === 0, summary: summarize(scanned, findings), preview: true },
      ok: true,
    };
  }

  // Write.
  let written = 0;
  for (const item of plan) {
    const destination = join(target, item.path);
    await mkdir(dirname(destination), { recursive: true });
    if (item.action === "copy") {
      const from = join(sourceRoot, item.from ?? item.path);
      await copyFile(from, destination);
      await chmod(destination, (await stat(from)).mode & 0o777);
    } else if (item.action === "create-empty") {
      await writeFile(destination, "");
    } else if (item.action !== "regenerate") {
      await writeFile(destination, contents.get(item.path) ?? "", "utf-8");
    }
    written += 1;
  }
  for (const item of plan) {
    if (item.action !== "regenerate") continue;
    await regenerate(manifest, item.path, target);
  }

  // The gate: scan what is on disk.
  const scan = await scanTree({ root: target, denyList: options.denyList });
  if (!scan.ok) {
    const filesHit = [...new Set(scan.findings.map((finding) => finding.file))];
    const shown = filesHit.slice(0, 10).join(", ");
    throw new ExportError(`Export finished writing to ${target} but the scan found ${scan.findings.length} findings in ${filesHit.length} files (${shown}${filesHit.length > 10 ? ", ..." : ""}). The export fails.`, scan.findings);
  }
  return {
    source: sourceRoot,
    target,
    dryRun: false,
    plan,
    counts,
    overwrites,
    written,
    scan: { filesScanned: scan.filesScanned, findings: scan.findings, byPattern: scan.byPattern, ok: scan.ok, summary: scan.summary, preview: false },
    ok: true,
  };
}

/** Rebuild a derived file in the target from the target's own content. */
async function regenerate(manifest: Manifest, path: string, target: string): Promise<void> {
  const entry = manifest.neutralized.find((item) => item.path === path);
  if (entry?.regenerate === "skills-map") {
    const { buildSkillsMap, renderSkillsMap } = await import("../self-improving/skills-map.js");
    const directory = join(target, dirname(path));
    await writeFile(join(target, path), renderSkillsMap(await buildSkillsMap(directory)), "utf-8");
    return;
  }
  throw new ExportError(`Neutralized ${path} names a generator this export does not know.`);
}


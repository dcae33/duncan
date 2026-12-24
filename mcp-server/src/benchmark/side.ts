import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { cp, readFile, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { cutRecord } from "../find/passages.js";
import { isSecretFileName } from "../secrets/list.js";
import { BenchmarkError } from "./run-dir.js";
import type { Configuration } from "./schema.js";

/**
 * A side of a comparison: a folder a person prepared, from which every run of a configuration starts.
 * It holds common, which every run gets, and tasks/{task id}, which is laid over it for that task.
 * Git's own folders are left out of a side, since the run directory is a repository of its own.
 */

export const SIDE_COMMON = "common";
export const SIDE_TASKS = "tasks";

const GIT_ENTRY = ".git";

/** A side as a plan holds it: where it was and what was in it. */
export interface PlannedSide {
  configuration: string;
  start: string;
  /** Made from the paths and contents of all its files. */
  fingerprint: string;
  /** What its runs can know. Absent from a plan made before it was counted. */
  holds?: Holdings;
}

/** How much a side holds, over what every run gets and what its tasks add. */
export interface Holdings {
  facts: number;
  pages: number;
  decisions: number;
  /** Every other text: a spec, a project page, a list, or a plain side's notes. */
  notes: number;
}

interface SideEntry {
  /** Relative to the side's folder. */
  path: string;
  kind: "file" | "link" | "other";
}

async function sideEntries(start: string, base = ""): Promise<SideEntry[]> {
  const entries: SideEntry[] = [];
  for (const entry of await readdir(join(start, base), { withFileTypes: true })) {
    if (entry.name === GIT_ENTRY) continue;
    const path = join(base, entry.name);
    if (entry.isDirectory()) entries.push(...(await sideEntries(start, path)));
    else entries.push({ path, kind: entry.isFile() ? "file" : entry.isSymbolicLink() ? "link" : "other" });
  }
  return entries.sort((left, right) => (left.path < right.path ? -1 : 1));
}

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** The part of a side a file is copied with: a link that leaves it points elsewhere, or nowhere, in a run directory. */
function partOf(path: string): string {
  const [first, second] = path.split(sep);
  return first === SIDE_TASKS && second !== undefined ? join(first, second) : first;
}

function leadsOut(start: string, path: string): boolean {
  const target = readlinkSync(join(start, path));
  const part = join(start, partOf(path));
  if (!isWithin(resolve(dirname(join(start, path)), target), part) || target.startsWith(sep)) return true;
  try {
    // The native one follows each link in turn; the other shortens a target by its words first.
    return !isWithin(realpathSync.native(join(start, path)), realpathSync.native(part));
  } catch {
    // A link to nothing leads nowhere, and its words stay inside.
    return false;
  }
}

function problemOf(start: string, entry: SideEntry): string | undefined {
  const path = join(start, entry.path);
  if (isSecretFileName(basename(entry.path))) return `${path} is on the list of secrets files`;
  if (entry.kind === "link" && leadsOut(start, entry.path)) return `${path} is a link that leads out of the start`;
  return entry.kind === "other" ? `${path} is neither a file, a folder nor a link` : undefined;
}

const isFolder = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The fingerprint of a side, refused by path when it is not there or holds what no run may get. */
export async function fingerprintSide(configuration: string, start: string): Promise<string> {
  for (const folder of [start, join(start, SIDE_COMMON)]) {
    if (!isFolder(folder)) throw new BenchmarkError(`The start of configuration "${configuration}" cannot be used: ${folder} is not a folder.`);
  }
  const entries = await sideEntries(start);
  const problems = entries.flatMap((entry) => problemOf(start, entry) ?? []);
  if (problems.length > 0) throw new BenchmarkError(`The start of configuration "${configuration}" cannot be used: ${problems.join("; ")}.`);

  const hash = createHash("sha256");
  for (const entry of entries) {
    const path = join(start, entry.path);
    const content = entry.kind === "link" ? readlinkSync(path) : await readFile(path);
    const isExecutable = entry.kind === "file" && (lstatSync(path).mode & 0o100) !== 0;
    hash.update(`${JSON.stringify([entry.path, entry.kind, isExecutable, content.length])}\n`).update(content);
  }
  return hash.digest("hex");
}

const MEMORY_FACT = /^workspaces\/[^/]+\/memory\/(?!(?:MEMORY|CORE)\.md$)[^/]+\.md$/;
const KNOWLEDGE_PAGE = /^workspaces\/[^/]+\/projects\/[^/]+\/knowledge\/(?!INDEX\.md$)[^_/][^/]*\.md$/;
const DECISIONS = /^workspaces\/[^/]+\/(?:projects\/[^/]+\/)?decisions\/.+\.md$/;
/** What tells an agent how to work and nothing of the matter: a hidden folder, the engine, a host's page, an index, the rules, a form. */
const NOT_A_NOTE = /(?:^|\/)[._]|^(?:engine|assistant|codebases)\/|(?:^|\/)(?:CLAUDE|AGENTS|GEMINI|MEMORY|CORE|INDEX)\.md$|^workspaces\/[^/]+\/memory\/rules\//;
const IS_TEXT = /\.(?:md|txt)$/;

const INSTANCE_FILE = "instance.yaml";

/** The decisions a file holds: its numbered ones, or the file itself as one. */
const decisionsIn = (file: string, text: string): number => Math.max(1, cutRecord({ file, kind: "decision", text }).filter((passage) => passage.number !== undefined).length);

/** Count what a side holds, and refuse an install with nothing learned in it unless its configuration means that. */
export async function holdingsOf(configuration: Configuration, start: string): Promise<Holdings> {
  const holds: Holdings = { facts: 0, pages: 0, decisions: 0, notes: 0 };
  for (const entry of await sideEntries(start)) {
    const part = partOf(entry.path);
    const file = entry.path.slice(part.length + 1).split(sep).join("/");
    if (entry.kind !== "file" || !IS_TEXT.test(file) || NOT_A_NOTE.test(file)) continue;
    const text = await readFile(join(start, entry.path), "utf-8");
    if (text.trim() === "") continue;
    if (MEMORY_FACT.test(file)) holds.facts += 1;
    else if (KNOWLEDGE_PAGE.test(file)) holds.pages += 1;
    else if (DECISIONS.test(file)) holds.decisions += decisionsIn(file, text);
    else holds.notes += 1;
  }
  const isInstall = lstatSync(join(start, SIDE_COMMON, INSTANCE_FILE), { throwIfNoEntry: false }) !== undefined;
  if (isInstall && holds.facts + holds.pages === 0 && configuration.noFacts !== true) {
    throw new BenchmarkError(
      `The start of configuration "${configuration.name}" cannot be used: ${start} is an install of Duncan with no fact in memory and no knowledge page, so a round would measure its weight without its content. ` +
        "Give it what the other side knows, or set noFacts: true in the configuration when this is meant.",
    );
  }
  return holds;
}

/** Copy a side into a fresh run directory: what every run gets, then the task's own files over it. */
export async function laySide(start: string, taskId: string, runDir: string): Promise<void> {
  for (const part of [join(start, SIDE_COMMON), join(start, SIDE_TASKS, taskId)]) {
    if (!isFolder(part)) continue;
    await cp(part, runDir, { recursive: true, verbatimSymlinks: true, filter: (source) => !relative(part, source).split(sep).includes(GIT_ENTRY) });
  }
  // The host reads this file beside the run's settings, so a person's own rules in it would widen what the run may do.
  await rm(join(runDir, ".claude", "settings.local.json"), { force: true });
}

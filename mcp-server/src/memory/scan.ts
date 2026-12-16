/**
 * What needs compacting in one workspace's memory, and whether a run is due. Read-only and free: it
 * starts no model, so the session-start hook and the night's plan can both ask it.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import { detectStale, type DecayCandidate, type StaleItem } from "../self-improving/decay.js";
import { flagSimilar, type Comparable } from "../self-improving/similarity.js";
import { tokenize } from "../self-improving/tokenize.js";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance.js";
import { placesOf } from "../config-root.js";
import { CORE_FILE, likeness, sheetOf } from "../rules/sheet.js";
import { REMINDER_USE_LOG } from "./reminder.js";

export const INDEX_FILE = "MEMORY.md";
export { CORE_FILE } from "../rules/sheet.js";
export const ARCHIVE_DIR = "_archive";
export const MAP_FILE = "MAP.json";

export const INDEX_LIMIT = 20_000;
export const INDEX_LINE_LIMIT = 300;
export const FILE_LIMIT = 12_000;

export const DUE_NEW_MEMORIES = 10;
export const DUE_DAYS = 7;
/** A night this recent means the night shift is installed, so a session need not be told. */
const NIGHT_ACTIVE_DAYS = 2;
const CLUSTER_SCORE = 0.3;
const DAY_MS = 86_400_000;

export interface CompactionRun {
  date: string;
  absorbed: number;
  written: number;
  /** The memory files that existed when the run ended; anything else counts as new. */
  known: string[];
  /** A fingerprint per kept file when the run ended; runs from before this field have none. */
  fingerprints?: Record<string, string>;
  report?: string;
}

export interface ArchiveMap {
  date?: string;
  absorbed?: Record<string, string>;
  retired?: Record<string, string>;
  renamed?: Record<string, string>;
  runs?: CompactionRun[];
  /** The day uses were last counted without a compaction run (memory-fold). */
  lastFold?: string;
}

export interface MemoryDocument {
  frontmatter: Record<string, unknown> | null;
  body: string;
  /** Why the frontmatter cannot be read, when it cannot. */
  problem?: string;
  /** Fields a file written by the loop may lack, and a topic must have. */
  missing: string[];
  doubled: boolean;
}

export interface MemoryScan {
  workspace: string;
  memoryDir: string;
  files: number;
  characters: number;
  budget: {
    index: { characters: number; limit: number };
    overBudget: boolean;
  };
  /** The rules always present, which every session carries whole, and those of this workspace that a check or a moment could hold. */
  always: AlwaysFigures;
  clusters: { files: string[]; score: number }[];
  stale: DecayCandidate[];
  frontmatter: { broken: { file: string; problem: string }[]; doubled: string[] };
  oversized: { files: { file: string; characters: number }[]; indexLines: { file: string; characters: number }[] };
  lastRun: string | null;
  daysSinceLastRun: number | null;
  newSinceLastRun: string[];
  /** Kept files the last run knew whose rules differ from what it recorded. */
  changedSinceLastRun: string[];
  /** Reminders said since the last run, not yet in the use counts. */
  unfoldedUses: number;
  due: boolean;
  dueReasons: string[];
}

const BLOCK = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

export function metadataOf(frontmatter: Record<string, unknown> | null): Record<string, unknown> {
  return asRecord(frontmatter?.metadata) ?? {};
}

export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

const COUNTING_FIELD = /^(use-count|last-used):/;

/** What a file held, short, with the use count and last-used fields left out so counting uses never changes it. The only place that decides what is left out. */
export function fingerprintOf(text: string): string {
  const match = BLOCK.exec(text);
  const kept = match === null ? text : `${match[1].split(/\r?\n/).filter((line) => !COUNTING_FIELD.test(line)).join("\n")}\n${text.slice(match[0].length)}`;
  return createHash("sha256").update(kept).digest("hex").slice(0, 12);
}

/** The fingerprint of each named file in a memory folder. */
export function fingerprintsOf(memoryDir: string, names: string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, fingerprintOf(readFileSync(join(memoryDir, name), "utf-8"))]));
}

/** Split a memory file, naming what is wrong with its frontmatter instead of throwing. */
export function readDocument(text: string): MemoryDocument {
  const match = BLOCK.exec(text);
  if (match === null) return { frontmatter: null, body: text, problem: "no frontmatter", missing: [], doubled: false };
  const body = text.slice(match[0].length);
  const second = BLOCK.exec(body.trimStart());
  const doubled = second !== null && /^[\w-]+:/m.test(second[1]);
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1]);
  } catch {
    return { frontmatter: null, body, problem: "frontmatter is not valid YAML", missing: [], doubled };
  }
  const frontmatter = asRecord(parsed);
  if (frontmatter === null) return { frontmatter: null, body, problem: "frontmatter is not a mapping", missing: [], doubled };
  const missing = ["name", "description"].filter((field) => typeof frontmatter[field] !== "string" || frontmatter[field] === "");
  return { frontmatter, body, missing, doubled };
}

/** The memory files of a folder: not the index, the core rules or anything in a subfolder. */
export function memoryFileNames(memoryDir: string): string[] {
  let entries;
  try {
    entries = readdirSync(memoryDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== INDEX_FILE && entry.name !== CORE_FILE)
    .map((entry) => entry.name)
    .sort();
}

export function readArchiveMap(memoryDir: string): ArchiveMap {
  try {
    return (asRecord(JSON.parse(readFileSync(join(memoryDir, ARCHIVE_DIR, MAP_FILE), "utf-8"))) ?? {}) as ArchiveMap;
  } catch {
    return {};
  }
}

/** The use log's lines for one memory folder, by their place in the log. */
export function readUseLog(rootDir: string, memoryDir: string): { index: number; path: string; date: string }[] {
  let text: string;
  try {
    text = readFileSync(join(rootDir, REMINDER_USE_LOG), "utf-8");
  } catch {
    return [];
  }
  const prefix = `${relative(rootDir, memoryDir).split("\\").join("/")}/`;
  const entries: { index: number; path: string; date: string }[] = [];
  text.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    try {
      const entry = asRecord(JSON.parse(line));
      const path = entry?.path;
      const date = entry?.date;
      if (typeof path === "string" && typeof date === "string" && path.startsWith(prefix)) entries.push({ index, path: path.slice(prefix.length), date });
    } catch {
      // A torn line is not a use.
    }
  });
  return entries;
}

function clustersOf(entries: Comparable[]): { files: string[]; score: number }[] {
  const parent = new Map(entries.map((entry) => [entry.name, entry.name]));
  const find = (name: string): string => {
    let current = name;
    while (parent.get(current) !== current) current = parent.get(current) as string;
    return current;
  };
  const best = new Map<string, number>();
  for (const entry of entries) {
    const others = entries.filter((other) => other.name > entry.name);
    for (const match of flagSimilar(entry, others, { threshold: CLUSTER_SCORE })) {
      parent.set(find(match.entry.name), find(entry.name));
      best.set(entry.name, Math.max(best.get(entry.name) ?? 0, match.score));
      best.set(match.entry.name, Math.max(best.get(match.entry.name) ?? 0, match.score));
    }
  }
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    const root = find(entry.name);
    groups.set(root, [...(groups.get(root) ?? []), entry.name]);
  }
  return [...groups.values()]
    .filter((files) => files.length > 1)
    .map((files) => ({ files, score: Math.round(Math.max(...files.map((file) => best.get(file) ?? 0)) * 100) / 100 }))
    .sort((a, b) => b.score - a.score || a.files[0].localeCompare(b.files[0]));
}

export interface AlwaysCandidate {
  line: string;
  /** The rule's file, or the workspace's file of core rules, from the root. */
  file: string;
  /** The level that could hold it in place of every session. */
  could: "checked" | "moment";
  why: string;
}

export interface AlwaysFigures {
  rules: number;
  /** What the sheet takes in every session. */
  characters: number;
  candidates: AlwaysCandidate[];
}

/** Programs a check reads a command of, by their name as a whole word. */
const PROGRAMS = ["git", "gh", "npm", "npx", "pnpm", "yarn", "node", "jest", "vitest", "karma", "tsc", "eslint", "prettier", "ng", "nest", "docker", "kubectl", "curl", "rm", "mv", "sed", "psql", "python", "pip", "make", "ssh", "heavy-run", "tests-for"];
/** Steps of the workflow, by the command that takes them. */
const WORKFLOW_STEPS = ["create-spec", "create-plan", "plan-review", "next-tasks", "claim-task", "update-status", "complete", "checkpoint", "wrap-up", "apply-proposal", "release-build"];
const FILE_KIND = /(?:^|[\s`(*])(?:\*|[\w-]+)?\.(md|ts|tsx|js|mjs|cjs|scss|css|html|json|ya?ml|py|sh|sql)\b/;

const wordIn = (line: string, word: string): boolean => new RegExp(`(?<![\\w-])${word.replace(/[-]/g, "\\-")}(?![\\w-])`).test(line);

/** A level a line could have, as far as code can see it. */
export type LevelSeen = Pick<AlwaysCandidate, "could" | "why">;

/** What can be seen of a line alone, without a model: a command named, a kind of file or a step of the workflow. */
export function levelSeenIn(line: string): LevelSeen | undefined {
  const program = PROGRAMS.find((name) => wordIn(line, name));
  if (program !== undefined) return { could: "checked", why: `it names the command ${program}, which a check can read, or a moment can say it at` };
  const kind = FILE_KIND.exec(line)?.[1];
  if (kind !== undefined) return { could: "moment", why: `it names a kind of file, .${kind}, at which it can be said` };
  const step = WORKFLOW_STEPS.find((name) => wordIn(line, name));
  if (step !== undefined) return { could: "moment", why: `it names a step of the workflow, ${step}, at which it can be said` };
  return undefined;
}

/** The same, or a topic that has a trigger already. */
function candidateOf(line: string, triggered: { name: string; rule: string }[], heading: string): LevelSeen | undefined {
  const seen = levelSeenIn(line);
  if (seen !== undefined) return seen;
  const headingWords = heading.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const topic = triggered.find((entry) => likeness(line, entry.rule) >= 0.5 || headingWords.some((word) => word.length > 2 && entry.name.split(/[_-]/).includes(word)));
  if (topic !== undefined) return { could: "moment", why: `its topic, ${topic.name}, carries a trigger already` };
  return undefined;
}

/** The topics of a memory folder that carry a trigger, with their rule line. */
function triggeredTopics(memoryDir: string, names: string[]): { name: string; rule: string }[] {
  return names.flatMap((name) => {
    const frontmatter = readDocument(readFileSync(join(memoryDir, name), "utf-8")).frontmatter;
    const metadata = metadataOf(frontmatter);
    if (metadata.triggers === undefined && frontmatter?.triggers === undefined) return [];
    const rule = metadata.rule ?? frontmatter?.rule;
    return [{ name: name.replace(/\.md$/, ""), rule: typeof rule === "string" ? rule : "" }];
  });
}

function alwaysFigures(instance: LoadedInstance, workspace: LoadedWorkspace, memoryDir: string, names: string[]): AlwaysFigures {
  const places = placesOf(instance);
  const sheet = sheetOf(places);
  const triggered = triggeredTopics(memoryDir, names);
  const candidates: AlwaysCandidate[] = [];
  const place = sheet.places.find((entry) => entry.place === workspace.name);
  const coreText = existsSync(join(memoryDir, CORE_FILE)) ? readFileSync(join(memoryDir, CORE_FILE), "utf-8") : "";
  let heading = "";
  const headingOf = new Map<string, string>();
  for (const line of coreText.split("\n")) {
    if (line.startsWith("#")) heading = line.replace(/^#+\s*/, "");
    else if (line.trim() !== "") headingOf.set(line, heading);
  }
  for (const [index, line] of (place?.lines ?? []).entries()) {
    if (line.startsWith("#")) continue;
    const found = candidateOf(line, triggered, headingOf.get(line) ?? "");
    if (found !== undefined) candidates.push({ line, file: place?.sources[index] ?? "", ...found });
  }
  return { rules: sheet.count, characters: sheet.text.length, candidates };
}

/** Without recorded fingerprints (an older run), a file touched after the run's day ended counts as changed. */
function changedFiles(memoryDir: string, names: string[], known: string[], run: CompactionRun, runTime: number): string[] {
  const recorded = run.fingerprints;
  return names.filter((name) => {
    if (!known.includes(name)) return false;
    if (recorded !== undefined) return recorded[name] !== undefined && recorded[name] !== fingerprintOf(readFileSync(join(memoryDir, name), "utf-8"));
    return !Number.isNaN(runTime) && statSync(join(memoryDir, name)).mtimeMs >= runTime + DAY_MS;
  });
}

const isoDate = (now: Date): string => now.toISOString().slice(0, 10);

/** Read one workspace's memory and say what a run would have to do. Writes nothing. */
export function scanMemory(instance: LoadedInstance, workspace: LoadedWorkspace, now: Date): MemoryScan {
  const memoryDir = join(workspace.personalDir, "memory");
  const names = memoryFileNames(memoryDir);
  const uses = readUseLog(instance.rootDir, memoryDir);
  const used = new Set(uses.map((use) => use.path));

  const comparable: Comparable[] = [];
  const staleItems: StaleItem[] = [];
  const broken: { file: string; problem: string }[] = [];
  const doubled: string[] = [];
  const oversizedFiles: { file: string; characters: number }[] = [];
  let characters = 0;
  for (const name of names) {
    const text = readFileSync(join(memoryDir, name), "utf-8");
    characters += text.length;
    if (text.length > FILE_LIMIT) oversizedFiles.push({ file: name, characters: text.length });
    const document = readDocument(text);
    if (document.problem !== undefined) broken.push({ file: name, problem: document.problem });
    if (document.doubled) doubled.push(name);
    const frontmatter = document.frontmatter;
    const description = typeof frontmatter?.description === "string" ? frontmatter.description : "";
    const key = frontmatter?.["dedup-key"] ?? metadataOf(frontmatter)["dedup-key"];
    comparable.push({
      name,
      // A rule's key says what it is about; two facts about one project are not therefore duplicates.
      dedupKey: typeof key === "string" && key.startsWith("feedback") ? key : name,
      description,
      keywords: tokenize(`${name.replace(/\.md$/, "").replace(/[_-]+/g, " ")} ${description}`),
    });
    staleItems.push({
      path: name,
      ...(typeof frontmatter?.added === "string" ? { added: frontmatter.added } : {}),
      ...(typeof frontmatter?.["last-used"] === "string" ? { lastUsed: frontmatter["last-used"] } : {}),
      useCount: typeof frontmatter?.["use-count"] === "number" ? frontmatter["use-count"] : 0,
      provisional: frontmatter?.provisional === true,
    });
  }

  const indexPath = join(memoryDir, INDEX_FILE);
  const index = existsSync(indexPath) ? readFileSync(indexPath, "utf-8") : "";
  const indexLines = index
    .split("\n")
    .filter((line) => line.length > INDEX_LINE_LIMIT)
    .map((line) => ({ file: /\]\(([^)]+)\)/.exec(line)?.[1] ?? line.slice(0, 40), characters: line.length }));

  const overBudget = index.length > INDEX_LIMIT;

  const map = readArchiveMap(memoryDir);
  const lastEntry = map.runs?.at(-1);
  const lastRun = lastEntry?.date ?? map.date ?? null;
  const known = lastEntry?.known;
  const newSinceLastRun = known !== undefined ? names.filter((name) => !known.includes(name)) : lastRun === null ? names : [];
  const lastTime = lastRun === null ? Number.NaN : Date.parse(lastRun);
  const daysSinceLastRun = Number.isNaN(lastTime) ? null : Math.floor((Date.parse(isoDate(now)) - lastTime) / DAY_MS);

  const changedSinceLastRun = known === undefined || lastEntry === undefined ? [] : changedFiles(memoryDir, names, known, lastEntry, lastTime);

  const dueReasons: string[] = [];
  if (newSinceLastRun.length >= DUE_NEW_MEMORIES) {
    dueReasons.push(`${newSinceLastRun.length} new memories`);
  } else if (daysSinceLastRun !== null && daysSinceLastRun >= DUE_DAYS) {
    const work: string[] = [];
    if (newSinceLastRun.length > 0) work.push(`${newSinceLastRun.length} new`);
    if (changedSinceLastRun.length > 0) work.push(`${changedSinceLastRun.length} changed`);
    if (overBudget) work.push("over budget");
    if (work.length > 0) dueReasons.push(`${daysSinceLastRun} days since the last run, ${work.join(", ")}`);
  }

  return {
    workspace: workspace.name,
    memoryDir,
    files: names.length,
    characters,
    budget: {
      index: { characters: index.length, limit: INDEX_LIMIT },
      overBudget,
    },
    always: alwaysFigures(instance, workspace, memoryDir, names),
    clusters: clustersOf(comparable),
    // A rule that was said since the last run is in use, whatever its count says yet.
    stale: detectStale(staleItems, { now: isoDate(now) }).filter((candidate) => !used.has(candidate.path)),
    frontmatter: { broken, doubled },
    oversized: { files: oversizedFiles, indexLines },
    lastRun,
    daysSinceLastRun,
    newSinceLastRun,
    changedSinceLastRun,
    unfoldedUses: uses.length,
    due: dueReasons.length > 0,
    dueReasons,
  };
}

/** Whether a real night (not a dry run) has left a plan recently. */
export function nightRanRecently(nightsDir: string, now: Date): boolean {
  let names: string[];
  try {
    names = readdirSync(nightsDir);
  } catch {
    return false;
  }
  return names.some((name) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(name)) return false;
    const age = (Date.parse(isoDate(now)) - Date.parse(name)) / DAY_MS;
    if (Number.isNaN(age) || age > NIGHT_ACTIVE_DAYS) return false;
    try {
      return statSync(join(nightsDir, name, "plan.json")).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * The one line a session start says when a workspace is due, or "". No hook or schedule starts a model
 * from this: with a night shift running it stays silent, since the night will take it.
 */
export function compactionDueLine(instance: LoadedInstance, nightsDir: string, now: Date): string {
  if (nightRanRecently(nightsDir, now)) return "";
  const due = instance.workspaces
    .map((workspace) => scanMemory(instance, workspace, now))
    .filter((scan) => scan.due)
    .map((scan) => `${scan.workspace} (${scan.dueReasons.join("; ")})`);
  return due.length === 0 ? "" : `Memory compaction is due in ${due.join(", ")}. Say /compact-memory to run it; nothing starts by itself.`;
}

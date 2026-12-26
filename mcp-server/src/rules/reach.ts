import { lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { CODEBASES_FOLDER } from "../config-root.js";
import { shellQuote } from "../heavy/shell.js";
import { HOST_SETTINGS_FILE } from "../self-improving/host-folders.js";
import { askGit, isThere, realOf, textAt } from "./repository.js";
import { SHEET_FILE } from "./sheet.js";
import { writePlain } from "../utils/plain-write.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The pointers: what leads a session started in a folder below the root to the rules. One file runs the
 * root's hooks with the root told to them; the other says in its own words that a session starts at the
 * root and which two files to read. Both are the person's own files there, which git is told to leave
 * out by a list it never sends, and neither holds a rule.
 */

/** Why a folder is given no pointers, in words for the agent and the person. */
export class PointersRefusal extends Error {}

export interface PointersChange {
  folder: string;
  /** The files written or taken away, from the folder; none when nothing had to change. */
  changed: string[];
}

const INSTRUCTIONS_FILE = "CLAUDE.local.md";
const LOCAL_SETTINGS_FILE = ".claude/settings.local.json";
/** The file every assistant reads at the root. */
const NEUTRAL_FILE = "AGENTS.md";

const BLOCK_START = "<!-- Duncan's pointer to its root, made by Duncan. Write lines of your own outside it. -->";
const BLOCK_END = "<!-- The end of Duncan's pointer. -->";
const HOOKS_FOLDER = "/.claude/hooks/";
const START_HOOK = `${HOOKS_FOLDER}load-memory.sh`;
/** How each hook of the pointers begins, and how they are told from the person's own. */
const TOLD_THE_ROOT = "export CLAUDE_PROJECT_DIR=";
const IGNORE_HEADING = "# Duncan's pointers to its root, for this machine alone";

interface Hook {
  command?: unknown;
}
interface HookGroup {
  hooks?: Hook[];
}
type HooksByEvent = Record<string, HookGroup[]>;

const blockFor = (rootDir: string): string =>
  [
    BLOCK_START,
    "# A session of Duncan starts at its root",
    "",
    `The root is ${rootDir}. A session that was started there passes over this file.`,
    "",
    "A session that was started in this folder is in the wrong place. Before any work, tell the person so, and that a new session started at the root has what Duncan knows and can do:",
    "",
    `    cd ${shellQuote(rootDir)}`,
    "",
    "If the person goes on here all the same, read these two files first and act on them. Every path and every command they name is read from the root:",
    "",
    `- ${join(rootDir, NEUTRAL_FILE)}: how Duncan works`,
    `- ${join(rootDir, SHEET_FILE)}: the rules always present`,
    BLOCK_END,
  ].join("\n");

const withoutBlock = (text: string): string => {
  const start = text.indexOf(BLOCK_START);
  const end = text.indexOf(BLOCK_END, start);
  if (start === -1 || end === -1) return text;
  return text.slice(0, start) + text.slice(end + BLOCK_END.length).replace(/^\n{1,2}/, "");
};

function withBlock(text: string, block: string): string {
  const own = withoutBlock(text);
  return own === "" ? `${block}\n` : `${block}\n\n${own}`;
}

const isPointerHook = ({ command }: Hook): boolean => typeof command === "string" && command.startsWith(TOLD_THE_ROOT) && command.includes(HOOKS_FOLDER);
const isRootHook = ({ command }: Hook): boolean => typeof command === "string" && command.includes(HOOKS_FOLDER);

/** Each group with the hooks a question keeps, and none that it leaves empty. */
function keepHooks(hooks: HooksByEvent, isKept: (hook: Hook) => boolean): HooksByEvent {
  const kept = Object.entries(hooks).map(([event, groups]): [string, HookGroup[]] => [
    event,
    groups.flatMap((group) => {
      const own = (group.hooks ?? []).filter(isKept);
      return own.length === 0 && (group.hooks ?? []).length > 0 ? [] : [{ ...group, hooks: own }];
    }),
  ]);
  return Object.fromEntries(kept.filter(([event, groups]) => groups.length > 0 || hooks[event].length === 0));
}

/** The hooks a settings file runs, or a fault when they cannot be read as such. */
function hooksOf(text: string | undefined): { settings: Record<string, unknown>; hooks: HooksByEvent } | { fault: string } {
  if (text === undefined || text.trim() === "") return { settings: {}, hooks: {} };
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { fault: "is not valid JSON" };
  }
  const hooks = settings?.hooks ?? {};
  const isList = (groups: unknown): boolean => Array.isArray(groups) && groups.every((group: HookGroup | null) => Array.isArray(group?.hooks));
  if (typeof settings !== "object" || settings === null || typeof hooks !== "object" || !Object.values(hooks).every(isList)) return { fault: "holds hooks in a form that is not the host's" };
  return { settings, hooks: hooks as HooksByEvent };
}

/** The start's hook run once more and first, for the word on where a session belongs and the sheet, which the host does not load there. */
function withBelow(hooks: HooksByEvent): HooksByEvent {
  const start = (hooks.SessionStart ?? []).flatMap((group) => group.hooks ?? []).find((hook) => (hook.command as string).includes(START_HOOK));
  if (start === undefined) return hooks;
  return { ...hooks, SessionStart: [{ hooks: [{ ...start, command: `${start.command as string} below` }] }, ...hooks.SessionStart] };
}

/** The hooks the root's settings run, each told the root, since the host tells it the folder the session was started in. */
function pointerHooks(rootDir: string): HooksByEvent {
  const read = hooksOf(textAt(join(rootDir, HOST_SETTINGS_FILE)));
  if ("fault" in read) return {};
  const told = (hook: Hook): Hook => ({ ...hook, command: `${TOLD_THE_ROOT}${shellQuote(rootDir)}; ${hook.command as string}` });
  return Object.fromEntries(Object.entries(withBelow(keepHooks(read.hooks, isRootHook))).map(([event, groups]) => [event, groups.map((group) => ({ ...group, hooks: group.hooks?.map(told) }))]));
}

/** A root of Duncan's own, such as a checkout of the product, starts hooks of its own, and two guards would judge one step. */
function isRootItself(folder: string): boolean {
  const read = hooksOf(textAt(join(folder, HOST_SETTINGS_FILE)));
  return !("fault" in read) && JSON.stringify(read.hooks).includes(START_HOOK);
}

/** The settings with these pointers in place of the ones there, in the file's own indentation; undefined when nothing is left in it. */
function settingsWith(folder: string, pointers: HooksByEvent): string | undefined {
  const text = textAt(join(folder, LOCAL_SETTINGS_FILE));
  if (Object.keys(pointers).length === 0 && text?.includes(TOLD_THE_ROOT) !== true) return text;
  const read = hooksOf(text);
  if ("fault" in read) throw new PointersRefusal(`${join(folder, LOCAL_SETTINGS_FILE)} ${read.fault}, so nothing is written there. Mend it or move it away.`);
  const own = keepHooks(read.hooks, (hook) => !isPointerHook(hook));
  const hooks = { ...own };
  for (const [event, groups] of Object.entries(pointers)) hooks[event] = [...(hooks[event] ?? []), ...groups];
  const settings: Record<string, unknown> = { ...read.settings, hooks };
  if (Object.keys(hooks).length === 0) delete settings.hooks;
  if (Object.keys(settings).length === 0) return undefined;
  const indentation = /^[ \t]+/m.exec(text ?? "")?.[0] ?? "  ";
  return `${JSON.stringify(settings, null, indentation)}${text?.endsWith("\n") === false ? "" : "\n"}`;
}

/** What each file of the folder is to hold, undefined for one that goes; only those that hold something else now. */
function changesFor(folder: string, rootDir: string, isLaid: boolean): Map<string, string | undefined> {
  const instructions = textAt(join(folder, INSTRUCTIONS_FILE)) ?? "";
  const own = withoutBlock(instructions);
  const wanted: [string, string | undefined][] = [
    [LOCAL_SETTINGS_FILE, settingsWith(folder, isLaid && !isRootItself(folder) ? pointerHooks(rootDir) : {})],
    [INSTRUCTIONS_FILE, isLaid ? withBlock(instructions, blockFor(rootDir)) : own === "" ? undefined : own],
  ];
  return new Map(wanted.filter(([file, text]) => text !== textAt(join(folder, file))));
}

function checkPlace(folder: string, rootDir: string): void {
  if (!isThere(folder)) throw new PointersRefusal(`${folder} is not there.`);
  if (!realOf(folder).startsWith(`${realOf(rootDir)}${sep}`)) throw new PointersRefusal(`${folder} does not lie below the root ${rootDir}, so it is given no pointer to it.`);
}

/** Writing to a link, or to a file others have, would reach further than the folder on this machine. */
function checkFiles(folder: string, files: string[]): void {
  for (const file of files) {
    const behind = [join(folder, file), ...(dirname(file) === "." ? [] : [join(folder, dirname(file))])];
    const link = behind.find((path) => lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true);
    if (link !== undefined) throw new PointersRefusal(`${link} is a link, so what is written there would land elsewhere. Nothing is written.`);
  }
  const tracked = askGit(folder, "ls-files", "--", ...files);
  if (tracked !== undefined && tracked !== "") throw new PointersRefusal(`${folder} has ${tracked.split("\n").join(" and ")} tracked by its repository, so others would get what is written there. Nothing is written.`);
}

/** The list of ignored files that git never sends, and how it names a file of the folder; undefined where git is not. */
function ignoreList(folder: string): { path: string; lineOf: (file: string) => string } | undefined {
  const top = askGit(folder, "rev-parse", "--show-toplevel");
  const list = askGit(folder, "rev-parse", "--git-path", "info/exclude");
  if (top === undefined || top === "" || list === undefined) return undefined;
  return { path: resolve(folder, list), lineOf: (file) => `/${relative(realOf(top), join(realOf(folder), file))}` };
}

function keepOutOfGit(folder: string, files: string[]): void {
  const list = ignoreList(folder);
  if (list === undefined) return;
  // Asked without the list for the whole machine, which another program may change.
  const seen = files.filter((file) => askGit(folder, "-c", "core.excludesFile=/dev/null", "check-ignore", "-q", "--", file) === undefined);
  if (seen.length === 0) return;
  const text = textAt(list.path) ?? "";
  const before = text === "" || text.endsWith("\n") ? text : `${text}\n`;
  mkdirSync(dirname(list.path), { recursive: true });
  writePlain(list.path, `${before}${text.includes(IGNORE_HEADING) ? "" : `${IGNORE_HEADING}\n`}${seen.map((file) => `${list.lineOf(file)}\n`).join("")}`);
}

/** Take the lines out again, unless another worktree of the repository, which shares the list, still has pointers. */
function giveBackToGit(folder: string): void {
  const list = ignoreList(folder);
  const text = list === undefined ? undefined : textAt(list.path);
  if (list === undefined || text === undefined || !text.includes(IGNORE_HEADING)) return;
  const worktrees = (askGit(folder, "worktree", "list", "--porcelain") ?? "").split("\n").filter((line) => line.startsWith("worktree ")).map((line) => line.slice("worktree ".length));
  if (worktrees.some((worktree) => textAt(join(worktree, INSTRUCTIONS_FILE))?.includes(BLOCK_START))) return;
  const own = [IGNORE_HEADING, ...[INSTRUCTIONS_FILE, LOCAL_SETTINGS_FILE].map(list.lineOf)];
  writePlain(list.path, text.split("\n").filter((line) => !own.includes(line)).join("\n"));
}

function write(folder: string, changes: Map<string, string | undefined>): void {
  for (const [file, text] of changes) {
    const path = join(folder, file);
    if (text !== undefined) {
      mkdirSync(dirname(path), { recursive: true });
      writePlain(path, text);
      continue;
    }
    rmSync(path);
    try {
      if (dirname(file) !== ".") rmdirSync(dirname(path));
    } catch {
      // The person has other files there.
    }
  }
}

/** Give a folder below the root its pointers, or say with dryRun which files that would change; a PointersRefusal where it cannot have them. */
export function layPointers(folder: string, rootDir: string, options: { dryRun?: boolean } = {}): PointersChange {
  checkPlace(folder, rootDir);
  const changes = changesFor(folder, rootDir, true);
  const changed = [...changes.keys()];
  if (changed.length > 0) checkFiles(folder, changed);
  if (options.dryRun === true) return { folder, changed };
  // Told to git first, so that it never sees them.
  keepOutOfGit(folder, isRootItself(folder) ? [INSTRUCTIONS_FILE] : [INSTRUCTIONS_FILE, LOCAL_SETTINGS_FILE]);
  write(folder, changes);
  return { folder, changed };
}

/** Take the pointers out of a folder; what the person has in the files stays. */
export function takePointersAway(folder: string, rootDir: string): PointersChange {
  checkPlace(folder, rootDir);
  const changes = changesFor(folder, rootDir, false);
  write(folder, changes);
  giveBackToGit(folder);
  return { folder, changed: [...changes.keys()] };
}

/** The folders in a folder, a link to one among them. */
function foldersIn(folder: string): string[] {
  try {
    return readdirSync(folder)
      .filter((name) => !name.startsWith(".") && name !== "node_modules")
      .map((name) => join(folder, name))
      .filter((path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true);
  } catch {
    return [];
  }
}

/** The worktrees a repository's own folder of git lists, wherever they lie. */
function worktreesOf(repository: string): string[] {
  const listed = join(repository, ".git", "worktrees");
  try {
    return readdirSync(listed).map((name) => dirname(resolve(listed, name, readInstallText(join(listed, name, "gitdir")).trim())));
  } catch {
    return [];
  }
}

/** Every repository in the codebases folder or one folder further down, and every worktree of theirs that lies below it, each once. It runs no git, since a session's start asks. */
export function codebasesOf(rootDir: string): string[] {
  const codebases = join(rootDir, CODEBASES_FOLDER);
  const isRepository = (folder: string): boolean => isThere(join(folder, ".git"));
  const repositories = foldersIn(codebases).flatMap((folder) => (isRepository(folder) ? [folder] : foldersIn(folder).filter(isRepository)));
  const worktrees = repositories.flatMap(worktreesOf).filter((folder) => isRepository(folder) && realOf(folder).startsWith(`${realOf(codebases)}${sep}`));
  const byRealFolder = new Map([...repositories, ...worktrees].reverse().map((folder) => [realOf(folder), folder]));
  return [...byRealFolder.values()].sort();
}

export interface PointersOfCodebases {
  /** The codebases that have the pointers, or would with dryRun, from the root. */
  folders: string[];
  /** The files written, or with dryRun those that would be, from the root. */
  changed: string[];
  /** The codebases that could not be given them, and why. */
  refused: { folder: string; why: string }[];
}

/** The files that changed, or why the codebase cannot have its pointers; with onlyBehind one whose files are right is left without asking git. */
function givePointers(rootDir: string, codebase: string, options: { dryRun?: boolean; onlyBehind?: boolean }): { changed: string[]; refused?: string } {
  try {
    if (options.onlyBehind === true && changesFor(codebase, rootDir, true).size === 0) return { changed: [] };
    return { changed: layPointers(codebase, rootDir, options).changed };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { changed: [], refused: error instanceof PointersRefusal || code === undefined ? (error as Error).message : `its files cannot be written from here (${code}).` };
  }
}

/** Give every codebase its pointers; one that cannot have them is named and stops none of the others. */
export function layPointersInCodebases(rootDir: string, options: { dryRun?: boolean; onlyBehind?: boolean } = {}): PointersOfCodebases {
  const answer: PointersOfCodebases = { folders: [], changed: [], refused: [] };
  for (const codebase of codebasesOf(rootDir)) {
    const folder = relative(rootDir, codebase);
    const { changed, refused } = givePointers(rootDir, codebase, options);
    if (refused !== undefined) answer.refused.push({ folder, why: refused });
    else if (changed.length > 0 || options.onlyBehind !== true) {
      answer.folders.push(folder);
      answer.changed.push(...changed.map((file) => join(folder, file)));
    }
  }
  return answer;
}

export interface CodebaseReached {
  /** The codebase, from the root. */
  folder: string;
  hasPointers: boolean;
  /** Why not, when it has none or they are not as Duncan writes them. */
  why?: string;
}

/** Each codebase looked at now, with whether its pointers are there and as they should be. */
export function codebasesReached(rootDir: string): CodebaseReached[] {
  return codebasesOf(rootDir).map((codebase) => {
    const { changed, refused } = givePointers(rootDir, codebase, { dryRun: true });
    if (refused !== undefined) return { folder: relative(rootDir, codebase), hasPointers: false, why: refused };
    if (changed.length === 0) return { folder: relative(rootDir, codebase), hasPointers: true };
    return { folder: relative(rootDir, codebase), hasPointers: false, why: `${changed.join(" and ")} ${changed.length === 1 ? "is" : "are"} not there or not as Duncan writes ${changed.length === 1 ? "it" : "them"}; the next start of a session at the root mends that.` };
  });
}

/** A line for each codebase that could not be given its pointers. */
export const refusedLines = ({ refused }: PointersOfCodebases): string[] => refused.map(({ folder, why }) => `The codebase ${folder} could not be given the way to the rules, so a session started there by mistake has none of them: ${why}`);

/** What a session's start does and says: the codebases that came since, or whose pointers are no longer right, are given them. */
export function pointersAtStart(rootDir: string): string[] {
  const given = layPointersInCodebases(rootDir, { onlyBehind: true });
  const said = given.folders.length === 0 ? [] : [`Given the way to the rules at this start, for a session started there by mistake: ${given.folders.join(", ")}.`];
  return [...said, ...refusedLines(given)];
}

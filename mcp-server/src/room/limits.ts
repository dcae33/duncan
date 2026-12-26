import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { workspaceFolders } from "../workspaces/folders.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The size the three files of a project with the page may have. A project has the page when its folder
 * holds now.md; one without it is not looked at. The hook before a save, the look after a shell step,
 * the start of a session and complete all ask here.
 */

export const PAGE_FILE = "now.md";
export const LIMITED_NAMES = ["now.md", "todos.md", "summary.md"] as const;
export type LimitedName = (typeof LIMITED_NAMES)[number];

const DEFAULT_CHARACTERS: Record<LimitedName, number> = { "now.md": 6000, "todos.md": 12000, "summary.md": 20000 };
const DEFAULT_OPEN_ITEMS = 50;
/** A project can raise none of its limits above this many times the usual one. */
const MOST_TIMES = 2;

export interface LimitedFile {
  name: LimitedName;
  path: string;
  projectDir: string;
  project: string;
  characters: number;
  openItems?: number;
}

export interface Size {
  characters: number;
  openItems: number;
}

/** As a person counts: an accented letter, an emoji and a line end of two signs are one each. */
export function charactersOf(text: string): number {
  const plain = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").normalize("NFC");
  return plain.length - (plain.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
}

const OPEN_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\[ \]/;
const FENCE = /^\s*(?:`{3,}(?!.*`)|~~~)/;

export function openItemsOf(text: string): number {
  let isFenced = false;
  let count = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (FENCE.test(line)) isFenced = !isFenced;
    else if (!isFenced && OPEN_ITEM.test(line)) count += 1;
  }
  return count;
}

export const sizeOf = (text: string): Size => ({ characters: charactersOf(text), openItems: openItemsOf(text) });

export function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return resolve(folder);
  }
}

/** A name or path as it is compared: Windows takes no notice of the case of letters. */
const compared = (path: string): string => (process.platform === "win32" ? path.toLowerCase() : path);

export function isProjectsFolder(folder: string, rootDir: string): boolean {
  const isSame = (one: string, other: string): boolean => compared(one) === compared(other);
  return workspaceFolders(rootDir).some(({ dir, legacy }) =>
    legacy ? isSame(basename(folder), "projects") && isSame(dirname(dirname(folder)), join(realFolder(rootDir), "domains")) : isSame(folder, join(realFolder(dir), "projects")),
  );
}

/** The limits of a project: the usual ones, or those its state/meta.yaml names under `limits`. */
function limitsOf(projectDir: string, name: LimitedName): { characters: number; openItems?: number } {
  let own: Record<string, unknown> = {};
  try {
    const meta = parseYaml(readInstallText(join(projectDir, "state", "meta.yaml"))) as { limits?: unknown } | null;
    if (typeof meta?.limits === "object" && meta.limits !== null) own = meta.limits as Record<string, unknown>;
  } catch {
    // Without a readable file the usual limits hold.
  }
  const limit = (key: string, usual: number): number => {
    const value = own[key];
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? Math.min(value, usual * MOST_TIMES) : usual;
  };
  const characters = limit(name.slice(0, -".md".length), DEFAULT_CHARACTERS[name]);
  return name === "todos.md" ? { characters, openItems: limit("openItems", DEFAULT_OPEN_ITEMS) } : { characters };
}

/** The limited file a path is, or undefined. The name is looked at first, so any other save costs nothing. */
export function limitedFile(path: string, rootDir: string): LimitedFile | undefined {
  const name = LIMITED_NAMES.find((one) => one === compared(basename(path)));
  if (name === undefined) return undefined;
  const projectDir = realFolder(dirname(path));
  // A save of the page itself is held from the first one.
  if (name !== PAGE_FILE && !existsSync(join(projectDir, PAGE_FILE))) return undefined;
  if (!isProjectsFolder(dirname(projectDir), rootDir)) return undefined;
  return { name, path: join(projectDir, name), projectDir, project: basename(projectDir), ...limitsOf(projectDir, name) };
}

export function textAt(path: string): string {
  try {
    return readInstallText(path);
  } catch {
    return "";
  }
}

/** The path as it is read from the root. */
export const shownFrom = (rootDir: string, path: string): string => relative(realFolder(rootDir), path).split("\\").join("/");

export interface Over {
  file: LimitedFile;
  size: Size;
  /** In words, one part for each limit passed. */
  said: string;
}

/** What of a file's size is past its limit, or undefined. */
export function overOf(file: LimitedFile, size: Size): Over | undefined {
  const parts: string[] = [];
  if (size.characters > file.characters) parts.push(`${size.characters} characters, over its limit of ${file.characters}`);
  if (file.openItems !== undefined && size.openItems > file.openItems) parts.push(`${size.openItems} open items, over its limit of ${file.openItems}`);
  return parts.length === 0 ? undefined : { file, size, said: parts.join(" and ") };
}

/** Whether a change took a file further past a limit. A file that got smaller is never held, so that each can be repaired. */
export function isMadeWorse(file: LimitedFile, before: Size, after: Size): boolean {
  if (after.characters < before.characters) return false;
  return (after.characters > file.characters && after.characters > before.characters) || (file.openItems !== undefined && after.openItems > file.openItems && after.openItems > before.openItems);
}

export const waysOut = (file: LimitedFile): string =>
  `what is done or happened goes to the month's history with the command history-move '{"project":"${file.project}","file":"${file.name}"}' (without a list it says what could move), and an item nobody will choose goes to later.md`;

const unix = (text: string): string => text.replace(/\r\n/g, "\n");

/** The text a save by a file tool would leave. */
function textAfter(tool: string, input: Record<string, unknown>, before: string): { before: string; after: string } | undefined {
  const word = (value: unknown): string => (typeof value === "string" ? unix(value) : "");
  if (tool === "Write") return { before, after: word(input.content) };
  if (tool !== "Edit" && tool !== "MultiEdit") return undefined;
  const edits = tool === "Edit" ? [input] : Array.isArray(input.edits) ? (input.edits as Record<string, unknown>[]) : [];
  const whole = unix(before);
  let after = whole;
  let unfound = "";
  for (const edit of edits) {
    const from = word(edit.old_string);
    const to = word(edit.new_string);
    if (from === "") after = to;
    else if (!after.includes(from)) {
      // The host forgives some differences of quotes and spaces, so an edit not found here is still counted by what it adds.
      if (to.length > from.length) unfound += to.slice(from.length);
    } else after = edit.replace_all === true ? after.split(from).join(to) : after.replace(from, () => to);
  }
  return { before: whole, after: after + unfound };
}

export interface RefusedSave {
  on: string;
  instead: string;
}

/** Why a save by a file tool is refused, or undefined when it may be made. */
export function refusedSave(tool: string, input: Record<string, unknown>, cwd: string, rootDir: string): RefusedSave | undefined {
  if (typeof input.file_path !== "string" || input.file_path === "") return undefined;
  const file = limitedFile(resolve(cwd, input.file_path), rootDir);
  if (file === undefined) return undefined;
  const texts = textAfter(tool, input, textAt(file.path));
  if (texts === undefined) return undefined;
  const before = sizeOf(texts.before);
  const after = sizeOf(texts.after);
  const over = overOf(file, after);
  if (over === undefined || !isMadeWorse(file, before, after)) return undefined;
  return {
    on: `${shownFrom(rootDir, file.path)} would be ${over.said}; characters as a person counts them, not bytes`,
    // A Write carries the whole text, so the same one would still be over, and would put back what was moved.
    instead: `Nothing was written, so keep your text. Make room first: ${waysOut(file)}. Then ${tool === "Write" ? "read the file again and write it without what was moved" : "make the same save again"}. A save that makes the file smaller always passes`,
  };
}

/** Each project of the install that has the page, with its folder. */
export function projectsWithPage(rootDir: string): { project: string; projectDir: string; place: string }[] {
  const root = realFolder(rootDir);
  return workspaceFolders(rootDir).flatMap(({ dir, place, legacy }) => {
    const folders = legacy ? namesIn(join(root, "domains")).map((domain) => join(root, "domains", domain, "projects")) : [join(dir, "projects")];
    return folders.flatMap((folder) => namesIn(folder).filter((name) => existsSync(join(folder, name, PAGE_FILE))).map((project) => ({ project, projectDir: join(folder, project), place })));
  });
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder, { withFileTypes: true })
      .filter((entry) => !entry.isFile() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

export const overLine = (rootDir: string, { file, said }: Over): string => `${shownFrom(rootDir, file.path)} is ${said}. Make room: ${waysOut(file)}.`;

/** A line for each file of a project that is over its limit; none for a project without the page. */
export function overIn(rootDir: string, projectDir: string): string[] {
  return LIMITED_NAMES.flatMap((name) => {
    const file = limitedFile(join(projectDir, name), rootDir);
    const over = file === undefined ? undefined : overOf(file, sizeOf(textAt(file.path)));
    return over === undefined ? [] : [overLine(rootDir, over)];
  });
}

/** The files with a limit of every project that has the page. */
export const sizedPaths = (rootDir: string): string[] => projectsWithPage(rootDir).flatMap(({ projectDir }) => LIMITED_NAMES.map((name) => join(projectDir, name)));

export const overLines = (rootDir: string): string[] => projectsWithPage(rootDir).flatMap(({ projectDir }) => overIn(rootDir, projectDir));

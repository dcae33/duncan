import { join, sep } from "node:path";

/**
 * The mentions in a text of paths that moved, each with the path that resolves now, and which files
 * are records, whose mentions are only counted. The migration, a project's move, the mounting of a
 * workspace and the correction of paths to an older engine read with it.
 */

export interface StaleMention {
  line: number;
  mention: string;
  now: string;
}

export interface StaleRecords {
  folder: string;
  files: number;
  mentions: number;
}

export const TEXT_FILE = /\.(?:md|ya?ml|json|txt|toml|sh|mjs|cjs|js|ts|py|html)$/;
export const LARGEST_FILE = 1024 * 1024;
const RECORD_FOLDERS = new Set(["plans", "decisions", "journal", "reports", "specs", "state", "growth", "inbox", "observations", "history"]);
const RECORD_FILES = new Set(["todos.md", "summary.md", "roadmap.md"]);

const PATH_TOKEN = /(?:\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+/g;
/** The sign a host puts in front of the path of a file it imports. */
export const IMPORT_MARK = "@";
/** Where a path may start: after nothing that belongs to a longer path, an import mark of its own aside. */
export const PATH_START = "(?<![\\w.-])(?<![\\w.@-]@)";

/** A date written as year, month and day in a file's name. */
const DATED_NAME = /(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/;

/** The kinds of record a reader counts beyond the shared ones. */
export interface RecordKinds {
  /** A file in a folder named research, and a file whose name holds a date: what was read or said on a day, which engine-paths and the upgrade's list leave as written. */
  dated?: boolean;
}

/** The folder a record file is counted under: up to its record folder, else its own folder. */
export function recordFolder(file: string, kinds: RecordKinds = {}): string | undefined {
  const segments = file.split("/");
  const name = segments[segments.length - 1];
  const isRecordFolder = (segment: string): boolean => RECORD_FOLDERS.has(segment) || (kinds.dated === true && segment === "research");
  const inFolder = segments.findIndex((segment, index) => index < segments.length - 1 && isRecordFolder(segment));
  if (inFolder !== -1) return segments.slice(0, inFolder + 1).join("/");
  return RECORD_FILES.has(name) || (kinds.dated === true && DATED_NAME.test(name)) ? segments.slice(0, -1).join("/") : undefined;
}

/** The folder the instance lived at, as the lines of its files may name it. */
export interface LivedRoot {
  /** Its absolute path. */
  root: string;
  /** The folder the instance lived under, when the root lies under it: the root may then be written from there with a tilde. */
  homeFolder?: string;
  /** With keepName: the new folder. Every line that names the root by its absolute or home path is then stale, moved path or not. */
  newRoot?: string;
}

export interface MovedPathOptions {
  lived?: LivedRoot;
  /** A prefix a mention may carry that the table's paths do not, such as the root the paths were written against. */
  rootPrefix?: string;
  /** Stretches of the line that another rule already reported, which no path mention is taken from. */
  reserved?: { start: number; end: number }[];
}

/** The path a token resolves to now: the table's entry for its longest moved prefix that ends at a folder boundary, with the rest of the token kept after it. */
function resolveMoved(token: string, moved: ReadonlyMap<string, string>): string | undefined {
  const segments = token.split("/");
  for (let length = segments.length; length > 0; length -= 1) {
    const now = moved.get(segments.slice(0, length).join("/"));
    if (now !== undefined) return [now, ...segments.slice(length)].join("/");
  }
  return undefined;
}

/** What a token names below the lived-at root, by its absolute path or from the home folder; "" is the root itself. */
function belowLivedRoot(token: string, lived: LivedRoot): string | undefined {
  const spellings = [lived.root];
  if (lived.homeFolder !== undefined && lived.root.startsWith(lived.homeFolder + sep)) spellings.push(`~${lived.root.slice(lived.homeFolder.length)}`);
  for (const spelling of spellings) {
    if (token === spelling) return "";
    if (token.startsWith(`${spelling}/`)) return token.slice(spelling.length + 1);
  }
  return undefined;
}

export interface FoundMention {
  mention: string;
  now: string;
  /** Written from the root by its absolute path or from the home folder, so it does not resolve from the folder of its file. */
  absolute: boolean;
  /** Whether the path is written next to a placeholder. */
  pattern: boolean;
  /** The path of the new install the proposal stands for, relative to its root. */
  proposed: string;
}

const PLACEHOLDER_IN_PATH = /YYYY|MMDD/;
const PLACEHOLDER_AFTER = /^\/?(?:[{<$]|\*(?!\*))/;

/** Whether the path is written next to a placeholder, such as a brace pair, a star or a date mask, so it names no one path. */
function isPattern(line: string, start: number, token: string): boolean {
  return PLACEHOLDER_IN_PATH.test(token) || PLACEHOLDER_AFTER.test(line.slice(start + token.length)) || "}>$".includes(line[start - 1] ?? " ");
}

/** The mentions in one line of a path that moved, or of a file under a folder that moved, each with the path that resolves now. */
export function findMentionsInLine(line: string, moved: ReadonlyMap<string, string>, options: MovedPathOptions = {}): FoundMention[] {
  const found: FoundMention[] = [];
  for (const match of line.matchAll(PATH_TOKEN)) {
    const start = match.index!;
    if ((options.reserved ?? []).some((range) => range.start <= start && start < range.end)) continue;
    const pattern = isPattern(line, start, match[0]);
    const whole = match[0].replace(/^\.\//, "");
    const read = (written: string): FoundMention | undefined => {
      // The pattern does not take a tilde, so a path from the home folder starts at its slash.
      const spelled = (line[start - 1] === "~" && written.startsWith("/") ? "~" : "") + written;
      const below = options.lived === undefined ? undefined : belowLivedRoot(spelled.replace(/[.]+$/, ""), options.lived);
      if (below !== undefined) {
        const now = below === "" ? undefined : resolveMoved(below, moved);
        const newRoot = options.lived!.newRoot;
        if (newRoot !== undefined) return { mention: below === "" ? options.lived!.root : below, now: below === "" ? newRoot : join(newRoot, now ?? below), absolute: true, pattern, proposed: now ?? below };
        return now === undefined ? undefined : { mention: below, now, absolute: true, pattern, proposed: now };
      }
      const token = (options.rootPrefix === undefined ? written : written.replace(`${options.rootPrefix}/`, "")).replace(/[.]+$/, "");
      const now = resolveMoved(token, moved);
      return now === undefined ? undefined : { mention: token, now, absolute: token !== written.replace(/[.]+$/, ""), pattern, proposed: now };
    };
    // A host imports a file by its path behind an at sign, which the pattern takes as part of the path.
    const mention = read(whole) ?? (whole.startsWith(IMPORT_MARK) ? read(whole.slice(IMPORT_MARK.length)) : undefined);
    if (mention !== undefined) found.push(mention);
  }
  return found;
}

/** The mentions in a text of the paths in a table of moved paths, each with its line; the project move and the migration both read with it. */
export function findMovedMentions(text: string, moved: ReadonlyMap<string, string>, options: MovedPathOptions = {}): StaleMention[] {
  return text.split("\n").flatMap((line, index) => findMentionsInLine(line, moved, options).map(({ mention, now }) => ({ line: index + 1, mention, now })));
}

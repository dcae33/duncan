import { ENGINE_FOLDER } from "../config-root.js";
import { PATH_START, type StaleMention } from "../instance-migration/stale-paths.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";

/**
 * How a note names a file of the engine: engine/ and the path inside the engine folder, with no version
 * between, which means the folder in use and so outlives a release. Only what a person or an agent reads
 * takes this form; what a program or a host resolves keeps a version. Config-free.
 */

/** The version-free form of a path inside the engine folder. */
export const versionFree = (path: string): string => `${ENGINE_FOLDER}/${path}`;

/** The engine's own command line, which a root starts with its launcher whatever the version. */
const COMMAND_FILE = "mcp-server/dist/cli.js";
const LAUNCHER = `./${LAUNCHER_FILE}`;

const ENGINE_FILE = new RegExp(`${PATH_START}${ENGINE_FOLDER}/(\\d+\\.\\d+\\.\\d+[\\w+-]*)/([\\w.@-]+(?:/[\\w.@-]+)*)`, "g");
const FENCE = /^\s*(?:```|~~~)/;
const NODE_BEFORE = /(?<![\w./-])node\s+$/;
/** A program named before the path, so a shell resolves it. */
const PROGRAM_BEFORE = /(?<![\w./-])(?:node|npx|tsx|bash|sh|zsh|source|python3?)\s+(?:-\S+\s+)*$/;
/** The target of a link in the line, or of a link defined by reference. */
const LINK_BEFORE = /\]\(<?$|^\s*\[[^\]]+\]:\s*<?$/;

/** One path into a versioned engine folder, as it stands in a note. */
export interface EngineMention {
  /** Counted from 1. */
  line: number;
  start: number;
  /** What is replaced: the path, or the start of a command with it. */
  mention: string;
  /** The path alone. */
  path: string;
  version: string;
  /** The path inside the engine folder. */
  inside: string;
  /** What it becomes when the file is in the folder in use. */
  now: string;
}

function mentionAt(line: string, match: RegExpMatchArray, inFence: boolean, inUse: string): Omit<EngineMention, "line"> {
  const inside = match[2].replace(/\.+$/, "");
  const [version, path] = [match[1], `${ENGINE_FOLDER}/${match[1]}/${inside}`];
  const before = line.slice(0, match.index);
  const node = inside === COMMAND_FILE ? NODE_BEFORE.exec(before) : null;
  if (node !== null) return { start: node.index, mention: `${node[0]}${path}`, path, version, inside, now: LAUNCHER };
  const isResolved = inFence || /[@/]$/.test(before) || LINK_BEFORE.test(before) || PROGRAM_BEFORE.test(before);
  return { start: match.index!, mention: path, path, version, inside, now: isResolved ? `${ENGINE_FOLDER}/${inUse}/${inside}` : versionFree(inside) };
}

/** The paths into versioned engine folders in the text of a note, in order, each with what it becomes. */
export function engineMentions(text: string, inUse: string): EngineMention[] {
  let inFence = false;
  return text.split("\n").flatMap((line, index) => {
    if (FENCE.test(line)) inFence = !inFence;
    return [...line.matchAll(ENGINE_FILE)].map((match) => ({ line: index + 1, ...mentionAt(line, match, inFence, inUse) }));
  });
}

/** The text with these mentions replaced where they stand. */
export function replaceEngineMentions(text: string, mentions: readonly EngineMention[]): string {
  const lines = text.split("\n");
  for (const { line, start, mention, now } of [...mentions].reverse()) {
    lines[line - 1] = lines[line - 1].slice(0, start) + now + lines[line - 1].slice(start + mention.length);
  }
  return lines.join("\n");
}

/** The mentions a scan found in a note, each with what it becomes there; one that names no file of the folder in use stays as the scan gives it. */
export function mentionsInNote(text: string, mentions: readonly StaleMention[], inUse: string, isInUse: (inside: string) => boolean): StaleMention[] {
  const open = engineMentions(text, inUse);
  return mentions.map((scanned) => {
    const at = open.findIndex(({ line, path }) => line === scanned.line && path === scanned.mention);
    if (at === -1) return scanned;
    const [found] = open.splice(at, 1);
    return isInUse(found.inside) ? { line: found.line, mention: found.mention, now: found.now } : scanned;
  });
}

/** A new note's text without the version in use; a path into another version may speak of that version and stays. */
export function withoutVersionInUse(text: string, inUse: string, isInUse: (inside: string) => boolean): string {
  return replaceEngineMentions(text, engineMentions(text, inUse).filter(({ version, inside }) => version === inUse && isInUse(inside)));
}

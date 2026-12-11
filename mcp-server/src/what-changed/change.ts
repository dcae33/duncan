import { execFile } from "node:child_process";
import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isRepositoryTopLevel, resolveCommit } from "../knowledge/git.js";

/**
 * Reads what changed in a repository from a starting commit: up to an ending commit, or up to the
 * files as they are now (staged, unstaged and new files that are not ignored).
 *
 * Only read commands are issued, run like knowledge/git.ts runs them: no shell, no optional locks,
 * and the variables that point git at another repository dropped from the child's environment.
 */

const run = promisify(execFile);

export type LineKind = "added" | "removed" | "unchanged";
export type FileStatus = "added" | "deleted" | "renamed" | "modified";

export interface ChangeLine {
  kind: LineKind;
  /** Line number before the change, null for an added line. */
  before: number | null;
  /** Line number after the change, null for a removed line. */
  after: number | null;
  text: string;
}

export interface ChangedFile {
  path: string;
  /** The path before the change, only when the file was renamed. */
  earlierPath: string | null;
  status: FileStatus;
  added: number;
  removed: number;
  binary: boolean;
  /** The whole file in order: unchanged lines with the removed lines placed among them. Empty for a binary file. */
  lines: ChangeLine[];
}

export interface Change {
  folder: string;
  /** Full sha the change starts from. */
  from: string;
  /** Full sha the change ends at, or null when it runs up to the files as they are now. */
  to: string | null;
  files: ChangedFile[];
}

export interface ChangeRequest {
  folder: string;
  from: string;
  to?: string;
}

export class ChangeRefusal extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
    this.name = "ChangeRefusal";
  }
}

// A file this large is shown as binary: reading it whole would cost more than the page can use.
const LARGEST_NEW_FILE_BYTES = 8 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8000;
const WHOLE_FILE_CONTEXT = "-U999999";

function childEnv(): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...rest } = process.env;
  return { ...rest, GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat" };
}

async function git(folder: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", ["-c", "core.quotepath=off", ...args], {
    cwd: folder,
    env: childEnv(),
    maxBuffer: 1024 * 1024 * 1024,
    timeout: 120_000,
  });
  return stdout;
}

interface Counted {
  path: string;
  earlierPath: string | null;
  added: number;
  removed: number;
  binary: boolean;
}

// --numstat -z: "added TAB removed TAB path NUL", and for a rename "added TAB removed TAB NUL old NUL new NUL".
function parseCounts(output: string): Counted[] {
  const fields = output.split("\0");
  const counted: Counted[] = [];
  for (let at = 0; at < fields.length; at++) {
    const head = fields[at];
    if (head === "") continue;
    const [added, removed, path] = head.split("\t");
    const binary = added === "-";
    if (path === "") {
      counted.push({ path: fields[at + 2], earlierPath: fields[at + 1], added: Number(added) || 0, removed: Number(removed) || 0, binary });
      at += 2;
    } else {
      counted.push({ path, earlierPath: null, added: Number(added) || 0, removed: Number(removed) || 0, binary });
    }
  }
  return counted;
}

function parseSection(section: string[]): { status: FileStatus; lines: ChangeLine[] } {
  let status: FileStatus = "modified";
  const lines: ChangeLine[] = [];
  let before = 0;
  let after = 0;
  let inHunk = false;
  for (const line of section) {
    if (!inHunk) {
      if (line.startsWith("new file mode")) status = "added";
      else if (line.startsWith("deleted file mode")) status = "deleted";
      else if (line.startsWith("rename from ")) status = "renamed";
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk) {
        before = Number(hunk[1]);
        after = Number(hunk[2]);
        inHunk = true;
      }
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      continue;
    }
    const text = line.slice(1);
    if (line.startsWith("+")) lines.push({ kind: "added", before: null, after: after++, text });
    else if (line.startsWith("-")) lines.push({ kind: "removed", before: before++, after: null, text });
    else if (line.startsWith(" ")) lines.push({ kind: "unchanged", before: before++, after: after++, text });
  }
  return { status, lines };
}

// A header line starting a file is the only place "diff --git " opens a line: content lines carry a sign or a space first.
function splitSections(patch: string): string[][] {
  const sections: string[][] = [];
  let current: string[] | null = null;
  const rows = patch.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  for (const row of rows) {
    if (row.startsWith("diff --git ")) {
      current = [];
      sections.push(current);
    } else if (current !== null) {
      current.push(row);
    }
  }
  return sections;
}

async function readTracked(folder: string, from: string, to: string | null): Promise<ChangedFile[]> {
  const range = to === null ? [from] : [from, to];
  const common = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-M"];
  const counted = parseCounts(await git(folder, [...common, "--numstat", "-z", ...range, "--"]));
  if (counted.length === 0) return [];
  const sections = splitSections(await git(folder, [...common, WHOLE_FILE_CONTEXT, ...range, "--"]));
  if (sections.length !== counted.length) {
    throw new ChangeRefusal([`git listed ${counted.length} changed files in ${folder} but ${sections.length} in their lines`]);
  }
  return counted.map((entry, at) => {
    const { status, lines } = parseSection(sections[at]);
    return { ...entry, status: entry.earlierPath === null ? status : "renamed", lines: entry.binary ? [] : lines };
  });
}

async function readNew(folder: string, path: string): Promise<ChangedFile | null> {
  const full = resolve(folder, path);
  const info = await lstat(full).catch(() => null);
  if (info === null || info.isDirectory()) return null;
  const common = { path, earlierPath: null, status: "added" as const };
  if (info.isSymbolicLink()) {
    return { ...common, added: 1, removed: 0, binary: false, lines: [{ kind: "added", before: null, after: 1, text: await readlink(full) }] };
  }
  if (info.size > LARGEST_NEW_FILE_BYTES) return { ...common, added: 0, removed: 0, binary: true, lines: [] };
  const bytes = await readFile(full);
  if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { ...common, added: 0, removed: 0, binary: true, lines: [] };
  const text = bytes.toString("utf8");
  const rows = text === "" ? [] : text.split("\n");
  if (rows.length > 0 && rows[rows.length - 1] === "") rows.pop();
  const lines: ChangeLine[] = rows.map((row, at) => ({ kind: "added", before: null, after: at + 1, text: row }));
  return { ...common, added: lines.length, removed: 0, binary: false, lines };
}

async function readUntracked(folder: string): Promise<ChangedFile[]> {
  const listed = (await git(folder, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter((path) => path !== "");
  const files = await Promise.all(listed.map((path) => readNew(folder, path)));
  return files.filter((file): file is ChangedFile => file !== null);
}

async function problemsOf(request: ChangeRequest, codebasesRoot: string): Promise<{ from: string; to: string | null } | string[]> {
  const problems: string[] = [];
  const folder = request.folder;
  const real = await realpath(folder).catch(() => null);
  const realRoot = await realpath(codebasesRoot).catch(() => null);
  if (real === null) return [`${folder} does not exist`];
  if (realRoot === null || (real !== realRoot && !real.startsWith(realRoot + sep))) {
    return [`${folder} is not the codebases folder or a folder below it`];
  }
  if (!(await isRepositoryTopLevel(folder))) return [`${folder} is not the top of a repository or worktree`];
  const from = await resolveCommit(folder, request.from);
  if (from === null) problems.push(`${request.from} is not a commit in ${folder}`);
  let to: string | null = null;
  if (request.to !== undefined) {
    to = await resolveCommit(folder, request.to);
    if (to === null) problems.push(`${request.to} is not a commit in ${folder}`);
  }
  return problems.length > 0 || from === null ? problems : { from, to };
}

/** The change of each request, kept apart; every refusal across the requests is reported at once. */
export async function readChanges(requests: ChangeRequest[], codebasesRoot: string): Promise<Change[]> {
  const base = isAbsolute(codebasesRoot) ? codebasesRoot : resolve(codebasesRoot);
  const checked = await Promise.all(requests.map((request) => problemsOf(request, base)));
  const problems = checked.flatMap((entry) => (Array.isArray(entry) ? entry : []));
  if (problems.length > 0) throw new ChangeRefusal(problems);
  const changes: Change[] = [];
  for (let at = 0; at < requests.length; at++) {
    const { from, to } = checked[at] as { from: string; to: string | null };
    const folder = requests[at].folder;
    const tracked = await readTracked(folder, from, to);
    const files = to === null ? [...tracked, ...(await readUntracked(folder))] : tracked;
    files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
    changes.push({ folder, from, to, files });
  }
  return changes;
}

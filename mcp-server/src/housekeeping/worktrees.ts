import { existsSync, statSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { GitWithheld } from "../utils/own-git.js";
import { git } from "../utils/run-git.js";

/**
 * The worktree and branch half of the housekeeping inventory: every worktree of every repository under
 * codebases/{project}, wherever the worktree lives, with a verdict and the commands that would clean it
 * up. Read-only: git runs with optional locks off, and nothing here fetches, switches, stages or deletes.
 */

export const WORKTREE_VERDICTS = ["removable", "contained", "in-use", "unmerged-work", "unknown"] as const;
export type WorktreeVerdict = (typeof WORKTREE_VERDICTS)[number];

export interface WorktreeReport {
  path: string;
  /** The repository's directory relative to codebases/{project}, "." when the project directory is the repository. */
  repository: string;
  branch: string | null;
  head: string | null;
  /** The repository's own checkout, never proposed for removal. */
  mainCheckout: boolean;
  /** The ref the verdict is judged against: the input, else origin/HEAD, origin/main, origin/master, main, master, else the main checkout's branch. */
  defaultBranch: string | null;
  inDefaultBranch: boolean | null;
  /** The commit on the default branch that already holds every change the worktree has; null when none does. */
  containedIn: string | null;
  /** Whether the branch has a remote-tracking ref, as of the last fetch. */
  branchOnRemote: boolean | null;
  dirtyFiles: number;
  lastChangeAt: string | null;
  verdict: WorktreeVerdict;
  reason: string;
  commands: string[];
}

export interface BranchReport {
  repository: string;
  branch: string;
  head: string;
  defaultBranch: string;
  branchOnRemote: boolean;
  lastChangeAt: string | null;
  reason: string;
  commands: string[];
}

/** A folder under codebases/{project}/.worktrees/ with nothing left in it, as git worktree remove leaves one. */
export interface EmptyFolderReport {
  path: string;
  reason: string;
  commands: string[];
}

export interface WorkingProcess {
  pid: number;
  cwd: string;
  command: string;
}

export interface WorktreeInventoryOptions {
  now: Date;
  /** The branch to judge worktrees against, before every other candidate; refused when no such branch exists. */
  defaultBranch?: string;
  /** Processes whose working directory may lie in a worktree; one inside it makes the worktree in use. */
  processes?: WorkingProcess[];
}

export interface WorktreeInventory {
  worktrees: WorktreeReport[];
  branches: BranchReport[];
  emptyFolders: EmptyFolderReport[];
}

/** The folder worktrees live in, codebases/{project}/.worktrees/{name}/{repo}. */
export const WORKTREES_DIR = ".worktrees";

const RECENT_CHANGE_MS = 24 * 60 * 60 * 1000;
/** Share of a file's changed lines that may be missing from a later commit that still holds the change. */
const CONTAINMENT_TOLERANCE = 0.1;

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

const lines = (output: string): string[] => output.split("\n").filter((line) => line !== "");

const attempt = async (directory: string, args: string[]): Promise<string | null> => git(directory, args).catch(() => null);

const succeeds = async (directory: string, args: string[]): Promise<boolean> => git(directory, args).then(() => true, () => false);

/** Quote an argument for a POSIX shell only when it needs it. */
export function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

const command = (...parts: string[]): string => parts.map(shellQuote).join(" ");

/** Whether a path is the directory or lies inside it. */
export const isInside = (child: string, parent: string): boolean => {
  const inside = relative(parent, child);
  return inside === "" || (inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside));
};

const hasGit = (directory: string): boolean => existsSync(join(directory, ".git"));

const directoriesIn = async (directory: string): Promise<string[]> =>
  (await readdir(directory, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();

/**
 * The repositories of a project: codebases/{project} itself, or the directories one level inside it that
 * hold .git. Linked worktrees found this way are folded into the repository they belong to, keyed by the
 * common git directory, so each repository is listed once and its worktrees come from its own list.
 */
export async function findProjectRepositories(projectDir: string): Promise<Record<string, string>> {
  const candidates = hasGit(projectDir)
    ? [projectDir]
    : (await directoriesIn(projectDir)).map((name) => join(projectDir, name)).filter(hasGit);
  const byCommonDir = new Map<string, string>();
  for (const candidate of candidates) {
    const common = (await attempt(candidate, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))?.trim();
    if (!common) continue;
    const mainCheckout = (await attempt(candidate, ["worktree", "list", "--porcelain"]))?.split("\n")[0]?.replace(/^worktree /, "");
    const directory = mainCheckout && existsSync(mainCheckout) ? mainCheckout : candidate;
    if (!byCommonDir.has(common) || directory === candidate) byCommonDir.set(common, directory);
  }
  const found: Record<string, string> = {};
  for (const directory of [...byCommonDir.values()].sort()) {
    const key = relative(projectDir, directory) || ".";
    found[key] = directory;
  }
  return found;
}

interface ListedWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  locked: string | null;
  prunable: boolean;
}

function parseWorktreeList(output: string): ListedWorktree[] {
  const listed: ListedWorktree[] = [];
  for (const block of output.split("\n\n")) {
    const fields = lines(block);
    const path = fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length);
    if (path === undefined) continue;
    const value = (name: string): string | undefined => {
      const field = fields.find((entry) => entry === name || entry.startsWith(`${name} `));
      return field === undefined ? undefined : field.slice(name.length).trim();
    };
    const branch = value("branch");
    listed.push({
      path,
      head: value("HEAD") ?? null,
      branch: branch === undefined ? null : branch.replace(/^refs\/heads\//, ""),
      bare: value("bare") !== undefined,
      locked: value("locked") === undefined ? null : value("locked") || "locked",
      prunable: value("prunable") !== undefined,
    });
  }
  return listed;
}

interface DefaultRef {
  /** Full ref name, e.g. refs/remotes/origin/main. */
  ref: string;
  /** Display name, e.g. origin/main. */
  name: string;
  /** The remote the ref belongs to, or null for a local branch. */
  remote: string | null;
  /** The local branch name it corresponds to, e.g. main. */
  localName: string;
}

/** The ref the repository's main checkout is on: its upstream when it has one, the local branch otherwise; null on a detached head. */
async function mainCheckoutRef(repository: string, branch: string | null): Promise<string | null> {
  if (branch === null) return null;
  const upstream = (await attempt(repository, ["rev-parse", "--symbolic-full-name", "-q", `${branch}@{upstream}`]))?.trim();
  return upstream || `refs/heads/${branch}`;
}

const refExists = (repository: string, ref: string): Promise<boolean> => succeeds(repository, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);

async function findDefaultRef(repository: string, mainBranch: string | null, requested?: string): Promise<DefaultRef | null> {
  const symbolic = (await attempt(repository, ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"]))?.trim();
  const requestedRefs = requested === undefined ? [] : [`refs/remotes/origin/${requested}`, `refs/heads/${requested}`];
  if (requested !== undefined && !(await Promise.all(requestedRefs.map((ref) => refExists(repository, ref)))).some(Boolean)) {
    throw new Error(`Unknown defaultBranch: ${requested} (no such branch in ${repository}, locally or on origin)`);
  }
  const candidates = [...requestedRefs, symbolic, "refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master", await mainCheckoutRef(repository, mainBranch)];
  for (const ref of candidates) {
    if (!ref || !(await refExists(repository, ref))) continue;
    const remote = ref.startsWith("refs/remotes/") ? ref.split("/")[2] : null;
    const name = ref.replace(/^refs\/(remotes|heads)\//, "");
    return { ref, name, remote, localName: remote === null ? name : name.slice(remote.length + 1) };
  }
  return null;
}

/** The path a porcelain status line names, without its quoting; a rename names its destination. */
function statusPath(line: string): string {
  const path = line.slice(3).split(" -> ").pop() ?? "";
  return path.startsWith('"') && path.endsWith('"') ? path.slice(1, -1) : path;
}

async function latestChange(worktree: string, head: string | null, dirtyPaths: string[]): Promise<Date | null> {
  const times: number[] = [];
  if (head !== null) {
    const committed = (await attempt(worktree, ["log", "-1", "--format=%cI", head]))?.trim();
    if (committed) times.push(new Date(committed).getTime());
  }
  for (const path of dirtyPaths) {
    const modified = await stat(join(worktree, path)).then((stats) => stats.mtimeMs, () => null);
    if (modified !== null) times.push(modified);
  }
  return times.length === 0 ? null : new Date(Math.max(...times));
}

type LineCounts = Map<string, number>;

function countLines(text: string | null): LineCounts {
  const counts: LineCounts = new Map();
  if (text === null) return counts;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return counts;
}

const isBinary = (text: string): boolean => text.includes("\u0000");

/**
 * How far a later version of a file holds the change the worktree makes to it: every line the worktree adds
 * (or removes) against the base should be added (or removed) as many times in the later version. Returns
 * the lines that fall short and the total changed, so the caller can apply a tolerance.
 */
export function measureContainment(base: string | null, worktree: string, later: string): { changed: number; missing: number } {
  const baseCounts = countLines(base);
  const worktreeCounts = countLines(worktree);
  const laterCounts = countLines(later);
  let changed = 0;
  let missing = 0;
  for (const line of new Set([...baseCounts.keys(), ...worktreeCounts.keys()])) {
    const before = baseCounts.get(line) ?? 0;
    const worktreeDelta = (worktreeCounts.get(line) ?? 0) - before;
    if (worktreeDelta === 0) continue;
    const laterDelta = (laterCounts.get(line) ?? 0) - before;
    changed += Math.abs(worktreeDelta);
    if (worktreeDelta > 0) missing += Math.max(0, worktreeDelta - Math.max(0, laterDelta));
    else missing += Math.max(0, -worktreeDelta - Math.max(0, -laterDelta));
  }
  return { changed, missing };
}

interface ChangedFile {
  path: string;
  /** The file in the worktree, or null when the worktree deletes it. */
  content: string | null;
}

interface FileHolding {
  path: string;
  commit: string;
  exact: boolean;
  missing: number;
}

interface Containment {
  /** The default-branch commit by which every change is held, or null. */
  commit: string | null;
  held: FileHolding[];
  notHeld: string[];
}

const showFile = async (repository: string, commit: string, path: string): Promise<string | null> => attempt(repository, ["show", `${commit}:${path}`]);

/**
 * Whether the worktree's changes against its merge base (unmerged commits, staged, unstaged and untracked
 * files alike) are already held by commits on the default branch since that base. A file is held by a
 * commit that touched it when the commit's version is identical to the worktree's, or when the commit's
 * version adds and removes the same lines, allowing a tenth of them to differ, as when a later commit took
 * the change and extended it.
 */
async function findContainment(repository: string, base: string, defaultRef: string, files: ChangedFile[]): Promise<Containment> {
  const notHeld: string[] = [];
  const held: FileHolding[] = [];
  const history = await attempt(repository, ["log", "--no-merges", "--reverse", "--format=%x00%H", "--name-only", "--no-renames", `${base}..${defaultRef}`, "--", ...files.map((file) => file.path)]);
  const touching = new Map<string, string[]>();
  const order: string[] = [];
  for (const entry of (history ?? "").split("\u0000").filter((part) => part.trim() !== "")) {
    const [commit, ...paths] = lines(entry);
    order.push(commit);
    for (const path of paths) touching.set(path, [...(touching.get(path) ?? []), commit]);
  }
  for (const file of files) {
    const baseContent = await showFile(repository, base, file.path);
    let holding: FileHolding | null = null;
    for (const commit of touching.get(file.path) ?? []) {
      const later = await showFile(repository, commit, file.path);
      if (file.content === null || later === null) {
        if (file.content === null && later === null) holding = { path: file.path, commit, exact: true, missing: 0 };
      } else if (later === file.content) {
        holding = { path: file.path, commit, exact: true, missing: 0 };
      } else if (!isBinary(file.content) && !isBinary(later)) {
        const { changed, missing } = measureContainment(baseContent, file.content, later);
        if (changed > 0 && missing <= Math.floor(changed * CONTAINMENT_TOLERANCE)) holding = { path: file.path, commit, exact: false, missing };
      }
      if (holding !== null) break;
    }
    if (holding === null) notHeld.push(file.path);
    else held.push(holding);
  }
  const latest = held.reduce<string | null>((current, holding) => (current === null || order.indexOf(holding.commit) > order.indexOf(current) ? holding.commit : current), null);
  return { commit: notHeld.length === 0 && held.length > 0 ? latest : null, held, notHeld };
}

async function changedFiles(worktree: string, base: string, untracked: string[]): Promise<ChangedFile[] | null> {
  const diff = await attempt(worktree, ["-c", "core.quotePath=false", "diff", "--no-renames", "--name-status", "-z", base]);
  if (diff === null) return null;
  const parts = diff.split("\u0000").filter((part) => part !== "");
  const files: ChangedFile[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const status = parts[index];
    const path = parts[index + 1];
    files.push({ path, content: status.startsWith("D") ? null : await readFile(join(worktree, path), "utf-8").catch(() => null) });
  }
  for (const path of untracked) {
    if (files.some((file) => file.path === path)) continue;
    files.push({ path, content: await readFile(join(worktree, path), "utf-8").catch(() => null) });
  }
  return files;
}

/**
 * Whether a branch may be proposed for deletion. Never the default branch; and when the verdicts are judged
 * against a branch only this clone has, never one origin holds, since it may be the branch the clone's work
 * is published from.
 */
async function mayProposeDeletion(repository: string, branch: string, defaultRef: DefaultRef): Promise<boolean> {
  if (branch === defaultRef.localName) return false;
  return defaultRef.remote !== null || !(await refExists(repository, `refs/remotes/origin/${branch}`));
}

/** The delete command git would accept for a branch, or the forced one with why -d refuses. */
async function branchDeleteCommand(repository: string, branch: string, mergedIntoDefault: boolean): Promise<{ command: string; note: string | null }> {
  const upstream = (await attempt(repository, ["rev-parse", "--abbrev-ref", "-q", `${branch}@{upstream}`]))?.trim();
  const checkedAgainst = upstream || "HEAD";
  const acceptsPlainDelete = await succeeds(repository, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, upstream ? `${upstream}` : "HEAD"]);
  if (acceptsPlainDelete || !mergedIntoDefault) return { command: command("git", "-C", repository, "branch", "-d", branch), note: null };
  return {
    command: command("git", "-C", repository, "branch", "-D", branch),
    note: `-D because git branch -d checks ${checkedAgainst === "HEAD" ? "the repository's HEAD" : checkedAgainst}, which does not hold the branch; the default branch does`,
  };
}

function ageText(now: Date, then: Date): string {
  const hours = Math.max(0, Math.round((now.getTime() - then.getTime()) / 3_600_000));
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

async function inspectWorktree(
  listed: ListedWorktree,
  isMain: boolean,
  repository: string,
  repositoryKey: string,
  defaultRef: DefaultRef | null,
  options: WorktreeInventoryOptions,
): Promise<WorktreeReport> {
  const report: WorktreeReport = {
    path: listed.path,
    repository: repositoryKey,
    branch: listed.branch,
    head: listed.head,
    mainCheckout: isMain,
    defaultBranch: defaultRef?.name ?? null,
    inDefaultBranch: null,
    containedIn: null,
    branchOnRemote: null,
    dirtyFiles: 0,
    lastChangeAt: null,
    verdict: "unknown",
    reason: "",
    commands: [],
  };
  if (listed.prunable || !existsSync(listed.path)) {
    report.verdict = "removable";
    report.reason = "its directory is gone; git still lists it";
    report.commands = [command("git", "-C", repository, "worktree", "prune")];
    return report;
  }
  if (defaultRef !== null && listed.branch !== null && defaultRef.remote !== null) {
    report.branchOnRemote = await succeeds(repository, ["rev-parse", "--verify", "-q", `refs/remotes/${defaultRef.remote}/${listed.branch}`]);
  }
  let unread = "git status failed in the worktree";
  const status = await git(listed.path, ["-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all"]).catch((error: Error) => {
    if (error instanceof GitWithheld) unread = error.message;
    return null;
  });
  if (status === null) {
    report.reason = unread;
    return report;
  }
  const statusLines = lines(status);
  const dirtyPaths = statusLines.map(statusPath);
  const untracked = statusLines.filter((line) => line.startsWith("??")).map(statusPath);
  report.dirtyFiles = statusLines.length;
  const lastChange = await latestChange(listed.path, listed.head, dirtyPaths);
  report.lastChangeAt = lastChange?.toISOString() ?? null;
  if (defaultRef === null) {
    report.reason = "no default branch found (tried the defaultBranch input, origin/HEAD, origin/main, origin/master, main, master and the branch of the main checkout)";
    return report;
  }
  if (listed.head !== null) report.inDefaultBranch = await succeeds(repository, ["merge-base", "--is-ancestor", listed.head, defaultRef.ref]);

  const busy = (options.processes ?? []).find((process) => isInside(resolve(process.cwd), resolve(listed.path)));
  const clean = report.dirtyFiles === 0;
  let containment: Containment | null = null;
  if (listed.head !== null && !(clean && report.inDefaultBranch)) {
    const base = (await attempt(repository, ["merge-base", listed.head, defaultRef.ref]))?.trim();
    const files = base ? await changedFiles(listed.path, base, untracked) : null;
    if (base && files !== null) {
      containment = files.length === 0 ? { commit: null, held: [], notHeld: [] } : await findContainment(repository, base, defaultRef.ref, files);
      report.containedIn = containment.commit;
    }
  }

  if (isMain) {
    report.verdict = "in-use";
    report.reason = `the repository's main checkout${listed.branch ? `, on ${listed.branch}` : ""}; never proposed for removal`;
    return report;
  }
  if (listed.locked !== null) {
    report.verdict = "in-use";
    report.reason = `locked: ${listed.locked}`;
    return report;
  }
  if (busy !== undefined) {
    report.verdict = "in-use";
    report.reason = `process ${busy.pid} (${busy.command}) works in it`;
    return report;
  }
  if (lastChange !== null && options.now.getTime() - lastChange.getTime() < RECENT_CHANGE_MS) {
    report.verdict = "in-use";
    report.reason = `changed ${ageText(options.now, lastChange)}`;
    return report;
  }
  if (listed.head === null) {
    report.reason = "no HEAD";
    return report;
  }

  const removeCommand = (force: boolean): string => command("git", "-C", repository, "worktree", "remove", ...(force ? ["--force"] : []), listed.path);
  const deletable = listed.branch !== null && (await mayProposeDeletion(repository, listed.branch, defaultRef));
  if (clean && report.inDefaultBranch) {
    report.verdict = "removable";
    report.reason = `clean, and its HEAD is in ${defaultRef.name}`;
    report.commands = [removeCommand(false)];
    if (deletable && listed.branch !== null) {
      const deletion = await branchDeleteCommand(repository, listed.branch, true);
      report.commands.push(deletion.command);
      if (deletion.note) report.reason += `; ${deletion.note}`;
    }
    return report;
  }
  if (containment === null) {
    report.reason = "could not compare its changes with the default branch";
    return report;
  }
  if (containment.notHeld.length === 0) {
    const exact = containment.held.filter((holding) => holding.exact).length;
    const extended = containment.held.length - exact;
    const missing = containment.held.reduce((sum, holding) => sum + holding.missing, 0);
    report.verdict = "contained";
    report.reason =
      containment.held.length === 0
        ? `no change against ${defaultRef.name}`
        : `its ${plural(containment.held.length, "changed file")} ${containment.held.length === 1 ? "is" : "are"} held in ${defaultRef.name} by ${containment.commit?.slice(0, 7)}` +
          ` (${exact} identical, ${extended} with their changed lines there${missing > 0 ? `, ${plural(missing, "line")} not found verbatim` : ""})`;
    report.commands = [removeCommand(!clean)];
    if (!clean) report.reason += `; --force because the worktree has ${plural(report.dirtyFiles, "uncommitted file")}, held as described`;
    if (deletable && listed.branch !== null) {
      const deletion = await branchDeleteCommand(repository, listed.branch, Boolean(report.inDefaultBranch));
      report.commands.push(report.inDefaultBranch ? deletion.command : command("git", "-C", repository, "branch", "-D", listed.branch));
      if (!report.inDefaultBranch) report.reason += "; branch -D because its commits are held by content, not by ancestry";
      else if (deletion.note) report.reason += `; ${deletion.note}`;
    }
    return report;
  }
  report.verdict = "unmerged-work";
  const parts: string[] = [];
  if (!report.inDefaultBranch) parts.push(`HEAD not in ${defaultRef.name}`);
  if (!clean) parts.push(plural(report.dirtyFiles, "uncommitted file"));
  parts.push(`${containment.notHeld.length} of ${plural(containment.held.length + containment.notHeld.length, "changed file")} not found in ${defaultRef.name}`);
  if (report.branchOnRemote === false) parts.push("branch not on the remote");
  report.reason = parts.join(", ");
  return report;
}

/** Local branches no worktree has checked out whose tip is already in the default branch. */
async function mergedBranches(repository: string, repositoryKey: string, defaultRef: DefaultRef, checkedOut: Set<string>): Promise<BranchReport[]> {
  const output = await attempt(repository, ["for-each-ref", "--format=%(refname:short)%00%(objectname)%00%(committerdate:iso-strict)", "refs/heads"]);
  const branches: BranchReport[] = [];
  for (const line of lines(output ?? "")) {
    const [branch, head, committed] = line.split("\u0000");
    if (checkedOut.has(branch) || !(await mayProposeDeletion(repository, branch, defaultRef))) continue;
    if (!(await succeeds(repository, ["merge-base", "--is-ancestor", head, defaultRef.ref]))) continue;
    const onRemote = defaultRef.remote !== null && (await succeeds(repository, ["rev-parse", "--verify", "-q", `refs/remotes/${defaultRef.remote}/${branch}`]));
    const deletion = await branchDeleteCommand(repository, branch, true);
    branches.push({
      repository: repositoryKey,
      branch,
      head,
      defaultBranch: defaultRef.name,
      branchOnRemote: onRemote,
      lastChangeAt: committed ? new Date(committed).toISOString() : null,
      reason: `no worktree, and its tip is in ${defaultRef.name}${deletion.note ? `; ${deletion.note}` : ""}`,
      commands: [deletion.command],
    });
  }
  return branches;
}

/**
 * The folders under codebases/{project}/.worktrees/ that are already empty: git worktree remove deletes
 * only the {repo} folder of .worktrees/{name}/{repo}, so the {name} folder stays behind. rmdir removes a
 * folder only while it is empty, so the command can never take anything with it.
 */
async function emptyWorktreeFolders(projectDir: string): Promise<EmptyFolderReport[]> {
  const folders: EmptyFolderReport[] = [];
  const parent = join(projectDir, WORKTREES_DIR);
  for (const name of await directoriesIn(parent)) {
    const path = join(parent, name);
    const entries = await readdir(path).catch(() => null);
    if (entries === null || entries.length > 0) continue;
    folders.push({ path, reason: "empty, left by a worktree removal", commands: [command("rmdir", path)] });
  }
  return folders;
}

/**
 * After a proposed worktree remove, the rmdir of its .worktrees/{name} folder when the worktree is the
 * only thing in it, so carrying out the list leaves no empty folder. A folder that holds another
 * repository's worktree, or anything else, gets none.
 */
async function addFolderRemoval(report: WorktreeReport, projectDir: string): Promise<void> {
  const removal = report.commands.findIndex((line) => line.includes(" worktree remove "));
  if (removal < 0) return;
  const folder = dirname(resolve(report.path));
  if (folder !== resolve(projectDir, WORKTREES_DIR, basename(folder))) return;
  const entries = await readdir(folder).catch(() => null);
  if (entries === null || entries.length !== 1 || entries[0] !== basename(report.path)) return;
  report.commands.splice(removal + 1, 0, command("rmdir", folder));
}

/** Every worktree and every merged branch without one, for each repository under codebases/{project}. */
export async function inventoryWorktrees(projectDir: string, options: WorktreeInventoryOptions): Promise<WorktreeInventory> {
  const worktrees: WorktreeReport[] = [];
  const branches: BranchReport[] = [];
  if (!existsSync(projectDir) || !statSync(projectDir).isDirectory()) return { worktrees, branches, emptyFolders: [] };
  for (const [repositoryKey, repository] of Object.entries(await findProjectRepositories(projectDir))) {
    const listed = parseWorktreeList((await attempt(repository, ["worktree", "list", "--porcelain"])) ?? "");
    const defaultRef = await findDefaultRef(repository, listed[0]?.branch ?? null, options.defaultBranch);
    const checkedOut = new Set(listed.map((entry) => entry.branch).filter((branch): branch is string => branch !== null));
    for (const [index, entry] of listed.entries()) {
      if (entry.bare) continue;
      const report = await inspectWorktree(entry, index === 0, repository, repositoryKey, defaultRef, options);
      await addFolderRemoval(report, projectDir);
      worktrees.push(report);
    }
    if (defaultRef !== null) branches.push(...(await mergedBranches(repository, repositoryKey, defaultRef, checkedOut)));
  }
  return { worktrees, branches, emptyFolders: await emptyWorktreeFolders(projectDir) };
}

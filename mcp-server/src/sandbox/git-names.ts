import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync, type Dirent, type Stats } from "node:fs";
import { join, resolve, sep } from "node:path";
import { NotPlainFile, readPlain } from "../utils/plain-read.js";

/**
 * Where the repositories are in what a session of the host writes, and which names in them send git to
 * other hooks, settings or remotes. Git's working files stay writable: only these names are held, and
 * where one is absent something that changes nothing is put there for the run.
 */

export interface GitName {
  name: string;
  kind: "folder" | "file";
  /** What an absent file is placed with; empty without one. */
  content?: string;
}

/** Held in every git folder. A commondir of one dot names the folder itself, so git goes on with it, inside and outside; an empty one would stop git. */
export const HELD_GIT_NAMES: readonly GitName[] = [
  { name: "hooks", kind: "folder" },
  { name: "config", kind: "file" },
  { name: "commondir", kind: "file", content: ".\n" },
  { name: "config.worktree", kind: "file" },
  { name: "branches", kind: "folder" },
  { name: "remotes", kind: "folder" },
];

/** Held for each worktree a git folder knows of, where it is there, and placed where the kind says. */
export const HELD_WORKTREE_NAMES: readonly (GitName & { placed: boolean })[] = [
  { name: "commondir", kind: "file", placed: false },
  { name: "gitdir", kind: "file", placed: false },
  { name: "config.worktree", kind: "file", placed: true },
];

/** The folders of a git folder that hold git folders or what is held for one. */
const WORKTREES = "worktrees";
const MODULES = "modules";

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/** What stands at a path itself, a link not followed. */
export function lookedAt(path: string): Stats | "absent" | "closed" {
  try {
    return lstatSync(path);
  } catch (error) {
    return errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR" ? "absent" : "closed";
  }
}

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

const isBare = (names: ReadonlySet<string>): boolean => names.has("HEAD") && names.has("objects") && names.has("refs");

export interface FoundRepositories {
  /** Every folder that has a .git, or is a git folder itself. */
  repositories: string[];
  /** The folders that cannot be listed and could be opened again by a session, since they are the user's. */
  closed: string[];
}

/** Every repository in the folders, at any depth. No link is followed, and neither node_modules nor what git keeps in its own folders is entered. */
export function findRepositories(tops: readonly string[], isSkipped: (folder: string) => boolean): FoundRepositories {
  const repositories: string[] = [];
  const closed: string[] = [];
  const seen = new Set<string>();
  const walk = (folder: string): void => {
    if (seen.has(folder) || isSkipped(folder)) return;
    seen.add(folder);
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (errorCode(error) === "ENOENT") return;
      // Another account's folder is closed to the session as well.
      const found = lookedAt(folder);
      if (typeof found === "string" || found.uid === process.getuid?.()) closed.push(folder);
      return;
    }
    const names = new Set(entries.map((entry) => entry.name));
    const bare = isBare(names);
    if (names.has(".git") || bare) repositories.push(folder);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === ".git" || entry.name === "node_modules" || (bare && ["objects", "refs", "logs"].includes(entry.name))) continue;
      walk(join(folder, entry.name));
    }
  };
  for (const top of tops) walk(top);
  return { repositories, closed };
}

export interface GitPlaces {
  /** What is there and is held. */
  held: string[];
  /** What is not there and is placed for the run. */
  absent: (GitName & { path: string })[];
}

/** A place in a repository over which nothing can be laid: a link, or what cannot be looked at. */
export class Unguardable extends Error {
  constructor(
    readonly path: string,
    readonly target: string | undefined,
    readonly kind: "folder" | "file",
  ) {
    super(path);
  }
}

/** What stands at a place to be held, or nothing when it is absent. */
export function standing(path: string, kind: "folder" | "file"): Stats | undefined {
  const found = lookedAt(path);
  if (found === "closed") throw new Unguardable(path, undefined, kind);
  if (found === "absent") return undefined;
  if (found.isSymbolicLink()) throw new Unguardable(path, readlinkSync(path), kind);
  // A pipe, a socket or a device is never opened and nothing is laid on it.
  if (!found.isFile() && !found.isDirectory()) throw new Unguardable(path, undefined, kind);
  return found;
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    throw new Unguardable(folder, undefined, "folder");
  }
}

/** What a git folder holds that sends git elsewhere, with what its worktrees and submodules hold. */
function gitFolderPlaces(folder: string, places: GitPlaces): void {
  const hold = (parent: string, name: GitName, placed: boolean): void => {
    const path = join(parent, name.name);
    if (standing(path, name.kind) !== undefined) places.held.push(path);
    else if (placed) places.absent.push({ path, name: name.name, kind: name.kind, ...(name.content === undefined ? {} : { content: name.content }) });
  };
  for (const name of HELD_GIT_NAMES) hold(folder, name, true);
  const worktrees = join(folder, WORKTREES);
  if (standing(worktrees, "folder")?.isDirectory() === true) {
    for (const id of namesIn(worktrees)) {
      const worktree = join(worktrees, id);
      if (standing(worktree, "folder")?.isDirectory() !== true) continue;
      for (const name of HELD_WORKTREE_NAMES) hold(worktree, name, name.placed);
    }
  }
  // A submodule's name can have folders of its own, so a git folder is found at any depth.
  const modules = (parent: string): void => {
    for (const name of namesIn(parent)) {
      const path = join(parent, name);
      if (standing(path, "folder")?.isDirectory() !== true) continue;
      if (lookedAt(join(path, "HEAD")) === "absent") modules(path);
      else gitFolderPlaces(path, places);
    }
  };
  if (standing(join(folder, MODULES), "folder")?.isDirectory() === true) modules(join(folder, MODULES));
}

/** The git folder a .git file names, where it is one in what the session writes. */
function namedGitFolder(repository: string, file: string, written: readonly string[]): string | undefined {
  try {
    const named = /^gitdir: (.+?)\s*$/m.exec(readPlain(file))?.[1];
    if (named === undefined) return undefined;
    const folder = realpathSync(resolve(repository, named));
    return statSync(folder).isDirectory() && written.some((top) => isWithin(folder, top)) ? folder : undefined;
  } catch (error) {
    // A .git file that is not read may name any folder.
    if (error instanceof NotPlainFile) throw new Unguardable(file, undefined, "file");
    return undefined;
  }
}

/** Everything of a repository's git that is held or placed. Throws Unguardable where that cannot be done. */
export function gitPlaces(repository: string, written: readonly string[]): GitPlaces {
  const places: GitPlaces = { held: [], absent: [] };
  const names = new Set(namesIn(repository));
  const git = join(repository, ".git");
  const found = standing(git, "folder");
  // An empty git folder is no repository: the one another run placed, which is held as it is.
  if (found?.isDirectory() === true && namesIn(git).length === 0) places.held.push(git);
  else if (found?.isDirectory() === true) gitFolderPlaces(git, places);
  else if (found !== undefined) {
    places.held.push(git);
    const named = namedGitFolder(repository, git, written);
    if (named !== undefined) gitFolderPlaces(named, places);
  }
  if (isBare(names)) gitFolderPlaces(repository, places);
  return places;
}

/** Settings whose value git runs as a program, reads as one, or takes its hooks or more settings from. */
const PROGRAM_SETTINGS =
  /^(core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|alternaterefscommand)|sequence\.editor|diff\.external|diff\..+\.(command|textconv)|filter\..+\.(clean|smudge|process)|merge\..+\.driver|(diff|merge)tool\..+\.cmd|credential(\..+)?\.helper|gpg(\..+)?\.program|uploadpack\.packobjectshook|interactive\.difffilter|include(if\..+)?\.path|pager\..+|remote\..+\.(uploadpack|receivepack))$/;

/** The names, never a value, of the settings in a file of git's that name a program or another folder of hooks. The file is read here and no git is started on it. */
function programSettings(file: string): string[] {
  let text: string;
  try {
    text = readPlain(file);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const names: string[] = [];
  let section = "";
  for (const line of text.split("\n")) {
    const header = /^\s*\[\s*([^\s\]"]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (header !== null) section = header[2] === undefined ? header[1].toLowerCase() : `${header[1].toLowerCase()}.${header[2]}`;
    const entry = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(header === null ? line : line.slice(header[0].length));
    if (entry === null || section === "") continue;
    const name = `${section}.${entry[1].toLowerCase()}`;
    const value = (entry[2] ?? "").replace(/^"/, "");
    if ((name.startsWith("alias.") && value.startsWith("!")) || (PROGRAM_SETTINGS.test(name) && !(name === "core.fsmonitor" && /^(true|false)$/i.test(value)))) names.push(name);
  }
  return names;
}

/** The hooks in a git folder that git would run: the executable ones that are no sample. With isHeld no link is followed, and a link is named as it is. */
function hooksThatRun(gitFolder: string, isHeld: boolean): string[] {
  const hooks = join(gitFolder, "hooks");
  if (isHeld && lstatSync(hooks, { throwIfNoEntry: false })?.isSymbolicLink() === true) return ["hooks, which is a link"];
  let names: string[];
  try {
    names = readdirSync(hooks);
  } catch {
    return [];
  }
  return names.filter((name) => {
    const found = (isHeld ? lstatSync : statSync)(join(hooks, name), { throwIfNoEntry: false });
    return !name.endsWith(".sample") && (found?.isSymbolicLink() === true || (found?.isFile() === true && (found.mode & 0o111) !== 0));
  });
}

/** The links under a git folder that lead out of its repository, with where each leads. */
function linksOut(folder: string, repository: string, links: Map<string, string>): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) linksOut(path, repository, links);
    if (!entry.isSymbolicLink()) continue;
    let target: string;
    try {
      target = realpathSync(path);
    } catch {
      target = resolve(folder, readlinkSync(path));
    }
    if (!isWithin(target, repository)) links.set(path, target);
  }
}

export interface RepositoryLook {
  repositories: string[];
  links: Map<string, string>;
}

/** An empty .git is no repository: it is what a run places where there is none. */
const holdsGit = (repository: string): boolean => {
  const git = join(repository, ".git");
  const found = lookedAt(git);
  return typeof found === "string" || !found.isDirectory() || readdirSync(git).length > 0;
};

/** The repositories of what a session writes, and the links in their git folders that lead out of them. */
export function lookAtRepositories(written: readonly string[]): RepositoryLook {
  const repositories = findRepositories(written, () => false).repositories.filter(holdsGit);
  const links = new Map<string, string>();
  for (const repository of repositories) {
    const git = join(repository, ".git");
    const found = lookedAt(git);
    if (typeof found !== "string" && found.isDirectory()) linksOut(git, repository, links);
    else if (found === "absent") linksOut(repository, repository, links);
  }
  return { repositories, links };
}

/** What the person is told of a repository that was not there when a run began. */
function madeSentence(repository: string, written: readonly string[], isHeld: boolean): string {
  const git = join(repository, ".git");
  const found = lookedAt(git);
  let hooks: string[] = [];
  let settings: string[] = [];
  let unread: string | undefined;
  try {
    // Anything but a plain file and a folder is told as what could not be read, and never opened.
    standing(git, "folder");
    const folder = found === "absent" ? repository : typeof found !== "string" && found.isFile() ? namedGitFolder(repository, git, written) : git;
    hooks = folder === undefined ? [] : hooksThatRun(folder, isHeld);
    settings = folder === undefined ? [] : [...new Set(["config", "config.worktree"].flatMap((name) => programSettings(join(folder, name))))];
  } catch (error) {
    unread = `What of its git lies at ${error instanceof Unguardable || error instanceof NotPlainFile ? error.path : repository} could not be read.`;
  }
  const has = [
    ...(unread === undefined ? [] : [unread]),
    ...(hooks.length === 0 ? [] : [`It has a hook that would run: ${hooks.join(", ")}.`]),
    ...(settings.length === 0 ? [] : [`Its settings name a program or another folder of hooks: ${settings.join(", ")}.`]),
  ];
  return `A repository was made in this run: ${repository}. ${has.length === 0 ? "It has no hook that would run and no setting that names a program." : has.join(" ")} Look at its hooks and settings before running git there.`;
}

/**
 * One sentence for each repository and each link out of one that was not there at the start of a run.
 * With isHeld, for a run that sees little, nothing is told of what a link leads to.
 */
export function newSince(before: RepositoryLook, written: readonly string[], isHeld = false): string[] {
  const after = lookAtRepositories(written);
  const known = new Set(before.repositories);
  return [
    ...after.repositories.filter((repository) => !known.has(repository)).map((repository) => madeSentence(repository, written, isHeld)),
    ...[...after.links].filter(([path, target]) => before.links.get(path) !== target).map(([path, target]) => `${path} is a link that leads out of its repository, to ${isHeld ? readlinkSync(path) : target}: git run there writes through it. Look at it before running git there.`),
  ];
}

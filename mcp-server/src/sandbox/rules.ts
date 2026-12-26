import { accessSync, constants, existsSync, lstatSync, readdirSync, readlinkSync, realpathSync, statSync, type Stats } from "node:fs";
import { mkdir, open, readFile, readdir, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ENGINE_FOLDER, loadSettings, CODEBASES_FOLDER, ROOT_OVERRIDE_ENV } from "../config-root.js";
import { HEAVY_JOBS_DIR_ENV, resolveHeavyJobsDir } from "../heavy/settings.js";
import type { SignIn, WorkspaceFolder } from "../workspaces/model-setting.js";
import { CURSOR_COMMANDS_HOME, GEMINI_COMMANDS_HOME, HOST_SETTINGS_FILE, SKILLS_WRAPPER_HOME } from "../self-improving/host-folders.js";
import { AFTER_FOLDER } from "../rules/after.js";
import { readPlain } from "../utils/plain-read.js";
import { appendPlain } from "../utils/plain-write.js";
import { RULES_EVENTS_FILE } from "../rules/events.js";
import { RULES_NOTES_FILE } from "../rules/follow.js";
import { CALLED_FOLDER } from "../rules/moments.js";
import { PROPOSALS_FOLDER } from "../rules/proposals.js";
import { SECRET_INSTALL_FOLDERS } from "../secrets/list.js";
import { SLIPS_FOLDER } from "../rules/slips.js";
import { Unguardable, findRepositories, gitPlaces, lookedAt, standing, type GitPlaces } from "./git-names.js";

/**
 * What a sandboxed session may see and write, stated once as data. Nothing here knows the tool that
 * enforces it: an applier lays the paths in their order over an empty root, and the session sees
 * nothing else. Read-only: the system's programs and libraries, the folders of the programs a session
 * runs, the install and its workspaces. Writable: the working folder unless the job writes nothing
 * there or the session is the host's, which writes what a person at the install's root writes, the folders the job names, a temporary folder of its own, and of the CLI's own files only
 * what a session must write. The rest of the home is absent. What a host's CLI keeps where is its
 * adapter's knowledge, given here as data: a program with no adapter has no such files.
 */

export type Access = "read-only" | "writable";

export interface SandboxPath {
  /** Where the session sees it, as an absolute path. */
  path: string;
  access: Access;
  /** The folder outside that is shown at the path, when it is another: one of the session's own. */
  from?: string;
  /** The nearest path of the list that holds this one, which must be laid before it. */
  within?: string;
  /** A folder the starter makes before the sandbox is built, since it may not be there yet. */
  made?: true;
  /** With made: the path is a file, which the starter creates empty when it is not there. */
  file?: true;
  /** With file and placed: what the file is made with. */
  content?: string;
  /** A place that was not there: the starter makes the folder at the path itself for the run, and takes it away after while it is still empty and its own. */
  placed?: true;
  /** A folder laid on itself, which adds nothing to what may be written there: it is there so that the folder cannot be renamed or removed. */
  pin?: true;
  /** A folder the starter makes at the path itself, with those above it, and leaves: taking it away would lift it from a session still running. */
  stays?: true;
}

/** A folder the starter made at a placed path, told from one made later at the same path by its device and inode. */
export interface PlacedFolder {
  path: string;
  device: number;
  inode: number;
  /** When the file system says the thing was made, which outlasts the disk's number over a restart. */
  born?: number;
  /** Set for a placed file: what it was made with. */
  content?: string;
}

/** A link inside, standing where a program is looked for or where the system keeps a folder under another name. */
export interface SandboxLink {
  path: string;
  target: string;
}

/** The only way out of a sandbox: an address on its own loopback, which leads to a socket outside held by the starter. */
export interface SandboxDoor {
  name: string;
  port: number;
  socket: string;
}

export const DOOR_HOST = "127.0.0.1";

export interface SandboxDescription {
  /** Laid in this order over an empty root: each path comes after every path that holds it, so the later one wins where they meet. */
  paths: SandboxPath[];
  links: SandboxLink[];
  /** Files inside visible folders that read as nothing and cannot be written. */
  hidden: string[];
  /** What no link with a listed name may blank, since it guides or runs every session: folders, and the files directly in one folder. */
  spared?: { folders: string[]; filesOf?: string };
  /** For a session of the host, the folders it shares with others that run, which may change while its sandbox is built. */
  written?: string[];
  /** For a session of the host, the repositories it may write in, each of which can be shown read-only as a whole. */
  repositories?: string[];
  /** For a session of the host, the folders shown read-only as a whole. */
  whole?: string[];
  /** What the person is told about this run's view, one sentence each. */
  notes?: string[];
  /** Set for a session with a reach: its view is refused where it would take more mounts than the bound, and nothing is stepped down. */
  reach?: true;
  /** Folders beside the written ones whose mounts are checked inside. */
  checked?: string[];
  /** What the run's record says it writes, where that is more than what it is shown writable. */
  recorded?: string[];
  home: string;
  workingFolder: string;
  temporaryFolder: string;
  environment: Record<string, string>;
  doors: SandboxDoor[];
}

/** A program a session runs: where the path finds it, and the file it really is. */
export interface Program {
  name: string;
  foundAt: string;
  realPath: string;
}

/** Where a host's CLI keeps its own files in the home, which a sandboxed session needs a few of. */
export interface HostFiles {
  /** The program a session of this host runs, as the path finds it. */
  program: string;
  /** The variable that names the CLI's own folder; inside it names the folder the session is given. */
  folderVariable: string;
  /** The folder in the home when the variable names none. */
  folderInHome: string;
  /** What of the folder a later session of the person's own runs or obeys: seen, never changed. */
  kept: readonly string[];
  /** The subscription's sign-in, the one file of the person's folder a session writes. */
  signIn: string;
  /** Where in the folder the transcripts of a working folder are kept. */
  transcriptsOf: (workingFolder: string) => string;
}

export interface MachineFacts {
  home: string;
  /** The system's programs, libraries and configuration, as real folders. */
  systemFolders: string[];
  /** The system's folders that are links to others, such as a bin that is usr/bin. */
  systemLinks: SandboxLink[];
  programs: Program[];
  /** The files of the host whose CLI the session runs, and where its folder is on this machine. */
  host?: { files: HostFiles; folder: string };
  /** What decides where the machine's registry of heavy jobs is, as the starter's environment gives it. */
  heavyJobs?: { fromEnvironment: string | undefined; cacheBase: string };
}

export interface SandboxRequest {
  workingFolder: string;
  /** False for a job that writes nothing in its working folder. */
  writesWorkingFolder?: boolean;
  /** A session of the host, at the install's root: it writes what a person working there writes, and nothing that guards it. */
  isHostSession?: boolean;
  /**
   * A session at the install's root that only reads: it sees what a session of the host sees and writes
   * none of it. Of the install's records only those its hooks write stay writable, it has no registry
   * of heavy jobs, and nothing is placed in a repository.
   */
  readsOnly?: boolean;
  /** A folder outside that holds the session's conversation, shown where the CLI keeps the transcripts of the working folder. */
  transcriptsFolder?: string;
  /** The folders the job writes besides its working folder. */
  writable?: readonly string[];
  /** The folders the job reads besides what every session of its kind sees. */
  readable?: readonly string[];
  /** True for a session that is given the install's sign-in, limit and denials and sees nothing of the install, its workspaces, the machine's registry of heavy jobs or the person's own settings of the host. */
  withoutInstall?: boolean;
  /** A command of Duncan's own, for which the starter keeps nothing in the working folder: what stands there under such a name is the folder's. */
  isCommand?: boolean;
  /** The session's own settings file, whose folder it reads and cannot change. */
  settingsFile?: string;
  /** A folder of the session's own outside, on disk, made by the starter: it holds the temporary folder and the CLI's records. */
  sessionFolder: string;
  signIn: SignIn;
  doors?: readonly SandboxDoor[];
  /** The variables the session is given, which the sandbox's own complete. */
  environment?: Record<string, string>;
  /** Files of the starter's own the command is run through, such as the program inside, read-only. */
  starterFiles?: readonly string[];
  /** A session with a reach: it is shown these folders and its working folder, which is its own, and nothing else of the install. No other kind of session goes with it. */
  reach?: SessionReach;
}

export interface Reach {
  /** Folders read, each by its real full path. */
  read: readonly string[];
  /** Folders written, which can be read too. */
  write: readonly string[];
}

export interface SessionReach extends Reach {
  /** The engine's program folder in use, of which the built program, its packages and their description are shown. */
  engine: string;
  /** The session's two folders for what it asks the person: the one it writes and the one it reads. */
  asking?: { asked: string; answers: string };
  /** Finishes the view of a host's session, which says what a reach may write. */
  finish: FinishView;
}

/** The search for the files of secrets, which finishes a view. It is handed in, since its module builds on this one. */
export type FinishView = (description: SandboxDescription) => SandboxDescription;

export interface SandboxInstall {
  rootDir: string;
  workspaces: readonly WorkspaceFolder[];
}

/** The programs every session may run beside its host's CLI: node for Duncan's hooks, and git. */
export const SESSION_PROGRAMS = ["node", "git"] as const;

const SYSTEM_FOLDERS = ["/usr", "/etc", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];

const TEMPORARY_FOLDER = "/tmp";

const OWN_HEAVY_JOBS_FOLDER = "heavy-jobs";

/**
 * What the hooks of an install write, and the commands an agent runs on the rules, which a session run in the install must be able to write: the log
 * of activity (and the context sensor's state beside it, written through a file renamed over the old
 * one, so the folder), the count of the memory reminders said, the record of what the rules refused,
 * asked, said and could not judge (the file alone), the guard's notes for the look after a shell step and
 * the lists of the rules a step called past what a hook's text can name, each read back by its own step
 * or listener only, the slips of a conversation that wait to be said to it, the saved proposals, which
 * are kept only by the person's yes to their text as it then stands, and the lines of the person's word
 * on a rule; the rest of the rules' folder stays read-only, the list of the repositories that have the
 * hook for commit messages among it, since that hook is put in outside. Everything else the install holds
 * stays read-only, for a reason each: the count of spending and the limit say what a session may
 * spend, the known failures sit beside what the tests passed (assistant/tests), the records of the
 * reviews (assistant/reviews) are read by the release build, so a session that could write one could
 * forge one, the index of the graph is read back into the person's own sessions, the host's records
 * (assistant/host) say where the person's host is and, later, which sessions it runs and what was
 * approved, so a session that could write them could point the person at another host or alter an
 * approval, and the settings, hooks and engine run later outside.
 */
/**
 * Files the starter keeps in a session's working folder to know its process, which a stop reads to end
 * the session's group: the session sees them and cannot change them, since a number put there by a
 * session would be the number a later stop ends. Shown only where the starter made one.
 */
export const STARTER_FILES_IN_WORKING_FOLDER: readonly string[] = ["agent.pid"];

export const HOOK_RECORD_FOLDERS: readonly string[] = ["assistant/activity", AFTER_FOLDER, CALLED_FOLDER, SLIPS_FOLDER, PROPOSALS_FOLDER];
export const HOOK_RECORD_FILES: readonly string[] = ["assistant/self-improving/reminder-uses.jsonl", RULES_EVENTS_FILE, RULES_NOTES_FILE];

export const realPathOf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

const isWithin = (path: string, folder: string): boolean => folder === "/" || path === folder || path.startsWith(`${folder}${sep}`);

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Where the path finds a program, as a shell would. */
export function findProgram(name: string, searchPath: string | undefined): Program | undefined {
  for (const folder of (searchPath ?? "").split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    const foundAt = join(folder, name);
    if (isExecutable(foundAt)) return { name, foundAt, realPath: realPathOf(foundAt) };
  }
  return undefined;
}

/** This machine's facts, from its file system and the starter's environment, for a session that runs the CLI of the given host or none. */
export function machineFacts(environment: NodeJS.ProcessEnv = process.env, home: string = homedir(), hostFiles?: HostFiles): MachineFacts {
  const systemFolders: string[] = [];
  const systemLinks: SandboxLink[] = [];
  for (const folder of SYSTEM_FOLDERS) {
    try {
      if (lstatSync(folder).isSymbolicLink()) systemLinks.push({ path: folder, target: readlinkSync(folder) });
      else systemFolders.push(folder);
    } catch {
      // A folder this system does not have.
    }
  }
  const names = [...(hostFiles === undefined ? [] : [hostFiles.program]), ...SESSION_PROGRAMS];
  const programs = names.map((name) => findProgram(name, environment.PATH)).filter((program) => program !== undefined);
  const heavyJobs = { fromEnvironment: environment[HEAVY_JOBS_DIR_ENV], cacheBase: environment.XDG_CACHE_HOME || join(home, ".cache") };
  if (hostFiles === undefined) return { home, systemFolders, systemLinks, programs, heavyJobs };
  const configured = environment[hostFiles.folderVariable];
  const folder = configured !== undefined && isAbsolute(configured) ? resolve(configured) : join(home, hostFiles.folderInHome);
  return { home, systemFolders, systemLinks, programs, host: { files: hostFiles, folder }, heavyJobs };
}

/** The folder a program lives in: the installation a bin folder belongs to, so that what it loads beside itself is there. */
export function programFolder(realPath: string): string {
  const folder = dirname(realPath);
  return basename(folder) === "bin" ? dirname(folder) : folder;
}

interface Candidate extends SandboxPath {
  /** Higher wins where two name the same path. */
  rank: number;
}

const RANK = { readOnly: 0, writable: 1, guarded: 2, kept: 3, own: 4 } as const;

/** One entry per path, the one of higher rank; an entry that adds nothing to the one that holds it is left out; each is given what holds it. */
/** What is laid at a path or at the nearest folder above it, the top of the file system aside. */
function nearest<T>(byPath: ReadonlyMap<string, T>, path: string): T | undefined {
  for (let folder = path; folder !== dirname(folder); folder = dirname(folder)) {
    const found = byPath.get(folder);
    if (found !== undefined) return found;
  }
  return undefined;
}

function ordered(candidates: Candidate[]): SandboxPath[] {
  const byPath = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const present = byPath.get(candidate.path);
    if (present === undefined || candidate.rank > present.rank) byPath.set(candidate.path, candidate);
  }
  const depth = (path: string): number => (path === "/" ? 0 : path.split(sep).length);
  const sorted = [...byPath.values()].sort((first, second) => depth(first.path) - depth(second.path) || first.path.localeCompare(second.path));
  const kept: SandboxPath[] = [];
  const keptByPath = new Map<string, SandboxPath>();
  for (const candidate of sorted) {
    const entry: SandboxPath = {
      path: candidate.path,
      access: candidate.access,
      ...(candidate.from === undefined ? {} : { from: candidate.from }),
      ...(candidate.made === undefined ? {} : { made: candidate.made }),
      ...(candidate.file === undefined ? {} : { file: candidate.file }),
      ...(candidate.content === undefined ? {} : { content: candidate.content }),
      ...(candidate.placed === undefined ? {} : { placed: candidate.placed }),
      ...(candidate.pin === undefined ? {} : { pin: candidate.pin }),
      ...(candidate.stays === undefined ? {} : { stays: candidate.stays }),
    };
    const holder = nearest(keptByPath, entry.path);
    const isRedundant = holder !== undefined && holder.from === undefined && entry.from === undefined && entry.made === undefined && entry.pin === undefined && holder.access === entry.access;
    if (isRedundant) continue;
    const laid = holder === undefined ? entry : { ...entry, within: holder.path };
    kept.push(laid);
    keptByPath.set(laid.path, laid);
  }
  return kept;
}

/**
 * Whether a person also works in the folder: the install and every workspace are theirs. The folders
 * Duncan makes for its own sessions (a night's jobs, a benchmark's runs) are kept outside every
 * repository by the runners, so they are never among them.
 */
export function isPersonsFolder(install: SandboxInstall | undefined, workingFolder: string): boolean {
  if (install === undefined) return false;
  return [install.rootDir, ...install.workspaces.map((workspace) => workspace.dir)].some((folder) => isWithin(realPathOf(workingFolder), realPathOf(folder)));
}

/** The CLI's own files: its folder one of the session's own, so its records and its file of state are its alone and the person's are not seen; laid over it, what is kept read-only, the transcripts of the working folder, and on the subscription the sign-in. */
function hostCandidates(host: NonNullable<MachineFacts["host"]>, workingFolder: string, ownFolder: string, signIn: SignIn, isPersonsFolder: boolean, conversationFolder: string | undefined, showsKept: boolean): Candidate[] {
  const { files, folder } = host;
  const transcripts = join(folder, files.transcriptsOf(workingFolder));
  // Where a person also works, the real folder holds their own conversations: the session's go to the folder it names, or to its own folder and are dropped with it.
  const shownFrom = conversationFolder ?? (isPersonsFolder ? undefined : transcripts);
  const transcriptsFolder: Candidate[] = shownFrom === undefined ? [] : [{ path: transcripts, access: "writable", from: shownFrom, made: true, rank: RANK.kept }];
  const signInFile = join(folder, files.signIn);
  return [
    { path: folder, access: "writable", from: ownFolder, made: true, rank: RANK.own },
    ...(showsKept ? files.kept : [])
      .map((name) => join(folder, name))
      .filter((path) => existsSync(path))
      .map((path): Candidate => ({ path, access: "read-only", from: realPathOf(path), rank: RANK.kept })),
    ...transcriptsFolder,
    ...(signIn === "subscription" && existsSync(signInFile) ? [{ path: signInFile, access: "writable" as const, from: realPathOf(signInFile), rank: RANK.kept }] : []),
  ];
}

/** Of the records above, those that only a command writes, and no hook: a session that only reads has no shell to run one. */
const COMMAND_RECORDS: readonly string[] = [PROPOSALS_FOLDER, RULES_NOTES_FILE];

/** The records the install's hooks write, for a session run in the install itself, where the hooks find their root; a session elsewhere has no hook of the install. */
function hookRecords(install: SandboxInstall | undefined, workingFolder: string, readsOnly: boolean): Candidate[] {
  if (install === undefined || realPathOf(install.rootDir) !== workingFolder) return [];
  const root = realPathOf(install.rootDir);
  const isWritten = (record: string): boolean => !readsOnly || !COMMAND_RECORDS.includes(record);
  return [
    ...HOOK_RECORD_FOLDERS.filter(isWritten).map((folder): Candidate => ({ path: join(root, folder), access: "writable", made: true, rank: RANK.writable })),
    ...HOOK_RECORD_FILES.filter(isWritten).map((file): Candidate => ({ path: join(root, file), access: "writable", made: true, file: true, rank: RANK.writable })),
  ];
}

/** The folders of settings and hooks the product generates for the hosts it supports, as their top folders. */
const HOSTS_FOLDERS: readonly string[] = [...new Set([HOST_SETTINGS_FILE, SKILLS_WRAPPER_HOME, GEMINI_COMMANDS_HOME, CURSOR_COMMANDS_HOME].map((path) => path.split("/")[0]))];

const SCRATCH_FOLDER = join(".ai", "scratch");

/** The folders in a folder, a link to a folder among them; an entry that cannot be looked at is left out by itself. */
const childFolders = (folder: string): string[] => {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names.map((name) => join(folder, name)).filter((path) => isFolder(path));
};

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

const errorCode = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

/** Why nothing can be laid over a place in a repository, as the person is told it. */
function whyWhole(repository: string, { path, target, kind }: Unguardable): string {
  if (target === undefined) return `${path} could not be looked at, so ${path === repository ? "it" : repository} is read-only for this run.`;
  const instead = kind === "file" ? "A real file there makes the repository writable again." : "A real folder there makes the repository writable again; the files in that folder may be links.";
  return `${repository} is read-only for this run: ${path} is a link to ${target}, which the session could put something else in place of. ${instead}`;
}

/** The hosts' folders and what of git is held in a repository, and what is placed where one is absent. A repository where that cannot be done answers with the reason. */
function guardsOf(repository: string, written: readonly string[], takesGit: boolean): GitPlaces | string {
  try {
    const places = gitPlaces(repository, written);
    for (const name of HOSTS_FOLDERS) {
      const path = join(repository, name);
      if (standing(path, "folder") === undefined) places.absent.push({ path, name, kind: "folder" });
      else places.held.push(path);
    }
    // A repository with no git at all could be given one whole.
    const git = join(repository, ".git");
    if (takesGit && lookedAt(git) === "absent") places.absent.push({ path: git, name: ".git", kind: "folder" });
    return places;
  } catch (error) {
    if (error instanceof Unguardable) return whyWhole(repository, error);
    throw error;
  }
}

interface Codebases {
  folders: string[];
  notes: string[];
  /** Set when the folder of codebases itself cannot be listed. */
  isClosed: boolean;
}

/** The codebases to guard. A link there stands where a session writes, so it is followed only to a folder inside what a session writes. */
function codebasesOf(codebases: string, written: readonly string[], shown: readonly string[]): Codebases {
  const closed: Codebases = { folders: [], notes: [`${codebases} could not be looked at, so it is read-only for this run.`], isClosed: true };
  let names: string[];
  try {
    names = readdirSync(codebases);
  } catch (error) {
    return errorCode(error) === "ENOENT" ? { folders: [], notes: [], isClosed: false } : closed;
  }
  const folders: string[] = [];
  const notes: string[] = [];
  for (const name of names) {
    const path = join(codebases, name);
    const found = lookedAt(path);
    if (found === "closed") return closed;
    if (found === "absent") continue;
    if (found.isDirectory()) folders.push(path);
    if (!found.isSymbolicLink()) continue;
    try {
      const target = realpathSync(path);
      if (!statSync(target).isDirectory()) continue;
      if (written.some((area) => target !== area && isWithin(target, area))) folders.push(target);
      else if (!shown.some((folder) => isWithin(target, folder))) notes.push(`The session cannot see ${path}: it is a link to ${readlinkSync(path)}, outside the install. A checkout or a worktree inside ${codebases} can be seen.`);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") notes.push(`${path}, a link to ${readlinkSync(path)}, could not be looked at, so the session does not follow it.`);
    }
  }
  return { folders, notes, isClosed: false };
}

const EMPTY_FOLDER = "empty";

/** The session's own files a placed file is shown from, one for each content. */
const placedFrom = (sessionFolder: string, content: string): string => join(sessionFolder, content === "" ? "placed-empty" : "placed-dot");

/**
 * A host's session writes the workspaces, the codebases and the scratch folder, as a person at the root
 * does; the root itself, and with it assistant and the files at its top, stays read-only. Laid over what
 * it writes, and read-only: the engine, and in every repository there, at any depth, the hosts' folders
 * and the names that send git elsewhere; where one of these is absent, something of the session's own
 * that changes nothing is shown there, so that nothing can be made in its place. A repository where
 * that cannot be laid is read-only whole.
 */
function hostSessionCandidates(install: SandboxInstall, sessionFolder: string): { candidates: Candidate[]; notes: string[]; written: string[]; repositories: string[]; whole: string[]; held: string[] } {
  const root = realPathOf(install.rootDir);
  const codebases = realPathOf(join(root, CODEBASES_FOLDER));
  const workspaces = install.workspaces.map((workspace) => realPathOf(workspace.dir));
  const written = [...workspaces, codebases, realPathOf(join(root, SCRATCH_FOLDER))];
  const found = codebasesOf(codebases, written, [root, ...workspaces]);
  const engines = childFolders(join(root, ENGINE_FOLDER)).map(realPathOf);
  const inEngine = (folder: string): boolean => engines.some((engine) => isWithin(folder, engine));
  const whole: string[] = found.isClosed ? [codebases] : [];
  const walked = findRepositories(written, (folder) => inEngine(folder) || whole.includes(folder));
  // The workspaces and the first level of codebases are guarded whether or not there is a git in them.
  const first = new Set([...workspaces, ...found.folders]);
  const notes = [...found.notes];
  const guards: GitPlaces[] = [];
  const guardable: string[] = [];
  // A repository the engine is seen through is read-only whole, so nothing is guarded or placed in it. Outer before inner, so that what a whole one holds is not looked at.
  for (const repository of [...new Set([...first, ...walked.repositories])].filter((folder) => !inEngine(folder)).sort((one, other) => one.length - other.length || one.localeCompare(other))) {
    if (whole.some((folder) => isWithin(repository, folder))) continue;
    const places = guardsOf(repository, written, first.has(repository));
    if (typeof places === "string") {
      notes.push(places);
      whole.push(repository);
      continue;
    }
    guards.push(places);
    guardable.push(repository);
  }
  for (const folder of walked.closed) {
    if (whole.some((other) => isWithin(folder, other))) continue;
    notes.push(`${folder} could not be looked at, so it is read-only for this run.`);
    whole.push(folder);
  }
  const absent = guards.flatMap((places) => places.absent);
  const candidates: Candidate[] = [
    ...[...workspaces, ...(existsSync(codebases) ? [codebases] : [])].map((path): Candidate => ({ path, access: "writable", rank: RANK.writable })),
    { path: join(root, SCRATCH_FOLDER), access: "writable", made: true, rank: RANK.writable },
    ...[...engines, ...whole, ...guards.flatMap((places) => places.held)].map((path): Candidate => ({ path, access: "read-only", rank: RANK.guarded })),
    ...absent.map(({ path, kind, content = "" }): Candidate => ({ path, access: "read-only", from: kind === "folder" ? join(sessionFolder, EMPTY_FOLDER) : placedFrom(sessionFolder, content), made: true, placed: true, ...(kind === "folder" ? {} : { file: true, content }), rank: RANK.guarded })),
  ];
  return { candidates, notes, written, repositories: guardable, whole, held: guards.flatMap((places) => places.held) };
}

/** What a session that only reads is shown beside the root and the workspaces: what a session of the host sees and may lie elsewhere, all of it read-only. */
function readersView(install: SandboxInstall): { folders: string[]; notes: string[] } {
  const root = realPathOf(install.rootDir);
  const codebases = join(root, CODEBASES_FOLDER);
  const workspaces = install.workspaces.map((workspace) => realPathOf(workspace.dir));
  const folders = [codebases, join(root, SCRATCH_FOLDER), ...childFolders(join(root, ENGINE_FOLDER))].filter(isFolder);
  return { folders, notes: codebasesOf(realPathOf(codebases), [realPathOf(codebases), ...workspaces], [root, ...workspaces]).notes };
}

/** The folders of the install a session that only reads is allowed to read: each as it is written here and by its real path, since either form can be asked for. */
export function foldersAReaderSees(install: SandboxInstall): string[] {
  const codebases = join(install.rootDir, CODEBASES_FOLDER);
  const written = [install.rootDir, ...install.workspaces.map((workspace) => workspace.dir), codebases, join(install.rootDir, SCRATCH_FOLDER), ...childFolders(join(install.rootDir, ENGINE_FOLDER))];
  return [...new Set(written.flatMap((folder) => [resolve(folder), realPathOf(folder)]))];
}

/**
 * The folders of the install no session reads: an empty folder of the session's own lies over each whole,
 * since the hidden files are found once at the start and a table written later would be seen.
 */
function keptFromEverySession(install: SandboxInstall, sessionFolder: string): Candidate[] {
  const root = realPathOf(install.rootDir);
  return SECRET_INSTALL_FOLDERS.map((folder): Candidate => ({ path: realPathOf(join(root, folder)), access: "read-only", from: join(sessionFolder, EMPTY_FOLDER), made: true, stays: true, rank: RANK.guarded }));
}

/** The sandbox a session gets, from the install, the session's request and the machine's facts. Its hidden files are added by the search for secrets files. */
export function describeSandbox(install: SandboxInstall | undefined, request: SandboxRequest, facts: MachineFacts): SandboxDescription {
  if (request.reach !== undefined) return describeReach(install, request, request.reach, facts);
  const readOnly = (path: string): Candidate => ({ path: realPathOf(path), access: "read-only", rank: RANK.readOnly });
  const writable = (path: string): Candidate => ({ path: realPathOf(path), access: "writable", rank: RANK.writable });

  const workingFolder = realPathOf(request.workingFolder);
  const isHostSession = request.isHostSession === true && install !== undefined;
  const readsOnly = request.readsOnly === true && install !== undefined;
  const writesWorkingFolder = request.writesWorkingFolder !== false && !isHostSession && !readsOnly;
  const seenInstall = request.withoutInstall === true ? undefined : install;
  // The registry of heavy jobs is the machine's, shared by every session and the night: where the install's settings and the environment put it.
  const sharedHeavyJobsFolder = realPathOf(resolveHeavyJobsDir(install === undefined ? undefined : loadSettings(install.rootDir).heavyJobsDir, facts.heavyJobs?.fromEnvironment, facts.heavyJobs?.cacheBase ?? join(facts.home, ".cache")));
  // Its entries name the folders and commands of other jobs, so a session that is not shown the install keeps one of its own.
  const heavyJobsFolder = request.withoutInstall === true ? join(TEMPORARY_FOLDER, OWN_HEAVY_JOBS_FOLDER) : sharedHeavyJobsFolder;
  const ownCliFolder = join(request.sessionFolder, "cli");
  const ownTemporary = join(request.sessionFolder, "tmp");

  const hostSession = isHostSession ? hostSessionCandidates(install, request.sessionFolder) : undefined;
  const reader = readsOnly ? readersView(install) : undefined;

  const candidates: Candidate[] = [
    ...facts.systemFolders.map(readOnly),
    ...facts.programs.map((program) => readOnly(programFolder(program.realPath))),
    ...(seenInstall === undefined ? [] : [readOnly(seenInstall.rootDir), ...seenInstall.workspaces.map((workspace) => readOnly(workspace.dir))]),
    ...(request.starterFiles ?? []).map(readOnly),
    ...(request.readable ?? []).map(readOnly),
    ...(request.settingsFile === undefined ? [] : [readOnly(dirname(request.settingsFile))]),
    writesWorkingFolder ? writable(workingFolder) : readOnly(workingFolder),
    ...(writesWorkingFolder && request.isCommand !== true ? STARTER_FILES_IN_WORKING_FOLDER.map((name) => join(workingFolder, name)).filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true).map((path): Candidate => ({ path, access: "read-only", rank: RANK.own })) : []),
    ...(hostSession?.candidates ?? []),
    ...(reader?.folders ?? []).map(readOnly),
    ...hookRecords(seenInstall, workingFolder, readsOnly),
    ...(seenInstall === undefined ? [] : keptFromEverySession(seenInstall, request.sessionFolder)),
    ...(request.withoutInstall === true || readsOnly ? [] : [{ path: heavyJobsFolder, access: "writable" as const, made: true as const, rank: RANK.writable }]),
    ...(request.writable ?? []).map(writable),
    { path: TEMPORARY_FOLDER, access: "writable", from: ownTemporary, made: true, rank: RANK.own },
    ...(facts.host === undefined ? [] : hostCandidates(facts.host, workingFolder, ownCliFolder, request.signIn, isPersonsFolder(install, workingFolder), request.transcriptsFolder === undefined ? undefined : realPathOf(request.transcriptsFolder), request.withoutInstall !== true)),
  ];
  const paths = ordered(candidates);

  // Seen only where the deepest path over it shows the same folder outside, not one of the session's own.
  const isSeen = (path: string): boolean => {
    const holder = [...paths].reverse().find((entry) => isWithin(path, entry.path));
    return holder !== undefined && (holder.from === undefined || holder.from === holder.path);
  };
  const programLinks = facts.programs.filter((program) => program.foundAt !== program.realPath && !isSeen(program.foundAt)).map((program) => ({ path: program.foundAt, target: program.realPath }));

  const root = install === undefined ? undefined : realPathOf(install.rootDir);
  const host = facts.host;
  const spared = [
    ...facts.systemFolders,
    ...facts.programs.map((program) => programFolder(program.realPath)),
    ...(host === undefined ? [] : host.files.kept.map((name) => realPathOf(join(host.folder, name)))),
    ...(root === undefined ? [] : [...childFolders(join(root, ENGINE_FOLDER)).map(realPathOf), ...[...HOSTS_FOLDERS, ".ai"].map((name) => join(root, name))]),
  ];

  return holdFolders({
    paths,
    links: [...facts.systemLinks, ...programLinks],
    hidden: [],
    spared: { folders: spared, ...(root === undefined ? {} : { filesOf: root }) },
    notes: hostSession?.notes ?? reader?.notes ?? [],
    ...(hostSession === undefined ? {} : { written: hostSession.written, repositories: hostSession.repositories, whole: hostSession.whole }),
    home: facts.home,
    workingFolder,
    temporaryFolder: TEMPORARY_FOLDER,
    // The sandbox's own win: the CLI is held to the folder it is given, and its file of state with it.
    // Named so that a heavy job inside counts itself where the starter's registry is, whatever the environment of the starter was.
    environment: { ...request.environment, [HEAVY_JOBS_DIR_ENV]: heavyJobsFolder, HOME: facts.home, TMPDIR: TEMPORARY_FOLDER, ...(facts.host === undefined ? {} : { [facts.host.files.folderVariable]: facts.host.folder }) },
    doors: [...(request.doors ?? [])],
  }, []);
}

/** The most mounts a sandbox is given: bubblewrap takes some 2,900, and the time it takes grows with the square of their number, 1.6 seconds at 1,500. */
export const MOUNT_BOUND = 1500;

/** The folders between the tops of what is written and each thing laid over it, where the session may write them. */
function foldersAbove(paths: readonly SandboxPath[], targets: readonly string[], written: readonly string[]): string[] {
  const entries = new Map(paths.map((entry) => [entry.path, entry.access]));
  const folders = new Set<string>();
  for (const target of targets) {
    for (let folder = dirname(target); written.some((top) => folder !== top && isWithin(folder, top)); folder = dirname(folder)) {
      if (!entries.has(folder) && nearest(entries, folder) === "writable") folders.add(folder);
    }
  }
  return [...folders];
}

/** The entries with every folder on the way to a guard or a hidden file laid on itself. */
function pinned(entries: readonly SandboxPath[], hidden: readonly string[], written: readonly string[]): SandboxPath[] {
  const overlaid = entries.filter((entry) => entry.access === "read-only").map((entry) => entry.path);
  const pins = foldersAbove(entries, [...overlaid, ...hidden], written).map((path): Candidate => ({ path, access: "writable", pin: true, rank: RANK.writable }));
  return ordered([...entries.map((entry): Candidate => ({ ...entry, rank: RANK.writable })), ...pins]);
}

/** The mounts that are left, by their paths in order, so that those within a folder lie together. */
class Mounts {
  private readonly paths: string[];
  private readonly gone = new Set<string>();
  count: number;

  constructor(laid: readonly SandboxPath[], besides: number) {
    this.paths = laid.map((entry) => entry.path).sort();
    this.count = this.paths.length + besides;
  }

  within(folder: string): string[] {
    let low = 0;
    let high = this.paths.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.paths[middle] < folder) low = middle + 1;
      else high = middle;
    }
    const found: string[] = [];
    for (let at = low; at < this.paths.length && this.paths[at].startsWith(folder); at += 1) if (isWithin(this.paths[at], folder) && !this.gone.has(this.paths[at])) found.push(this.paths[at]);
    return found;
  }

  /** One mount in place of all those within a folder; the first of them, the folder's own where it has one, stands for it. */
  stepDown(within: readonly string[]): void {
    for (const path of within.slice(1)) this.gone.add(path);
    this.count -= within.length - 1;
  }
}

const NAMED_FOLDERS = 3;

/** Which repositories and folders are read-only as a whole so that the mounts stay within the bound, and what the person is told of it. */
function steppedDown(description: SandboxDescription, laid: readonly SandboxPath[], hidden: number, written: readonly string[]): { folders: Set<string>; notes: string[] } {
  const mounts = new Mounts(laid, hidden);
  const byPath = new Map(laid.map((entry) => [entry.path, entry]));
  const depth = (path: string): number => path.split(sep).length;
  const isPlain = (folder: string): boolean => {
    if (written.includes(folder)) return false;
    const inside = mounts.within(folder).filter((path) => byPath.get(path)?.pin !== true);
    return inside.length > 0 && inside.every((path) => byPath.get(path)?.placed === true);
  };
  const deepestFirst = [...(description.repositories ?? [])].sort((first, second) => depth(second) - depth(first) || first.localeCompare(second));
  // A folder that holds only what was placed for the run, with no git and no hosts' folder of its own, is the least to lose.
  const plain = new Set(deepestFirst.filter(isPlain));
  const folders = new Set<string>();
  const areas: string[] = [];
  const stepDown = (repositories: Iterable<string>): void => {
    for (const repository of repositories) {
      if (mounts.count <= MOUNT_BOUND) return;
      const within = mounts.within(repository);
      if (within.length < 2) continue;
      mounts.stepDown(within);
      folders.add(repository);
    }
  };
  // Where one mount each is still too many, the folder that holds the most of them is read-only as a whole.
  const stepDownHolding = (): void => {
    while (mounts.count > MOUNT_BOUND) {
      const held = new Map<string, number>();
      for (const folder of folders) held.set(dirname(folder), (held.get(dirname(folder)) ?? 0) + 1);
      const [area] = [...held].sort((first, second) => second[1] - first[1])[0] ?? [];
      if (area === undefined || !written.some((top) => isWithin(area, top))) return;
      const within = mounts.within(area);
      if (within.length < 2) return;
      mounts.stepDown(within);
      for (const folder of folders) if (isWithin(folder, area)) folders.delete(folder);
      folders.add(area);
      areas.push(area);
    }
  };
  stepDown(plain);
  stepDownHolding();
  stepDown(deepestFirst.filter((folder) => !plain.has(folder) && !areas.some((area) => isWithin(folder, area))));
  stepDownHolding();
  const whole = [...folders].filter((folder) => !areas.includes(folder));
  const empty = whole.filter((folder) => plain.has(folder)).sort();
  const named = `${empty.slice(0, NAMED_FOLDERS).join(", ")}${empty.length > NAMED_FOLDERS ? ` and ${empty.length - NAMED_FOLDERS} more` : ""}`;
  return {
    folders,
    notes: [
      ...areas.map((area) => `${area} is read-only for this run: it holds more folders than the sandbox takes mounts for. Remove the ones that are not needed.`),
      ...(empty.length === 0 ? [] : [`${empty.length} folder(s) without a repository are read-only for this run: the sandbox would need more mounts than it takes. They are ${named}.`]),
      ...whole.filter((folder) => !plain.has(folder)).map((folder) => `${folder} is read-only for this run: the sandbox would need more mounts than it takes.`),
    ],
  };
}

/**
 * The description of a session of the host with every folder on the way to a guard, a placed folder or a
 * hidden file laid on itself, writable, before what it holds: nothing above them can then be moved away
 * and made anew. Where that would take more mounts than the bound, folders are shown read-only as a
 * whole: those without a repository first, then repositories, the deepest first, and then what holds
 * them. Any other description is answered as it is.
 */
export function holdFolders(description: SandboxDescription, hidden: readonly string[]): SandboxDescription {
  const written = description.written;
  if (written === undefined) return description;
  const entries: SandboxPath[] = description.paths.filter((entry) => entry.pin === undefined);
  const paths = pinned(entries, hidden, written);
  const notes = description.notes ?? [];
  if (paths.length + hidden.length <= MOUNT_BOUND) return { ...description, paths, notes: [...notes] };
  if (description.reach === true) throw tooManyMounts(description, paths, hidden);
  const { folders, notes: said } = steppedDown(description, paths, hidden.length, written);
  const isSteppedDown = (path: string): boolean => {
    for (let folder = path; folder !== dirname(folder); folder = dirname(folder)) if (folders.has(folder)) return true;
    return false;
  };
  const left = [...entries.filter((entry) => !isSteppedDown(entry.path)), ...[...folders].map((path): SandboxPath => ({ path, access: "read-only" }))];
  return { ...description, paths: pinned(left, hidden, written), notes: [...notes, ...said] };
}

/** The refusal of a reach that would take more mounts than the bound, naming the written folder that holds the most of them. */
function tooManyMounts(description: SandboxDescription, paths: readonly SandboxPath[], hidden: readonly string[]): ReachRefused {
  const held = [...(description.written ?? []), ...(description.checked ?? [])].map((folder) => ({ folder, count: [...paths.map((entry) => entry.path), ...hidden].filter((path) => isWithin(path, folder)).length }));
  const [most] = held.sort((first, second) => second.count - first.count);
  return new ReachRefused(`This reach needs ${paths.length + hidden.length} mounts and the sandbox takes ${MOUNT_BOUND}. Name fewer folders, or folders that hold fewer repositories${most === undefined ? "" : `: the most are in ${most.folder}`}.`);
}

/** A reach that no session is started with; its message says why. */
export class ReachRefused extends Error {}

/** The most folders a reach names. */
export const MAX_REACH_FOLDERS = 50;

const SESSIONS_FOLDER = join("assistant", "host", "sessions");

const NO_SESSION_SEES = "is, holds or lies in a place no session is given";

/** A path by its real form as far as it is there, with every link followed, so that what a link leads to is judged though nothing is there. */
function followed(path: string, links = 0): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    if (parent === path) return path;
    const at = join(followed(parent, links), basename(path));
    if (links > 40 || lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink() !== true) return at;
    return followed(resolve(dirname(at), readlinkSync(at)), links + 1);
  }
}

type HostGuards = ReturnType<typeof hostSessionCandidates>;

/** Why one folder cannot be named, or its real path. What it says of a path outside the install is the same whether anything is there or not. */
function judgeFolder(install: SandboxInstall, folder: string, use: "read" | "write", engine: string, host: HostGuards, hostView: SandboxDescription): { path: string } | { refused: string } {
  const refused = (why: string): { refused: string } => ({ refused: `${folder} ${why}` });
  if (!isAbsolute(folder)) return refused("is not a full path: a folder of a reach is named by its full path.");
  if (folder.split(sep).includes("..")) return refused(`climbs with "..": name the folder itself.`);
  const root = realPathOf(install.rootDir);
  let path: string;
  try {
    path = followed(resolve(folder));
  } catch {
    // Judged as it is written, so that outside the install it is answered as any path there is.
    path = resolve(folder);
  }
  if (isWithin(root, path)) return refused("is the install's root or a folder above it, which no reach holds.");
  const tops = [root, ...install.workspaces.map((workspace) => realPathOf(workspace.dir)), realPathOf(join(root, CODEBASES_FOLDER)), realPathOf(join(root, SCRATCH_FOLDER))];
  const [top] = tops.filter((one) => isWithin(path, one)).sort((one, other) => other.length - one.length);
  if (top === undefined) return refused("is not inside the install or a workspace of it.");
  const found = lookedAt(path);
  if (typeof found === "string") return refused("is not there.");
  if (!found.isDirectory()) return refused("is a file: a reach names folders.");

  const scratch = realPathOf(join(root, SCRATCH_FOLDER));
  const overlaps = (place: string): boolean => isWithin(path, place) || isWithin(place, path);
  const places = [
    ...["assistant", ...HOSTS_FOLDERS].map((name) => realPathOf(join(root, name))),
    ...SECRET_INSTALL_FOLDERS.map((name) => realPathOf(join(root, name))),
    ...childFolders(join(root, ENGINE_FOLDER)).map(realPathOf),
    // The root itself stands above every folder, so an engine that is the root is left to the folder of its program.
    realPathOf(engine),
  ].filter((place) => place !== root);
  const records = realPathOf(join(root, ".ai"));
  const isInRecords = !isWithin(path, scratch) && overlaps(records);
  const names = relative(top, path).split(sep);
  const isGuard = names.some((name) => name === ".git" || HOSTS_FOLDERS.includes(name)) || host.held.some((held) => isWithin(path, held));
  if (places.some(overlaps) || isInRecords || isGuard) return refused(`${NO_SESSION_SEES}: the assistant's records, the engine, a folder of settings or what git runs.`);
  if (use === "write" && accessOf(hostView, path) !== "writable") return refused("is not writable for a session of the host, so no reach can write it.");
  return { path };
}

/**
 * The view a host's session of the install is given, finished: with its hidden files and with what is
 * read-only for the mounts' sake. The guards are stated by it alone.
 */
function hostViewOf(install: SandboxInstall, sessionFolder: string, facts: MachineFacts, finish: FinishView, run: Partial<SandboxRequest> = {}): SandboxDescription {
  return finish(describeSandbox(install, { signIn: "subscription", ...run, workingFolder: install.rootDir, sessionFolder, isHostSession: true }, facts));
}

function tooManyFolders(reach: Reach): string | undefined {
  const count = reach.read.length + reach.write.length;
  return count > MAX_REACH_FOLDERS ? `A reach names at most ${MAX_REACH_FOLDERS} folders, and this one names ${count}.` : undefined;
}

function judged(install: SandboxInstall, reach: Reach, engine: string, host: HostGuards, hostView: SandboxDescription): { read: string[]; write: string[] } | { refused: string } {
  const tooMany = tooManyFolders(reach);
  if (tooMany !== undefined) return { refused: tooMany };
  const found = { read: [] as string[], write: [] as string[] };
  for (const use of ["read", "write"] as const) {
    for (const folder of reach[use]) {
      const one = judgeFolder(install, folder, use, engine, host, hostView);
      if ("refused" in one) return one;
      found[use].push(one.path);
    }
  }
  return found;
}

/**
 * Whether each folder of a reach may be named, by its real path: the real paths in the order given,
 * or the sentence of the first that may not. Read: folders inside the install and its workspaces, save
 * what no session is given. Write: of those, what a host's session writes at that very path.
 */
export function judgeReach(install: SandboxInstall, reach: Reach, engine: string, finish: FinishView, facts: MachineFacts = machineFacts()): { read: string[]; write: string[] } | { refused: string } {
  // By their number first, before anything of the machine is looked at.
  const tooMany = tooManyFolders(reach);
  if (tooMany !== undefined) return { refused: tooMany };
  // The session folder names only what is placed for a run, and nothing is made here.
  return judged(install, reach, engine, hostSessionCandidates(install, "/nonexistent"), hostViewOf(install, "/nonexistent", facts, finish));
}

/** Whether the path is what it is said to be: its own real path. */
const isItself = (path: string): boolean => realPathOf(path) === resolve(path);

/** The folders a session with a reach has of its own, each inside its session's folder under the host's records and reached by no link. */
function ownFoldersOf(root: string, request: SandboxRequest, reach: SessionReach): { own: string; asked?: string; answers?: string } {
  const sessions = realPathOf(join(root, SESSIONS_FOLDER));
  const own = resolve(request.workingFolder);
  const inside = relative(sessions, own).split(sep);
  if (!isItself(own) || !isFolder(own) || inside.length !== 2 || inside[0] === "..") throw new ReachRefused(`${request.workingFolder} is not the own folder of a session, which a reach runs in.`);
  if (reach.asking === undefined) return { own };
  const { asked, answers } = reach.asking;
  for (const folder of [asked, answers]) {
    if (!isItself(folder) || dirname(folder) !== dirname(own) || folder === own) throw new ReachRefused(`${folder} is not a folder of the session's asking.`);
  }
  if (asked === answers) throw new ReachRefused("The folder a session asks in and the folder of the answers must be two.");
  return { own, asked, answers };
}

/** What of an engine a session with a reach is shown, each by its own path and from wherever it really lies. */
const ENGINE_PARTS = ["dist", "node_modules", "package.json"];

/**
 * The view of a session with a reach: the system, the engine's program, its own folders, its
 * conversation and the folders named. A written folder is under the guards of a host's session.
 */
function describeReach(install: SandboxInstall | undefined, request: SandboxRequest, reach: SessionReach, facts: MachineFacts): SandboxDescription {
  if (install === undefined) throw new ReachRefused("A session with a reach needs the install it reaches into.");
  if (request.isHostSession === true || request.readsOnly === true || request.withoutInstall === true || request.writable !== undefined || request.readable !== undefined || request.writesWorkingFolder === false) {
    throw new ReachRefused("A reach goes with no other kind of session and with no other folder.");
  }
  const root = realPathOf(install.rootDir);
  const { own, asked, answers } = ownFoldersOf(root, request, reach);
  if (request.settingsFile !== undefined && !isWithin(request.settingsFile, request.sessionFolder)) throw new ReachRefused(`${request.settingsFile} is not a settings file of this run.`);
  const host = hostSessionCandidates(install, request.sessionFolder);
  const hostView = hostViewOf(install, request.sessionFolder, facts, reach.finish, {
    signIn: request.signIn,
    ...(request.transcriptsFolder === undefined ? {} : { transcriptsFolder: request.transcriptsFolder }),
    ...(request.starterFiles === undefined ? {} : { starterFiles: request.starterFiles }),
    ...(asked === undefined ? {} : { writable: [asked] }),
  });
  const found = judged(install, reach, reach.engine, host, hostView);
  if ("refused" in found) throw new ReachRefused(found.refused);
  for (const use of ["read", "write"] as const) {
    const moved = reach[use].find((folder, index) => resolve(folder) !== found[use][index]);
    if (moved !== undefined) throw new ReachRefused(`${moved} now leads to another folder than the one named.`);
  }

  // A program found in a folder that holds the home or the install would show all of it.
  const held = [facts.home, root, ...install.workspaces.map((workspace) => workspace.dir)].map(realPathOf);
  const programs = facts.programs.map((program) => {
    const folder = programFolder(program.realPath);
    if (held.some((path) => isWithin(path, folder))) throw new ReachRefused(`The program ${program.foundAt} lies in ${folder}, which holds the home or the install: a session with a reach cannot be shown it.`);
    return folder;
  });

  const readOnly = (path: string): Candidate => ({ path: realPathOf(path), access: "read-only", rank: RANK.readOnly });
  const writable = (path: string): Candidate => ({ path, access: "writable", rank: RANK.writable });
  const named = [...found.read, ...found.write];
  /** Whether the folder of the reach nearest to a path is one that is written. */
  const isWrittenAt = (path: string): boolean => {
    const [nearestNamed] = named.filter((folder) => isWithin(path, folder)).sort((first, second) => second.length - first.length);
    return nearestNamed !== undefined && found.write.includes(nearestNamed);
  };
  const engine = realPathOf(reach.engine);
  const conversation = request.transcriptsFolder === undefined ? undefined : realPathOf(request.transcriptsFolder);
  const candidates: Candidate[] = [
    ...facts.systemFolders.map(readOnly),
    ...programs.map(readOnly),
    ...ENGINE_PARTS.map((part) => join(engine, part))
      .filter((path) => existsSync(path))
      .map((path): Candidate => ({ path, access: "read-only", from: realPathOf(path), rank: RANK.readOnly })),
    ...(request.starterFiles ?? []).map(readOnly),
    ...(request.settingsFile === undefined ? [] : [readOnly(dirname(request.settingsFile))]),
    ...found.read.map(readOnly),
    ...found.write.map(writable),
    writable(own),
    ...STARTER_FILES_IN_WORKING_FOLDER.map((name) => join(own, name))
      .filter((path) => existsSync(path))
      .map((path): Candidate => ({ path, access: "read-only", rank: RANK.own })),
    ...(asked === undefined ? [] : [writable(asked)]),
    ...(answers === undefined ? [] : [readOnly(answers)]),
    // Whatever a host's session is finally shown read-only inside a written folder: the guards, and what is read-only for the mounts' sake.
    ...hostView.paths.filter((entry) => entry.access === "read-only" && isWrittenAt(entry.path)).map((entry): Candidate => ({ ...entry, rank: RANK.guarded })),
    { path: TEMPORARY_FOLDER, access: "writable", from: join(request.sessionFolder, "tmp"), made: true, rank: RANK.own },
    ...(facts.host === undefined ? [] : hostCandidates(facts.host, own, join(request.sessionFolder, "cli"), request.signIn, isPersonsFolder(install, own), conversation, false)),
  ];
  const paths = ordered(candidates);

  const written = [...new Set([own, ...(asked === undefined ? [] : [asked]), ...found.write])];
  const overlapsWritten = (repository: string): boolean => found.write.some((folder) => isWithin(repository, folder) || isWithin(folder, repository));
  const repositories = host.repositories.filter(overlapsWritten);
  const inWritten = (folder: string): boolean => found.write.some((other) => isWithin(folder, other));
  const guarded = new Set(host.candidates.map((candidate) => candidate.path));
  // Read-only in the finished view and by no guard: a folder shown so for the mounts' sake.
  const stepped = hostView.paths.filter((entry) => entry.access === "read-only" && entry.from === undefined && !guarded.has(entry.path) && inWritten(entry.path) && isWrittenAt(entry.path)).map((entry) => entry.path);
  const whole = [...host.whole.filter(inWritten), ...stepped];

  // A link with a listed name must not blank what the run cannot do without: the engine's program above all, with which the person is asked.
  const spared = [
    ...facts.systemFolders,
    ...programs,
    ...ENGINE_PARTS.flatMap((part) => [join(engine, part), realPathOf(join(engine, part))]),
    ...(request.starterFiles ?? []).map(realPathOf),
  ];

  const isShown = (path: string): boolean => paths.some((entry) => isWithin(path, entry.path));
  const searchPath = request.environment?.PATH?.split(delimiter).filter((folder) => !held.slice(1).some((top) => isWithin(folder, top)) || isShown(folder));
  const { [ROOT_OVERRIDE_ENV]: _root, ...environment } = request.environment ?? {};
  const isSeen = (path: string): boolean => {
    const holder = [...paths].reverse().find((entry) => isWithin(path, entry.path));
    return holder !== undefined && (holder.from === undefined || holder.from === holder.path);
  };
  const programLinks = facts.programs.filter((program) => program.foundAt !== program.realPath && !isSeen(program.foundAt)).map((program) => ({ path: program.foundAt, target: program.realPath }));

  return holdFolders({
    paths,
    links: [...facts.systemLinks, ...programLinks],
    hidden: [],
    spared: { folders: spared, filesOf: root },
    notes: [
      ...host.notes.filter((note) => found.write.some((folder) => note.startsWith(`${folder}${sep}`) || note.startsWith(`${folder} `))),
      ...stepped.map((folder) => `${folder} is read-only for this run: the sandbox would need more mounts than it takes.`),
    ],
    reach: true,
    written,
    checked: found.read,
    // A repository that holds a written folder is written in, though nothing that guards it is shown.
    recorded: [...new Set([...written, ...repositories.filter((repository) => found.write.some((folder) => isWithin(folder, repository)))])],
    repositories,
    whole,
    home: facts.home,
    workingFolder: own,
    temporaryFolder: TEMPORARY_FOLDER,
    environment: {
      ...environment,
      ...(searchPath === undefined ? {} : { PATH: searchPath.join(delimiter) }),
      [HEAVY_JOBS_DIR_ENV]: join(TEMPORARY_FOLDER, OWN_HEAVY_JOBS_FOLDER),
      HOME: facts.home,
      TMPDIR: TEMPORARY_FOLDER,
      ...(facts.host === undefined ? {} : { [facts.host.files.folderVariable]: facts.host.folder }),
    },
    doors: [...(request.doors ?? [])],
  }, []);
}

/** What a session may do with a path inside, as the description says once applied: the last path laid over it decides. */
export function accessOf(description: SandboxDescription, path: string): Access | "hidden" | "absent" {
  if (description.hidden.includes(path)) return "hidden";
  const holder = [...description.paths].reverse().find((entry) => isWithin(path, entry.path));
  return holder?.access ?? "absent";
}

/** The folders and files outside that a description needs before it can be applied; the answer is the placed things this call made, which the starter takes away after the run. */
export async function makeSandboxFolders(description: SandboxDescription, placed: PlacedFolder[] = []): Promise<PlacedFolder[]> {
  for (const entry of description.paths) {
    if (entry.made !== true) continue;
    const path = entry.from ?? entry.path;
    if (entry.file === true) {
      await mkdir(dirname(path), { recursive: true });
      // A session may have left a pipe there, which a plain open would wait on.
      appendPlain(path, entry.content ?? "");
    } else await mkdir(path, entry.from === undefined ? { recursive: true } : { recursive: true, mode: 0o700 });
    if (entry.stays === true) await mkdir(entry.path, { recursive: true });
    if (entry.placed !== true) continue;
    // Several entries are shown from one file of the session's own, which holds its content once.
    if (entry.content !== undefined) await writeFile(path, entry.content);
    try {
      if (entry.file === true) await placeWhole(entry.path, entry.content ?? "");
      else await mkdir(entry.path);
    } catch (error) {
      // Made meanwhile by someone else: it is not ours to take away.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    const made = await stat(entry.path);
    placed.push({ path: entry.path, device: made.dev, inode: made.ino, born: made.birthtimeMs, ...(entry.content === undefined ? {} : { content: entry.content }) });
  }
  return placed;
}

/** A new file with its content, or none: half of one, as a full disk leaves it, would be read by git. */
async function placeWhole(path: string, content: string): Promise<void> {
  const file = await open(path, "wx");
  try {
    await file.writeFile(content);
  } catch (error) {
    await unlink(path).catch(() => {});
    throw error;
  } finally {
    await file.close();
  }
}

/** Take away the placed things that are still the ones made and still as they were made; anything else at their path is left as it is. */
export async function removePlacedFolders(placed: readonly PlacedFolder[]): Promise<void> {
  for (const thing of [...placed].reverse()) {
    try {
      const present = await stat(thing.path);
      // A disk can come back from a restart under another number, so the time it was made stands in for that one.
      const isSameDisk = present.dev === thing.device || (!!thing.born && present.birthtimeMs === thing.born);
      if (present.ino !== thing.inode || !isSameDisk) continue;
      if (thing.content !== undefined) {
        if (readPlain(thing.path) === thing.content) await unlink(thing.path);
      } else if ((await readdir(thing.path)).length === 0) await rmdir(thing.path);
    } catch {
      // Gone already, or not ours to judge.
    }
  }
}

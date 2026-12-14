import { accessSync, constants, existsSync, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { loadSettings } from "../config-root.js";
import { HEAVY_JOBS_DIR_ENV, resolveHeavyJobsDir } from "../heavy/settings.js";
import type { SignIn, WorkspaceFolder } from "../models/setting.js";

/**
 * What a sandboxed session may see and write, stated once as data. Nothing here knows the tool that
 * enforces it: an applier lays the paths in their order over an empty root, and the session sees
 * nothing else. Read-only: the system's programs and libraries, the folders of the programs a session
 * runs, the install and its workspaces. Writable: the working folder unless the job writes nothing
 * there, the folders the job names, a temporary folder of its own, and of the CLI's own files only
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
  /** The folders the job writes besides its working folder. */
  writable?: readonly string[];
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
}

export interface SandboxInstall {
  rootDir: string;
  workspaces: readonly WorkspaceFolder[];
}

/** The programs every session may run beside its host's CLI: node for Duncan's hooks, and git. */
export const SESSION_PROGRAMS = ["node", "git"] as const;

const SYSTEM_FOLDERS = ["/usr", "/etc", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];

const TEMPORARY_FOLDER = "/tmp";

/**
 * What the hooks of an install write, which a session run in the install must be able to write: the log
 * of activity (and the context sensor's state beside it, written through a file renamed over the old
 * one, so the folder) and the count of the memory reminders said. Everything else the install holds
 * stays read-only, for a reason each: the count of spending and the limit say what a session may
 * spend, the known failures sit beside what the tests passed (assistant/tests), the records of the
 * reviews (assistant/reviews) are read by the release build, so a session that could write one could
 * forge one, the index of the graph is read back into the person's own sessions, and the settings,
 * hooks and engine run later outside.
 */
/**
 * Files the starter keeps in a session's working folder to know its process, which a stop reads to end
 * the session's group: the session sees them and cannot change them, since a number put there by a
 * session would be the number a later stop ends. Shown only where the starter made one.
 */
export const STARTER_FILES_IN_WORKING_FOLDER: readonly string[] = ["agent.pid"];

export const HOOK_RECORD_FOLDERS: readonly string[] = ["assistant/activity"];
export const HOOK_RECORD_FILES: readonly string[] = ["assistant/self-improving/reminder-uses.jsonl"];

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

const RANK = { readOnly: 0, writable: 1, kept: 2, own: 3 } as const;

/** One entry per path, the one of higher rank; an entry that adds nothing to the one that holds it is left out; each is given what holds it. */
function ordered(candidates: Candidate[]): SandboxPath[] {
  const byPath = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const present = byPath.get(candidate.path);
    if (present === undefined || candidate.rank > present.rank) byPath.set(candidate.path, candidate);
  }
  const depth = (path: string): number => (path === "/" ? 0 : path.split(sep).length);
  const sorted = [...byPath.values()].sort((first, second) => depth(first.path) - depth(second.path) || first.path.localeCompare(second.path));
  const kept: SandboxPath[] = [];
  for (const candidate of sorted) {
    const entry: SandboxPath = { path: candidate.path, access: candidate.access, ...(candidate.from === undefined ? {} : { from: candidate.from }), ...(candidate.made === undefined ? {} : { made: candidate.made }), ...(candidate.file === undefined ? {} : { file: candidate.file }) };
    const holder = [...kept].reverse().find((outer) => isWithin(entry.path, outer.path));
    const isRedundant = holder !== undefined && holder.from === undefined && entry.from === undefined && entry.made === undefined && holder.access === entry.access;
    if (isRedundant) continue;
    kept.push(holder === undefined ? entry : { ...entry, within: holder.path });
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
function hostCandidates(host: NonNullable<MachineFacts["host"]>, workingFolder: string, ownFolder: string, signIn: SignIn, isPersonsFolder: boolean): Candidate[] {
  const { files, folder } = host;
  const transcripts = join(folder, files.transcriptsOf(workingFolder));
  // Where a person also works, the real folder holds their own conversations: the session's go to its own folder and are dropped with it.
  const transcriptsFolder: Candidate[] = isPersonsFolder ? [] : [{ path: transcripts, access: "writable", from: transcripts, made: true, rank: RANK.kept }];
  const signInFile = join(folder, files.signIn);
  return [
    { path: folder, access: "writable", from: ownFolder, made: true, rank: RANK.own },
    ...files.kept
      .map((name) => join(folder, name))
      .filter((path) => existsSync(path))
      .map((path): Candidate => ({ path, access: "read-only", from: realPathOf(path), rank: RANK.kept })),
    ...transcriptsFolder,
    ...(signIn === "subscription" && existsSync(signInFile) ? [{ path: signInFile, access: "writable" as const, from: realPathOf(signInFile), rank: RANK.kept }] : []),
  ];
}

/** The records the install's hooks write, for a session run in the install itself, where the hooks find their root; a session elsewhere has no hook of the install. */
function hookRecords(install: SandboxInstall | undefined, workingFolder: string): Candidate[] {
  if (install === undefined || realPathOf(install.rootDir) !== workingFolder) return [];
  const root = realPathOf(install.rootDir);
  return [
    ...HOOK_RECORD_FOLDERS.map((folder): Candidate => ({ path: join(root, folder), access: "writable", made: true, rank: RANK.writable })),
    ...HOOK_RECORD_FILES.map((file): Candidate => ({ path: join(root, file), access: "writable", made: true, file: true, rank: RANK.writable })),
  ];
}

/** The sandbox a session gets, from the install, the session's request and the machine's facts. Its hidden files are added by the search for secrets files. */
export function describeSandbox(install: SandboxInstall | undefined, request: SandboxRequest, facts: MachineFacts): SandboxDescription {
  const readOnly = (path: string): Candidate => ({ path: realPathOf(path), access: "read-only", rank: RANK.readOnly });
  const writable = (path: string): Candidate => ({ path: realPathOf(path), access: "writable", rank: RANK.writable });

  const workingFolder = realPathOf(request.workingFolder);
  // The registry of heavy jobs is the machine's, shared by every session and the night: where the install's settings and the environment put it.
  const heavyJobsFolder = realPathOf(resolveHeavyJobsDir(install === undefined ? undefined : loadSettings(install.rootDir).heavyJobsDir, facts.heavyJobs?.fromEnvironment, facts.heavyJobs?.cacheBase ?? join(facts.home, ".cache")));
  const ownCliFolder = join(request.sessionFolder, "cli");
  const ownTemporary = join(request.sessionFolder, "tmp");

  const candidates: Candidate[] = [
    ...facts.systemFolders.map(readOnly),
    ...facts.programs.map((program) => readOnly(programFolder(program.realPath))),
    ...(install === undefined ? [] : [readOnly(install.rootDir), ...install.workspaces.map((workspace) => readOnly(workspace.dir))]),
    ...(request.starterFiles ?? []).map(readOnly),
    ...(request.settingsFile === undefined ? [] : [readOnly(dirname(request.settingsFile))]),
    request.writesWorkingFolder === false ? readOnly(workingFolder) : writable(workingFolder),
    ...(request.writesWorkingFolder === false ? [] : STARTER_FILES_IN_WORKING_FOLDER.map((name) => join(workingFolder, name)).filter((path) => existsSync(path)).map((path): Candidate => ({ path, access: "read-only", rank: RANK.own }))),
    ...hookRecords(install, workingFolder),
    { path: heavyJobsFolder, access: "writable", made: true, rank: RANK.writable },
    ...(request.writable ?? []).map(writable),
    { path: TEMPORARY_FOLDER, access: "writable", from: ownTemporary, made: true, rank: RANK.own },
    ...(facts.host === undefined ? [] : hostCandidates(facts.host, workingFolder, ownCliFolder, request.signIn, isPersonsFolder(install, workingFolder))),
  ];
  const paths = ordered(candidates);

  // Seen only where the deepest path over it shows the same folder outside, not one of the session's own.
  const isSeen = (path: string): boolean => {
    const holder = [...paths].reverse().find((entry) => isWithin(path, entry.path));
    return holder !== undefined && (holder.from === undefined || holder.from === holder.path);
  };
  const programLinks = facts.programs.filter((program) => program.foundAt !== program.realPath && !isSeen(program.foundAt)).map((program) => ({ path: program.foundAt, target: program.realPath }));

  return {
    paths,
    links: [...facts.systemLinks, ...programLinks],
    hidden: [],
    home: facts.home,
    workingFolder,
    temporaryFolder: TEMPORARY_FOLDER,
    // The sandbox's own win: the CLI is held to the folder it is given, and its file of state with it.
    // Named so that a heavy job inside counts itself where the starter's registry is, whatever the environment of the starter was.
    environment: { ...request.environment, [HEAVY_JOBS_DIR_ENV]: heavyJobsFolder, HOME: facts.home, TMPDIR: TEMPORARY_FOLDER, ...(facts.host === undefined ? {} : { [facts.host.files.folderVariable]: facts.host.folder }) },
    doors: [...(request.doors ?? [])],
  };
}

/** What a session may do with a path inside, as the description says once applied: the last path laid over it decides. */
export function accessOf(description: SandboxDescription, path: string): Access | "hidden" | "absent" {
  if (description.hidden.includes(path)) return "hidden";
  const holder = [...description.paths].reverse().find((entry) => isWithin(path, entry.path));
  return holder?.access ?? "absent";
}

/** The folders outside that a description needs before it can be applied. */
export async function makeSandboxFolders(description: SandboxDescription): Promise<void> {
  for (const entry of description.paths) {
    if (entry.made !== true) continue;
    const path = entry.from ?? entry.path;
    if (entry.file === true) {
      await mkdir(dirname(path), { recursive: true });
      await (await open(path, "a")).close();
    } else await mkdir(path, entry.from === undefined ? { recursive: true } : { recursive: true, mode: 0o700 });
  }
}

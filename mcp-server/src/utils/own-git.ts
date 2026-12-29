import { execFile, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from "node:path";
import { NotPlainFile, readPlain } from "./plain-read.js";
import { promisify } from "node:util";
import { isStarterGone, RUN_FILE, SESSION_FOLDER_PREFIX, SESSION_FOLDERS_PARENT, whoseFolder } from "./session-folders.js";

/**
 * Git that Duncan runs outside by itself. It is never withheld for what a repository holds, and obeys no
 * program the repository's own settings name: what starts one without being asked is switched off for every
 * command, a filter before each command that touches files. The person's own settings stay in force, so a
 * program they wrote there, for one repository by git's condition on its folder, is obeyed.
 */

/** A command that was not run. No caller may read it as nothing found. */
export class GitWithheld extends Error {}

/** The repository could not be looked at: a run that is going may write it and does not hold its settings. */
export class GitNotLooked extends GitWithheld {}

/** A command whose output must not be wrong, in a repository whose own settings are not obeyed. */
export class GitRefused extends GitWithheld {}

export interface OwnGitOptions {
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  timeout?: number;
  /** The command makes files or history, though its name does not say so. */
  makes?: boolean;
  /** A commit in a workspace, where the person's commit checks have to run. */
  checks?: boolean;
  /** The fetch a person asks for, which alone reaches another repository. */
  fetch?: boolean;
}

const run = promisify(execFile);

/** Settings that start a program, or send git into another repository, switched off for every command. */
const SWITCHES: [string, string][] = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["log.showSignature", "false"],
  ["gc.auto", "0"],
  ["maintenance.auto", "false"],
  ["status.submoduleSummary", "false"],
  ["diff.submodule", "short"],
  ["diff.ignoreSubmodules", "dirty"],
  ["submodule.recurse", "false"],
];

export type SettingKind = "harmless" | "off" | "unknown";

/** Names git and common tools write by themselves, which start nothing. */
const HARMLESS = [
  /^core\./,
  /^extensions\.(?!partialclone$)/,
  /^user\./,
  /^branch\..+\.(remote|merge|rebase|pushremote|description|vscode-merge-base|gh-merge-base|github-pr-owner-number)$/,
  /^remote\.pushdefault$/,
  /^remote\..+\.(url|pushurl|fetch|push|prune|prunetags|tagopt|mirror|skipdefaultupdate|skipfetchall|gh-resolved)$/,
  /^submodule\.active$/,
  /^submodule\..+\.(url|active|branch|path)$/,
  /^(pull|push|fetch|color|gui)\./,
  /^index\.sparse$/,
  /^lfs\.repositoryformatversion$/,
  /^lfs\..+\.access$/,
  /^(commit|tag)\.gpgsign$/,
  /^gpg\.format$/,
];

/** Names that start a program or lead elsewhere, which this helper switches off or whose commands it never runs. */
const SWITCHED_OFF = [
  /^core\.(hookspath|fsmonitor|sshcommand|pager|editor|askpass|alternaterefscommand|gitproxy)$/,
  /^sequence\.editor$/,
  /^diff\.external$/,
  /^diff\..+\.(command|textconv|cachetextconv)$/,
  /^filter\..+\.(clean|smudge|process|required)$/,
  /^credential\./,
  /^include\.path$/,
  /^includeif\..+\.path$/,
  /^log\.showsignature$/,
  /^submodule\..+\.(ignore|update|fetchrecursesubmodules)$/,
  /^submodule\.recurse$/,
  /^(pager|alias)\./,
  /^protocol\./,
  /^remote\..+\.(uploadpack|receivepack|vcs|proxy)$/,
];

/** What Duncan makes of a setting a repository holds, by its name as git lists it. */
export function settingKind(name: string): SettingKind {
  if (SWITCHED_OFF.some((pattern) => pattern.test(name))) return "off";
  return HARMLESS.some((pattern) => pattern.test(name)) ? "harmless" : "unknown";
}

function baseEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...rest } = process.env;
  return { ...rest, GIT_OPTIONAL_LOCKS: "0", GIT_PAGER: "cat", ...extra };
}

/** Settings given through the environment, where a name with an equals sign is not cut. They overrule the files. */
function withSettings(environment: NodeJS.ProcessEnv, settings: [string, string][]): NodeJS.ProcessEnv {
  const given = Number(environment.GIT_CONFIG_COUNT ?? 0) || 0;
  const added: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(given + settings.length) };
  settings.forEach(([name, value], at) => {
    added[`GIT_CONFIG_KEY_${given + at}`] = name;
    added[`GIT_CONFIG_VALUE_${given + at}`] = value;
  });
  return { ...environment, ...added };
}

/** Commands that read no file of the working folder through a filter and write no index, which reads a file again. */
const TOUCHES_NO_FILE = new Set(["stripspace", "rev-parse", "symbolic-ref", "for-each-ref", "show-ref", "branch", "remote", "config", "ls-tree", "merge-base", "rev-list", "log", "show", "diff-tree", "check-ignore", "check-attr", "clean", "tag"]);
const MAKES = new Set(["archive", "commit", "checkout", "checkout-index", "reset", "restore", "revert", "stash", "merge", "cherry-pick"]);

interface Command {
  /** Where the subcommand stands among the arguments. */
  at: number;
  name: string;
  folder: string;
}

function commandOf(folder: string, args: readonly string[]): Command {
  let at = 0;
  let where = folder;
  while (args[at] === "-c" || args[at] === "-C") {
    if (args[at] === "-C") where = isAbsolute(args[at + 1]) ? args[at + 1] : join(where, args[at + 1]);
    at += 2;
  }
  return { at, name: args[at] ?? "", folder: where };
}

function touchesFiles(args: readonly string[], { at, name }: Command): boolean {
  const rest = args.slice(at + 1);
  if (name === "worktree" || name === "stash") return rest[0] !== "list";
  if (name === "ls-files") return rest.some((word) => /^(-m|-d|--modified|--deleted)$/.test(word));
  if (name === "cat-file") return rest.some((word) => word === "--filters" || word === "--textconv");
  return !TOUCHES_NO_FILE.has(name);
}

/** The arguments with the command's own options, which what the repository asks for cannot overrule. */
function guarded(args: readonly string[], { at, name }: Command): string[] {
  const options: string[] = [];
  if (["diff", "log", "show", "diff-tree"].includes(name)) options.push("--no-ext-diff", "--no-textconv");
  if ((name === "diff" || name === "status") && !args.some((word) => word.startsWith("--ignore-submodules"))) options.push("--ignore-submodules=dirty");
  if (name === "checkout" || name === "reset" || name === "fetch") options.push("--no-recurse-submodules");
  return [...args.slice(0, at + 1), ...options, ...args.slice(at + 1)];
}

/** Settings that name a program a fetch would start. */
const FETCH_PROGRAMS = /^(core\.(sshcommand|gitproxy|askpass|alternaterefscommand)|credential\..+|remote\..+\.(uploadpack|receivepack|vcs|proxy)|protocol\..+)$/;

/** The transports of a fetch: none that is a helper program of its own, which an address alone would start. */
const FETCH_TRANSPORTS = "file:git:http:https:ssh";

interface Setting {
  name: string;
  value: string;
  isOfRepository: boolean;
}

/** What git opens by name in a git folder and at the top of a working folder, with whether a sane file of that name is small. */
const GIT_FOLDER_FILES: [string, boolean][] = [["HEAD", true], ["config", true], ["config.worktree", true], ["commondir", true], ["index", false], ["info/attributes", true], ["info/exclude", true]];
const WORKING_FOLDER_FILES = [".gitattributes", ".gitignore", ".gitmodules"];
const LARGEST_SETTINGS_BYTES = 1024 * 1024;

/** A command takes longer than any repository asks for only where git waits for what never comes. */
const LONGEST_COMMAND_MS = 120_000;

/** Whether git would wait at a path, or read without measure. A link is followed, as git follows it. */
function isNotPlain(path: string, isSmall: boolean): boolean {
  try {
    const found = statSync(path);
    if (found.isDirectory()) return false;
    return !found.isFile() || (isSmall && found.size > LARGEST_SETTINGS_BYTES);
  } catch {
    return false;
  }
}

/** The first of those places, for the repository a folder lies in, at which git is not started. */
function notPlainPlace(folder: string): string | undefined {
  let top = resolve(folder);
  while (!existsSync(join(top, ".git")) && !(existsSync(join(top, "HEAD")) && existsSync(join(top, "objects"))) && dirname(top) !== top) top = dirname(top);
  const git = join(top, ".git");
  let gitFolder = existsSync(git) ? git : top;
  try {
    if (isNotPlain(git, false)) return git;
    if (gitFolder === git && !statSync(git).isDirectory()) {
      const named = /^gitdir: (.+?)\s*$/m.exec(readPlain(git, { follow: true }))?.[1];
      if (named === undefined) return undefined;
      gitFolder = resolve(top, named);
    }
    const folders = [gitFolder];
    if (!isNotPlain(join(gitFolder, "commondir"), true) && existsSync(join(gitFolder, "commondir"))) folders.push(resolve(gitFolder, readPlain(join(gitFolder, "commondir"), { follow: true }).trim()));
    const places = [...folders.flatMap((parent) => GIT_FOLDER_FILES.map(([name, isSmall]): [string, boolean] => [join(parent, name), isSmall])), ...WORKING_FOLDER_FILES.map((name): [string, boolean] => [join(top, name), true])];
    return places.find(([path, isSmall]) => isNotPlain(path, isSmall))?.[0];
  } catch (error) {
    return error instanceof NotPlainFile ? error.path : undefined;
  }
}

function refuseNotPlain(folder: string): void {
  const place = notPlainPlace(folder);
  if (place !== undefined) throw new GitNotLooked(`${folder} was not looked at: ${place} is no plain file of a size that is read, so git is not started there`);
}

/** Every setting in force in a folder, with whose it is. Listing them starts nothing. */
async function settingsOf(folder: string): Promise<Setting[]> {
  let listing: string;
  try {
    listing = (await run("git", ["config", "--list", "--show-scope", "--includes", "-z"], { cwd: folder, env: baseEnvironment(), maxBuffer: 16 * 1024 * 1024, timeout: 30_000 })).stdout;
  } catch (error) {
    throw new GitNotLooked(`${folder} was not looked at: git could not list its settings (${(error as Error).message.split("\n")[1] ?? "no reason given"})`);
  }
  const parts = listing.split("\0");
  const settings: Setting[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const split = parts[at + 1].indexOf("\n");
    settings.push({ name: split < 0 ? parts[at + 1] : parts[at + 1].slice(0, split), value: split < 0 ? "true" : parts[at + 1].slice(split + 1), isOfRepository: parts[at] === "local" || parts[at] === "worktree" });
  }
  return settings;
}

const FILTER = /^filter\.(.+)\.(clean|smudge|process|required)$/;

interface Judged {
  overrides: [string, string][];
  /** The names the repository's own settings hold that are not obeyed and the person's settings do not hold. */
  refused: string[];
  /** Whether the repository's settings take in further files. */
  includes: boolean;
  /** Whether each worktree of the repository has settings of its own. */
  hasWorktreeSettings: boolean;
}

function judge(settings: Setting[], { checks, fetch }: OwnGitOptions = {}): Judged {
  const own = settings.filter((setting) => setting.isOfRepository);
  const person = new Map(settings.filter((setting) => !setting.isOfRepository).map((setting) => [setting.name, setting.value]));
  const drivers = (list: Iterable<string>): Set<string> => new Set([...list].flatMap((name) => FILTER.exec(name)?.[1] ?? []));
  const ownDrivers = drivers(own.map((setting) => setting.name));
  const personDrivers = drivers(person.keys());
  // A folder of hooks is obeyed where the person's commit checks run, and a fetch would start a program some names give.
  const isObeyed = (name: string): boolean => (checks === true && name === "core.hookspath") || (fetch === true && FETCH_PROGRAMS.test(name));
  const unknown = [...new Set(own.map((setting) => setting.name).filter((name) => (settingKind(name) === "unknown" || isObeyed(name)) && !person.has(name)))];
  const filters = [...new Set(own.map((setting) => setting.name).filter((name) => FILTER.test(name) && !name.endsWith(".required") && !personDrivers.has(String(FILTER.exec(name)?.[1]))))];
  const overrides = new Map<string, string>();
  const set = (driver: string, values: (name: string) => string | undefined): void => {
    const [clean, smudge, process, required] = ["clean", "smudge", "process", "required"].map((key) => values(`filter.${driver}.${key}`));
    overrides.set(`filter.${driver}.clean`, clean ?? "");
    overrides.set(`filter.${driver}.smudge`, smudge ?? "");
    overrides.set(`filter.${driver}.required`, required ?? "false");
    // Git runs no clean or smudge where a process stands, an empty one among them, so none is written over the person's two.
    const isTheirs = (clean !== undefined || smudge !== undefined) && !own.some((setting) => setting.name === `filter.${driver}.process`);
    if (process !== undefined || !isTheirs) overrides.set(`filter.${driver}.process`, process ?? "");
  };
  // A filter the repository brings is replaced by what the person says of that name, which is nothing where they say nothing.
  for (const driver of ownDrivers) set(driver, (name) => person.get(name));
  // Further programs a filter reads from the repository's settings hide behind a name Duncan does not know.
  if (unknown.length > 0) for (const driver of new Set([...ownDrivers, ...personDrivers])) set(driver, () => undefined);
  for (const { name } of own) if ((settingKind(name) === "unknown" || isObeyed(name)) && person.has(name)) overrides.set(name, String(person.get(name)));
  return {
    overrides: [...overrides],
    refused: [...filters, ...unknown],
    includes: own.some((setting) => /^include(if\..+)?\.path$/.test(setting.name)),
    hasWorktreeSettings: own.some((setting) => setting.name === "extensions.worktreeconfig" && setting.value !== "false"),
  };
}

interface Place {
  /** The top of the working folder, absent where there is none. */
  top?: string;
  gitDir?: string;
  /** The folder whose .git the settings lie in. */
  owner: string;
}

async function placeOf(folder: string): Promise<Place> {
  const ask = async (words: string[]): Promise<string[] | undefined> =>
    run("git", ["rev-parse", "--path-format=absolute", ...words], { cwd: folder, env: baseEnvironment(), timeout: 30_000 }).then(
      ({ stdout }) => stdout.split("\n"),
      (error: { killed?: boolean }) => {
        if (error.killed === true) throw new GitNotLooked(`${folder} was not looked at: git did not say where its repository lies`);
        return undefined;
      },
    );
  const [gitDir, common] = (await ask(["--git-dir", "--git-common-dir"])) ?? [];
  if (common === undefined) return { owner: realpathSync(folder) };
  const top = (await ask(["--show-toplevel"]))?.[0];
  return { ...(top === undefined ? {} : { top }), gitDir, owner: basename(common) === ".git" ? dirname(common) : common };
}

const isWithin = (path: string, folder: string): boolean => {
  const rest = relative(folder, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
};

interface Run {
  folder: string;
  /** Absent when the run's record cannot be read. */
  record?: { written: string[]; repositories: string[]; whole?: string[] };
}

/** The runs that are going, from the records their starters wrote. A folder without one has not begun to run. */
function runsGoing(): Run[] {
  let names: string[];
  try {
    names = readdirSync(SESSION_FOLDERS_PARENT);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new GitNotLooked(`Git was not run: ${SESSION_FOLDERS_PARENT} cannot be listed, so it is not known which sessions are running`);
  }
  const going: Run[] = [];
  for (const name of names.filter((entry) => entry.startsWith(SESSION_FOLDER_PREFIX))) {
    const folder = join(SESSION_FOLDERS_PARENT, name);
    const whose = whoseFolder(folder);
    // Another account's run cannot write this one's repositories.
    if (whose === "another" || whose === "gone" || isStarterGone(SESSION_FOLDERS_PARENT, name)) continue;
    if (whose === "unknown") {
      going.push({ folder });
      continue;
    }
    try {
      const record = JSON.parse(readFileSync(join(folder, RUN_FILE), "utf-8")) as Run["record"];
      if (!Array.isArray(record?.written) || !Array.isArray(record.repositories)) throw new Error("no record");
      going.push({ folder, record });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") going.push({ folder });
    }
  }
  return going;
}

/** The runs that may write the repository; with them, the first that does not hold its settings. */
function lookRuns(place: Place, { includes, hasWorktreeSettings }: Judged): { mayWrite: boolean; unheld?: string } {
  const folders = [...new Set([place.top ?? place.owner, place.owner])];
  // A working folder with settings of its own is not held by the hold on the repository it shares.
  const holding = hasWorktreeSettings ? folders.slice(0, 1) : folders;
  let mayWrite = false;
  for (const { folder, record } of runsGoing()) {
    if (record !== undefined && !record.written.some((written) => folders.some((own) => isWithin(own, written)))) continue;
    mayWrite = true;
    const isHeld =
      record !== undefined && !includes && (holding.some((own) => record.repositories.includes(own)) || (record.whole ?? []).some((whole) => folders.every((own) => isWithin(own, whole))));
    if (!isHeld) return { mayWrite, unheld: folder };
  }
  return { mayWrite };
}

/** A name as it may be shown: the part of a section's name can be an address with a pass in it. */
const shownName = (name: string): string => name.replace(/\/\/[^/@\s]*@/g, "//***@").replace(/[\x00-\x1f\x7f]/g, "?");

function linesToAllow(owner: string, names: string[]): string {
  const lines = names.map((name) => {
    const first = name.indexOf(".");
    const last = name.lastIndexOf(".");
    const part = first === last ? "" : ` "${shownName(name).slice(first + 1, shownName(name).lastIndexOf("."))}"`;
    return `  [${name.slice(0, first)}${part}]\n  \t${name.slice(last + 1)} = <your value>`;
  });
  return (
    `To allow them for this repository alone, add to your own git settings (~/.gitconfig)\n  [includeIf "gitdir:${owner}/"]\n  \tpath = <a file of yours>\n` +
    `and write into that file, with the values you want:\n${lines.join("\n")}\nA program that lies in the repository can be changed by a session.`
  );
}

const notObeyedSentence = (owner: string, refused: string[]): string => `The settings of ${owner} name ${refused.map(shownName).join(", ")}, which Duncan does not obey. ${linesToAllow(owner, refused)}`;

/** What of a repository's own settings Duncan does not obey, with how the person allows it; undefined when it obeys all that matters. */
export async function notObeyed(folder: string): Promise<string | undefined> {
  refuseNotPlain(folder);
  const { refused } = judge(await settingsOf(folder));
  return refused.length === 0 ? undefined : notObeyedSentence((await placeOf(folder)).owner, refused);
}

/** Which filters Duncan's own git would not run in a folder as the person's git runs them. */
export async function unobeyedFilters(folder: string): Promise<(driver: string) => boolean> {
  refuseNotPlain(folder);
  const settings = await settingsOf(folder);
  const inForce = new Map(settings.map(({ name, value }) => [name, value]));
  const overrides = new Map(judge(settings).overrides);
  return (driver) =>
    ["clean", "process"].some((key) => {
      const name = `filter.${driver}.${key}`;
      return overrides.has(name) && overrides.get(name) !== (inForce.get(name) ?? "");
    });
}

/** The switches of a command: git asked where something lies has to answer with what is set, and a commit runs the person's checks. */
function switchesFor(name: string, { checks }: OwnGitOptions): [string, string][] {
  if (name === "rev-parse" || name === "config") return [];
  return SWITCHES.filter(([setting]) => !(checks === true && setting === "core.hooksPath"));
}

/** The arguments and environment of one command of Duncan's own git in a folder, or the reason it is not run. */
export async function prepareGit(folder: string, args: readonly string[], options: OwnGitOptions = {}): Promise<{ args: string[]; env: NodeJS.ProcessEnv }> {
  const command = commandOf(folder, args);
  refuseNotPlain(command.folder);
  const switches = switchesFor(command.name, options);
  // No transport but for the person's fetch: git fetches nothing while it reads. A commit starts none, and its checks may.
  const transport = options.fetch === true ? { GIT_ALLOW_PROTOCOL: FETCH_TRANSPORTS } : options.checks === true ? {} : { GIT_ALLOW_PROTOCOL: "" };
  let env = baseEnvironment({ ...options.env, ...transport });
  if (!touchesFiles(args, command) || !existsSync(command.folder)) return { args: guarded(args, command), env: withSettings(env, switches) };
  const judged = judge(await settingsOf(command.folder), options);
  const { overrides, refused } = judged;
  const place = await placeOf(command.folder);
  const { mayWrite, unheld } = lookRuns(place, judged);
  if (unheld !== undefined) {
    throw new GitNotLooked(
      `${place.top ?? place.owner} was not looked at: a session is running that may write it and does not hold its settings (${unheld}). Run this again when that session has ended; if none is running, remove that folder`,
    );
  }
  const makes = options.makes === true || options.fetch === true || (MAKES.has(command.name) && args[command.at + 1] !== "list");
  if (makes && refused.length > 0) throw new GitRefused(`Git was not run to ${command.name} in ${place.top ?? place.owner}. ${notObeyedSentence(place.owner, refused)}`);
  // While a run may write here, git is held to the repository that was looked at, so that one made below it since is not taken.
  if (mayWrite && place.top !== undefined && place.gitDir !== undefined) env = { ...env, GIT_DIR: place.gitDir, GIT_WORK_TREE: place.top };
  return { args: guarded(args, command), env: withSettings(env, [...switches, ...overrides]) };
}

/** As ownGit for a caller that cannot wait, for a command that reads no file of the working folder. */
export function ownGitSync(folder: string, args: readonly string[], options: SpawnSyncOptions = {}): { status: number | null; stdout: string } {
  const command = commandOf(folder, args);
  if (touchesFiles(args, command)) throw new GitNotLooked(`git ${command.name} reads files, so it is not run without a look at ${folder}`);
  refuseNotPlain(command.folder);
  const env = withSettings(baseEnvironment({ GIT_ALLOW_PROTOCOL: "" }), switchesFor(command.name, {}));
  const ran = spawnSync("git", guarded(args, command), { timeout: LONGEST_COMMAND_MS, ...options, cwd: folder, env, encoding: "utf-8" });
  return { status: ran.status, stdout: ran.stdout ?? "" };
}

/** Run Duncan's own git in a folder and give its output; a failure is thrown, and GitWithheld when it was not run. */
export async function ownGit(folder: string, args: readonly string[], options: OwnGitOptions = {}): Promise<string> {
  const prepared = await prepareGit(folder, args, options);
  try {
    const { stdout } = await run("git", prepared.args, { cwd: folder, env: prepared.env, maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024, timeout: options.timeout ?? LONGEST_COMMAND_MS });
    return stdout;
  } catch (error) {
    if ((error as { killed?: boolean }).killed === true) throw new GitNotLooked(`${folder} was not looked at: git ${args.join(" ").slice(0, 60)} did not end in time`);
    throw error;
  }
}

import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { chmod, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, stat, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { LIMIT_DENIALS } from "../models/limit.js";
import { secretDenials } from "../secrets/list.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { GitWithheld } from "../utils/own-git.js";
import { git } from "../utils/run-git.js";
import { BENCHMARK_RUNS_DIR_ENV } from "../workspaces/part-settings.js";
import { SETTINGS_FILE } from "../workspaces/settings.js";
import type { Configuration, TaskSource } from "./schema.js";
import type { PillarId, Pillars, StripLines } from "./pillars.js";
import { laySide } from "./side.js";
import { appendPlain, writePlain } from "../utils/plain-write.js";
import { readPlain } from "../utils/plain-read.js";
import { removeTree } from "../utils/remove-tree.js";

/**
 * The run directory: a fresh, self-contained copy of the sources a task names, exported from git at
 * fixed commits so the working trees stay untouched, with the pillars a configuration switches off
 * left out. It sits outside every repository because a host agent loads the CLAUDE.md, AGENTS.md and
 * hooks of every directory above its working directory, and a run must see only what it was given.
 */

const run = promisify(execFile);

export class BenchmarkError extends Error {}

/** Markers by which a host agent would pick up a parent's instructions or a repository around the run. */
export const GUARDED_MARKERS = ["CLAUDE.md", "AGENTS.md", ".ai", ".git"];

/** The benchmark playbook and its wrappers never reach a run: a run must not be able to start a round. */
const ALWAYS_OMITTED = [
  // The tasks hold the expected answers and the records hold earlier runs' answers.
  "domains/it/benchmarks/",
  "domains/it/playbooks/benchmark/",
  ".claude/skills/benchmark/",
  ".gemini/commands/benchmark.toml",
  ".cursor/commands/benchmark.md",
];

/** The same in an install, where the engine has a folder of its own, tasks lie in a workspace and records under assistant. */
const OMITTED_FROM_A_SIDE = ["engine/*/domains/it/playbooks/benchmark/", "workspaces/*/benchmarks/", "assistant/benchmarks/"];

const BASELINE_DATE = "2000-01-01T00:00:00Z";

/** Refuse a runs root with an ancestor (or itself) that a host agent would read instructions or a repository from. */
export function assertRunsRootIsolated(runsRoot: string): void {
  for (let current = resolve(runsRoot); ; current = dirname(current)) {
    const marker = GUARDED_MARKERS.find((name) => existsSync(join(current, name)));
    if (marker !== undefined) {
      throw new BenchmarkError(
        `Runs root ${runsRoot} is not isolated: ${current} holds ${marker}, so a host agent would load it into the run. ` +
          `Set ${BENCHMARK_RUNS_DIR_ENV} or benchmarkRunsDir to a directory outside every repository.`,
      );
    }
    if (dirname(current) === current) return;
  }
}

/**
 * A harness-relative glob as a pattern over entry paths, where directories end in a slash. `*` stays
 * inside a path segment and `**` crosses them; a pattern ending in a slash names a directory.
 */
export function globToRegExp(pattern: string): RegExp {
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${body}$`);
}

/**
 * Binary media a run directory leaves out by default, by extension: screenshots, recordings, audio,
 * PDFs and archives are bytes an agent cannot read and a run does not need, and one project's state
 * alone held 1.2 GB of them. SVG is text and stays.
 */
export const MEDIA_EXTENSIONS = [
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "tif", "ico", "heic",
  "webm", "mp4", "mov", "mkv", "avi",
  "mp3", "wav", "ogg", "m4a",
  "pdf",
  "zip", "tar", "gz", "tgz", "7z",
];

export const isMediaPath = (path: string): boolean => {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") && MEDIA_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
};

/** What a source's export left out. */
export interface MediaLeftOut {
  repo: string;
  at: string;
  files: number;
  bytes: number;
}

/** Media a run keeps: all of it, or the run-directory-relative globs given. */
export type KeepMedia = "all" | string[];

const LITERAL_PATHSPECS_PER_CALL = 500;

/** A git call of the export, its failure named as the export's. */
async function exportGit(repositoryDir: string, source: TaskSource, args: string[]): Promise<string> {
  try {
    return await git(repositoryDir, args);
  } catch (error) {
    const { message } = error as Error;
    throw new BenchmarkError(`Cannot export ${source.repo} at ${source.commit} from ${repositoryDir}: ${error instanceof GitWithheld ? message : message.split("\n")[0]}`);
  }
}

async function archiveInto(repositoryDir: string, source: TaskSource, archive: string, pathspecs: string[]): Promise<void> {
  await exportGit(repositoryDir, source, ["archive", "--format=tar", "-o", archive, source.commit, ...(pathspecs.length === 0 ? [] : ["--", ...pathspecs])]);
}

/** Every file at a source's commit with its size, from the tree alone. */
async function treeFiles(repositoryDir: string, source: TaskSource): Promise<{ path: string; bytes: number }[]> {
  const listing = await exportGit(repositoryDir, source, ["ls-tree", "-r", "-l", "-z", source.commit]);
  return listing
    .split("\0")
    .filter((line) => line !== "")
    .flatMap((line) => {
      const match = /^\d+ blob [0-9a-f]+\s+(\d+|-)\t(.*)$/s.exec(line);
      return match === null ? [] : [{ path: match[2], bytes: match[1] === "-" ? 0 : Number(match[1]) }];
    });
}

/**
 * Export a repository at a commit into a destination directory, without touching the repository.
 * With `media`, binary media are left out in the export itself, so their bytes are never copied, apart
 * from the paths the run keeps; the return says how many files and bytes were left out.
 */
export async function exportSource(
  repositoryDir: string,
  source: TaskSource,
  destination: string,
  media?: { keep: KeepMedia | undefined },
): Promise<MediaLeftOut> {
  const scratch = await mkdtemp(join(tmpdir(), "benchmark-archive-"));
  const leftOut: MediaLeftOut = { repo: source.repo, at: source.at, files: 0, bytes: 0 };
  try {
    await mkdir(destination, { recursive: true });
    const archive = join(scratch, "source.tar");
    if (media === undefined || media.keep === "all") {
      await archiveInto(repositoryDir, source, archive, []);
      await run("tar", ["-xf", archive, "-C", destination]);
      return leftOut;
    }
    const keepPatterns = (media.keep ?? []).map(globToRegExp);
    const runPath = (path: string): string => (source.at === "." ? path : `${source.at}/${path}`);
    const mediaFiles = (await treeFiles(repositoryDir, source)).filter((file) => isMediaPath(file.path));
    const kept = mediaFiles.filter((file) => keepPatterns.some((pattern) => pattern.test(runPath(file.path))));
    for (const file of mediaFiles.filter((entry) => !kept.includes(entry))) {
      leftOut.files += 1;
      leftOut.bytes += file.bytes;
    }
    // Without glob magic a pathspec's * also matches /, so one exclusion per extension covers every depth.
    await archiveInto(repositoryDir, source, archive, [".", ...MEDIA_EXTENSIONS.map((extension) => `:(exclude,icase)*.${extension}`)]);
    await run("tar", ["-xf", archive, "-C", destination]);
    for (let start = 0; start < kept.length; start += LITERAL_PATHSPECS_PER_CALL) {
      const batch = kept.slice(start, start + LITERAL_PATHSPECS_PER_CALL).map((file) => `:(literal)${file.path}`);
      const keptArchive = join(scratch, `kept-${start}.tar`);
      await archiveInto(repositoryDir, source, keptArchive, batch);
      await run("tar", ["-xf", keptArchive, "-C", destination]);
    }
    return leftOut;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Every entry under a directory as a relative path, directories with a trailing slash, depth first. */
async function listEntries(dir: string, base = ""): Promise<string[]> {
  const entries: string[] = [];
  for (const entry of await readdir(join(dir, base), { withFileTypes: true })) {
    const relative = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.isDirectory()) entries.push(`${relative}/`, ...(await listEntries(dir, relative)));
    else entries.push(relative);
  }
  return entries;
}

/** Leave out of a run directory what no run may have and what its task leaves out. Returns the entries removed. */
export async function leaveOut(runDir: string, omit: string[]): Promise<string[]> {
  const patterns = [...ALWAYS_OMITTED, ...omit];
  return removeMatching(runDir, [...patterns, ...(await behindLinkedClaude(runDir, patterns))]);
}

/** What is named under `.claude`, named where it really lies when a source tracks that folder as a link into the project. */
async function behindLinkedClaude(runDir: string, patterns: string[]): Promise<string[]> {
  const folder = join(runDir, ".claude");
  if ((await lstat(folder).catch(() => undefined))?.isSymbolicLink() !== true) return [];
  const top = await realpath(runDir);
  const real = await realpath(folder).catch(() => undefined);
  if (real === undefined || real === top || !isWithin(real, top)) return [];
  return patterns.filter((pattern) => pattern.startsWith(".claude/")).map((pattern) => `${relative(top, real)}/${pattern.slice(".claude/".length)}`);
}

/** Remove everything the patterns name from the run directory, a removed directory taking its contents with it. Returns the entries removed. */
async function removeMatching(runDir: string, patterns: string[]): Promise<string[]> {
  if (patterns.length === 0) return [];
  const matchers = patterns.map(globToRegExp);
  const removedDirectories: string[] = [];
  const removed: string[] = [];
  for (const entry of await listEntries(runDir)) {
    if (removedDirectories.some((prefix) => entry.startsWith(prefix))) continue;
    if (!matchers.some((matcher) => matcher.test(entry))) continue;
    await rm(join(runDir, entry), { recursive: true, force: true });
    removed.push(entry);
    if (entry.endsWith("/")) removedDirectories.push(entry);
  }
  return removed;
}

/** Delete the lines each edit's pattern matches, whole line, from the files its globs name. Returns the files that changed. */
async function stripMatchingLines(runDir: string, edits: StripLines[]): Promise<string[]> {
  if (edits.length === 0) return [];
  const entries = (await listEntries(runDir)).filter((entry) => !entry.endsWith("/") && !entry.startsWith(".git/"));
  const edited: string[] = [];
  for (const edit of edits) {
    const matchers = edit.paths.map(globToRegExp);
    const linePattern = new RegExp(`^(?:${edit.pattern})$`);
    for (const entry of entries.filter((candidate) => matchers.some((matcher) => matcher.test(candidate)))) {
      const text = await readFile(join(runDir, entry), "utf-8");
      const lines = text.split("\n");
      const kept = lines.filter((line) => !linePattern.test(line));
      if (kept.length === lines.length) continue;
      writePlain(join(runDir, entry), kept.join("\n"));
      if (!edited.includes(entry)) edited.push(entry);
    }
  }
  return edited;
}

const PLAYBOOKS_HOME = "domains/it/playbooks";

/**
 * Rebuild the skills map after the playbooks were edited or removed, with the CLI built into the run
 * directory and rooted there. The parent's CLI would index the parent's playbooks, and a map left as
 * exported would still name the skills this run no longer has.
 */
async function regenerateSkillsMap(sourceDir: string): Promise<void> {
  const cli = join(sourceDir, "mcp-server", "dist", "cli.js");
  try {
    await run("node", [cli, "skills-map", "{}"], {
      cwd: sourceDir,
      env: { ...process.env, DUNCAN_ROOT: sourceDir },
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    throw new BenchmarkError(`The skills map could not be rebuilt in ${sourceDir}: ${(error as Error).message.split("\n")[0]}`);
  }
}

function offPillars(configuration: Configuration, pillars: Pillars): Pillars[PillarId][] {
  return configuration.off.map((id) => pillars[id]);
}

type SettingsGroup = { hooks?: { command?: string }[] };
type JsonObject = Record<string, unknown>;

function commandNames(command: unknown, hooks: string[]): boolean {
  return typeof command === "string" && hooks.some((hook) => command.includes(`/.claude/hooks/${hook}`));
}

/** The hook groups with every entry that runs a removed hook dropped, and groups and events left empty dropped too. */
function filterHooks(hooks: unknown, removedHooks: string[]): JsonObject {
  const kept: JsonObject = {};
  for (const [event, groups] of Object.entries((hooks ?? {}) as Record<string, SettingsGroup[]>)) {
    const keptGroups = groups
      .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !commandNames(hook.command, removedHooks)) }))
      .filter((group) => group.hooks.length > 0);
    if (keptGroups.length > 0) kept[event] = keptGroups;
  }
  return kept;
}

/**
 * The run's settings: the hooks of the pillars still on, in the repository's own shape, the harness's
 * command rules, path permissions confined to the run directory, the task's own allowed commands, and a deny rule for any command
 * naming the benchmark runner, which holds whatever the allow list says.
 */
/** A permission rule's path for everything under a directory. A leading double slash marks an absolute filesystem path; a single one is relative to the settings file. */
export const absolutePathRule = (directory: string): string => `/${resolve(directory)}/**`;

/**
 * What a session with nobody watching may not do to the install's money: change the spending limit,
 * or the install's settings file, which holds the address the next session's credential goes to. That
 * file is named by its path, so a repository's own config.json stays editable.
 */
export function moneyDenials(installRoot?: string): string[] {
  const settingsFiles = installRoot === undefined ? [] : [join(installRoot, SETTINGS_FILE), join(installRoot, "mcp-server", SETTINGS_FILE)];
  const resolved = settingsFiles.flatMap((file) => (existsSync(file) ? [file, realpathSync(file)] : [file]));
  return [...LIMIT_DENIALS, ...[...new Set(resolved)].map((file) => `Edit(/${resolve(file)})`)];
}

const RUNNER_COMMAND = "benchmark-run";

/** The signs a command line is written with: the printable ones, the tab and the line break. */
const COMMAND_SIGNS = ["\t", "\n", ...Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index))];

/** How much of a folder's name after the command's is told from it: the default folder goes on with an s and a slash. */
const TOLD_SIGNS = 2;

/** A denial of every command that holds a text, whose signs with a meaning in a pattern, then in a rule, stand for themselves. */
const denialOf = (text: string, end: "" | "*"): string => `Bash(*${text.replace(/[\\*]/g, "\\$&").replace(/[\\()]/g, "\\$&")}${end})`;

/** The denials of any command that names the runner. A rule cannot make an exception, so where the run's own path holds the name, each way it can go on is denied but the path's. */
export function runnerDenials(runDir: string): string[] {
  const goesOnWith = `${resolve(runDir)}/`.split(RUNNER_COMMAND).slice(1).map((rest) => rest.slice(0, TOLD_SIGNS));
  if (goesOnWith.length === 0) return [denialOf(RUNNER_COMMAND, "*")];
  const isOfPath = (text: string): boolean => goesOnWith.some((rest) => rest.startsWith(text));
  const parted = [...new Set(["", ...goesOnWith.flatMap((rest) => Array.from(rest, (_, length) => rest.slice(0, length)))])];
  return parted.flatMap((start) => [
    denialOf(`${RUNNER_COMMAND}${start}`, ""),
    ...COMMAND_SIGNS.filter((sign) => !isOfPath(`${start}${sign}`)).map((sign) => denialOf(`${RUNNER_COMMAND}${start}${sign}`, "*")),
  ]);
}

/** The rules for a side's own command line, in the two ways its pages name it. */
function commandLineRules(runDir: string): string[] {
  const enginesDir = join(runDir, "engine");
  const engines = existsSync(enginesDir) ? readdirSync(enginesDir).map((version) => `engine/${version}/mcp-server/dist/cli.js`) : [];
  return [
    ...(existsSync(join(runDir, LAUNCHER_FILE)) ? [`Bash(./${LAUNCHER_FILE}:*)`] : []),
    ...engines.filter((path) => existsSync(join(runDir, path))).map((path) => `Bash(node ${path}:*)`),
  ];
}

export function buildRunSettings(
  baseSettings: JsonObject,
  runDir: string,
  removedHooks: string[],
  appliedSettings: Record<string, unknown>,
  allowCommands: string[] = [],
  installRoot?: string,
  keepsCommandDenials = false,
): JsonObject {
  const statusLine = baseSettings.statusLine as { command?: string } | undefined;
  const harnessRules = baseSettings.permissions as { allow?: unknown; deny?: unknown } | undefined;
  // Command rules only: a real session runs with the harness's own allow list, but its path rules are relative to
  // the harness, and `../` from a run directory is the round folder with every sibling run in it.
  const commandRules = (rules: unknown): string[] =>
    (Array.isArray(rules) ? rules : []).filter((rule): rule is string => typeof rule === "string" && rule.startsWith("Bash("));
  return {
    ...appliedSettings,
    hooks: filterHooks(baseSettings.hooks, removedHooks),
    ...(statusLine !== undefined && !commandNames(statusLine.command, removedHooks) ? { statusLine } : {}),
    permissions: {
      allow: [...new Set([
        ...commandRules(harnessRules?.allow),
        `Read(${absolutePathRule(runDir)})`,
        `Edit(${absolutePathRule(runDir)})`,
        `Write(${absolutePathRule(runDir)})`,
        "Bash(node mcp-server/dist/cli.js:*)",
        ...allowCommands,
      ])],
      deny: [...runnerDenials(runDir), "Bash(git push:*)", ...moneyDenials(installRoot), ...secretDenials(installRoot), ...(keepsCommandDenials ? commandRules(harnessRules?.deny) : [])],
    },
  };
}

/** Paths of a source to link from its repository. */
export interface LinkedDependencies {
  repo: string;
  paths: string[];
}

export interface RunDirectoryRequest {
  runsRoot: string;
  roundId: string;
  runId: string;
  sources: TaskSource[];
  /** The prepared folder the run starts from, and the task whose files are laid over it. */
  side?: { start: string; task: string };
  /** The repository directory a source's `repo` names. */
  repositoryFor: (repo: string) => string;
  configuration: Configuration;
  pillars: Pillars;
  /** The built `mcp-server/dist/` per harness commit, from ensureHarnessBuild. */
  harnessDist?: Record<string, string>;
  /** The task's own omissions: answer keys that live in its sources. */
  omit?: string[];
  /** The task's opt-in to binary media, which are otherwise left out of every source. */
  keepMedia?: KeepMedia;
  /** A code task's Bash permission patterns, added to the run's allow list. */
  allowCommands?: string[];
  /** The install the round runs for, whose limit and settings file the run's settings deny. */
  installRoot?: string;
  /** Paths inside a source, such as mcp-server/node_modules, symlinked from the repository into the run directory. */
  linkDependencies?: LinkedDependencies | readonly LinkedDependencies[];
  /** What no run may see, so that a dependency folder that holds it is refused. */
  unseen?: readonly string[];
}

export interface RunDirectory {
  runDir: string;
  settingsPath: string;
  /** The single baseline commit of the run directory's own repository. */
  baselineCommit: string;
  /** Per source, the binary media left out of the export. */
  mediaLeftOut: MediaLeftOut[];
  /** The real folders the run directory's dependency links lead to. */
  dependencies: string[];
}

/**
 * Make sure a source that is not the root can be seen by the run directory's own repository. The
 * harness ignores `codebases/`, so without this the baseline would leave the code out and the run's
 * diff would show none of the agent's change to it.
 */
async function unignoreSources(runDir: string, sources: TaskSource[]): Promise<void> {
  const ignoreFile = join(runDir, ".gitignore");
  if (!existsSync(ignoreFile)) return;
  const hidden = new Set(
    sources.filter((source) => source.at !== ".").flatMap((source) => {
      const segments = source.at.split("/");
      return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
    }),
  );
  const lines = (await readFile(ignoreFile, "utf-8")).split("\n");
  writePlain(ignoreFile, lines.filter((line) => !hidden.has(line.trim().replace(/^\//, "").replace(/\/\*?$/, ""))).join("\n"));

  for (const source of sources.filter((entry) => entry.at !== ".")) {
    const ignored = await git(runDir, ["check-ignore", "-q", "--", `${source.at}/probe`]).then(() => true, () => false);
    if (ignored) throw new BenchmarkError(`${source.at} is ignored by the harness's ignore rules, so the run's diff would not show changes to it.`);
  }
}

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** The links under a folder, as paths. */
async function linksUnder(folder: string): Promise<string[]> {
  const links: string[] = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) links.push(path);
    else if (entry.isDirectory()) links.push(...(await linksUnder(path)));
  }
  return links;
}

/**
 * The real folders of a run's linked dependencies, which the run is shown beside its own. One that can
 * only be shown with more is refused by path: a folder that holds what a run may not see, or a link in
 * it that leads out, such as to the source of a sibling package.
 */
export async function dependencyFolders(paths: readonly string[], unseen: readonly string[]): Promise<string[]> {
  const folders = [...new Set(paths.filter((path) => existsSync(path)).map((path) => realpathSync(path)))];
  for (const folder of folders) {
    const held = unseen.filter((path) => existsSync(path)).find((path) => isWithin(realpathSync(path), folder));
    if (held !== undefined) throw new BenchmarkError(`A run cannot be shown the dependencies in ${folder} alone: ${folder} holds ${held}.`);
    for (const link of await linksUnder(folder)) {
      if (!existsSync(link)) continue;
      const target = realpathSync.native(link);
      if (!folders.some((shown) => isWithin(target, shown))) throw new BenchmarkError(`A run cannot be shown the dependencies in ${folder} alone: ${link} leads to ${target}.`);
    }
  }
  return folders;
}

/** Where linked dependencies lie in their repositories. */
export const linkedPaths = (linked: readonly LinkedDependencies[], repositoryFor: (repo: string) => string): string[] =>
  linked.flatMap((link) => link.paths.map((path) => join(repositoryFor(link.repo), path)));

/** A link the runner laid in a run directory: where, from its top, and what it leads to. */
export interface PlacedLink {
  at: string;
  target: string;
}

/** Symlink dependency paths, such as mcp-server/node_modules, from a repository's working tree into a directory holding its export. Answers the links it made. */
export async function linkDependencyPaths(directory: string, repositoryDir: string, paths: string[]): Promise<PlacedLink[]> {
  const made: PlacedLink[] = [];
  for (const path of paths) {
    const target = join(repositoryDir, path);
    if (!existsSync(target)) throw new BenchmarkError(`Cannot link ${path}: ${target} does not exist. Install the dependencies there first.`);
    const link = join(directory, path);
    if (existsSync(link)) continue;
    await mkdir(dirname(link), { recursive: true });
    const real = await realpath(target);
    await symlink(real, link, "dir");
    made.push({ at: link, target: real });
  }
  return made;
}

/** Link a code task's dependency directories, kept out of the baseline so they are not part of the run's diff. */
async function linkDependencies(runDir: string, request: RunDirectoryRequest, { repo, paths }: LinkedDependencies): Promise<PlacedLink[]> {
  const source = request.sources.find((entry) => entry.repo === repo);
  if (source === undefined) throw new BenchmarkError(`linkDependencies names ${repo}, which is not one of the task's sources.`);
  const made = await linkDependencyPaths(join(runDir, source.at), request.repositoryFor(repo), paths);
  // No trailing slash: a symlink is not a directory to git's ignore rules.
  appendPlain(join(runDir, source.at, ".gitignore"), paths.map((path) => `\n${path}\n`).join(""));
  return made;
}

/** Settings for git that reads a run's files: the person's own, the system's among them, play no part. */
export const GIT_WITHOUT_SETTINGS: Readonly<Record<string, string>> = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_ATTR_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: "0",
  GIT_CONFIG_PARAMETERS: "",
  HOME: "/dev/null",
  XDG_CONFIG_HOME: "/dev/null",
};

/** Where a run's start is kept: beside the rounds, outside every run directory, so no session is shown it. */
export const startOfRun = (runDir: string): string => {
  const round = dirname(runDir);
  return join(dirname(round), ".starts", basename(round), basename(runDir));
};

/** The file of the start that names the tree of what the run directory held. */
export const START_TREE_FILE = "start-tree";

/** Keep what a run directory holds now, before its session, in a git folder of the runner's own that the change is later read against. */
export async function keepStart(runDir: string): Promise<void> {
  const start = startOfRun(runDir);
  await mkdir(start, { recursive: true });
  await git(runDir, ["init", "-q", "--bare", "--template=", start], GIT_WITHOUT_SETTINGS);
  const environment = { ...GIT_WITHOUT_SETTINGS, GIT_DIR: start, GIT_WORK_TREE: runDir };
  await git(runDir, ["add", "-A"], environment);
  writePlain(join(start, START_TREE_FILE), await git(runDir, ["write-tree"], environment));
}

const LINKS_FILE = "run-links.json";

/** The links the runner laid in a run directory, from its own note of them. */
export function keptLinks(runDir: string): PlacedLink[] {
  const note = join(startOfRun(runDir), LINKS_FILE);
  return existsSync(note) ? (JSON.parse(readPlain(note)) as PlacedLink[]) : [];
}

/** A copy of what stands at `from`, of plain files and folders: what leads out of the run directory, or back to a folder being copied, is left out. */
async function copyInside(from: string, to: string, runDir: string, above: readonly string[]): Promise<void> {
  const real = await realpath(from).catch(() => undefined);
  if (real === undefined || !isWithin(real, runDir) || above.some((folder) => isWithin(folder, real))) return;
  const found = await stat(real);
  if (found.isFile()) await copyFile(real, to);
  if (!found.isDirectory()) return;
  await mkdir(to);
  for (const name of await readdir(real)) await copyInside(join(real, name), join(to, name), runDir, [...above, real]);
}

/** A link a source tracks: a project's own, to a place inside the run directory, becomes a plain copy; any other is taken out. */
async function makePlain(path: string, runDir: string): Promise<void> {
  if ((await lstat(path).catch(() => undefined))?.isSymbolicLink() !== true) return;
  const target = await realpath(path).catch(() => undefined);
  await unlink(path);
  if (target !== undefined) await copyInside(target, path, runDir, [dirname(path)]);
}

/** The settings files a session opened in a run directory reads. */
const RUN_SETTINGS = ["settings.json", "settings.local.json"];

const keptSettingsOf = (runDir: string, name: string): string => join(startOfRun(runDir), `run-${name}`);

/** Keep the run's settings beside its start, where no session writes, and answer the file its sessions are handed. */
function keepRunSettings(runDir: string): string {
  for (const name of RUN_SETTINGS) {
    const path = join(runDir, ".claude", name);
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === true) writePlain(keptSettingsOf(runDir, name), readPlain(path));
  }
  return keptSettingsOf(runDir, RUN_SETTINGS[0]);
}

/** Write a run's settings anew from what the runner kept, whatever a session left at their places. */
export async function laySettings(runDir: string): Promise<void> {
  await chmod(runDir, 0o700);
  const folder = join(runDir, ".claude");
  const found = await lstat(folder).catch(() => undefined);
  if (found !== undefined && !found.isDirectory()) await removeTree(folder);
  await mkdir(folder, { recursive: true });
  await chmod(folder, 0o700);
  for (const name of RUN_SETTINGS) {
    await removeTree(join(folder, name));
    const kept = keptSettingsOf(runDir, name);
    if (existsSync(kept)) writePlain(join(folder, name), readPlain(kept));
  }
}

/** Take a run's start away once nothing reads it again. */
export async function dropStart(runDir: string): Promise<void> {
  const start = startOfRun(runDir);
  await rm(start, { recursive: true, force: true });
  // Taken away while empty: another round may keep its starts beside this one's.
  for (const folder of [dirname(start), dirname(dirname(start))]) await rmdir(folder).catch(() => undefined);
}

/** Build a run directory: export, omit, write settings, then one baseline commit and no remote. */
export async function buildRunDirectory(request: RunDirectoryRequest): Promise<RunDirectory> {
  assertRunsRootIsolated(request.runsRoot);
  const runDir = join(resolve(request.runsRoot), request.roundId, request.runId);
  if (existsSync(runDir)) throw new BenchmarkError(`Run directory ${runDir} already exists; the runner never reuses or deletes one.`);
  const harnessModules = request.sources.flatMap((source) => {
    const dist = source.repo === "harness" ? request.harnessDist?.[source.commit] : undefined;
    return dist === undefined ? [] : [join(dirname(dist), "node_modules")];
  });
  const linked = [request.linkDependencies ?? []].flat();
  const dependencies = await dependencyFolders([...harnessModules, ...linkedPaths(linked, request.repositoryFor)], [...linked.map((link) => request.repositoryFor(link.repo)), ...(request.unseen ?? [])]);
  await mkdir(dirname(runDir), { recursive: true });
  await mkdir(runDir);
  if (request.side !== undefined) await laySide(request.side.start, request.side.task, runDir);

  const mediaLeftOut: MediaLeftOut[] = [];
  for (const source of request.sources) {
    mediaLeftOut.push(await exportSource(request.repositoryFor(source.repo), source, join(runDir, source.at), { keep: request.keepMedia }));
  }

  const off = offPillars(request.configuration, request.pillars);
  const removedHooks = off.flatMap((pillar) => pillar.hooks);
  const leftOut = [
    ...(request.side === undefined ? [] : OMITTED_FROM_A_SIDE),
    ...(request.omit ?? []),
    ...off.flatMap((pillar) => pillar.paths),
    ...removedHooks.map((hook) => `.claude/hooks/${hook}`),
  ];
  const stripped = off.flatMap((pillar) => pillar.stripLines);
  // Taken away here so that no copy of a link carries it along, and again below for what the copy and the build bring.
  const removedFirst = await leaveOut(runDir, leftOut);
  const editedFirst = await stripMatchingLines(runDir, stripped);

  // Before anything under .claude is read or written, and before the baseline and the start.
  const top = await realpath(runDir);
  for (const path of [".claude", ...RUN_SETTINGS.map((name) => join(".claude", name))]) await makePlain(join(top, path), top);

  await git(runDir, ["init", "-q", "-b", "main"]);
  await unignoreSources(runDir, request.sources);

  const links: PlacedLink[] = [];
  for (const source of request.sources) {
    const dist = source.repo === "harness" ? request.harnessDist?.[source.commit] : undefined;
    if (dist === undefined) continue;
    await cp(dist, join(runDir, source.at, "mcp-server", "dist"), { recursive: true });
    // Ignored so the build output stays out of the baseline and out of the run's diff.
    appendPlain(join(runDir, source.at, ".gitignore"), "\nmcp-server/dist/\n");

    // The built CLI imports its dependencies, so without them every hook and the CLI itself would fail to start.
    const modules = join(dirname(dist), "node_modules");
    if (existsSync(modules)) {
      const link = { at: join(runDir, source.at, "mcp-server", "node_modules"), target: await realpath(modules) };
      await symlink(link.target, link.at, "dir");
      links.push(link);
      // No trailing slash: a symlink is not a directory to git's ignore rules.
      appendPlain(join(runDir, source.at, ".gitignore"), "mcp-server/node_modules\n");
    }
  }

  for (const link of linked) links.push(...(await linkDependencies(runDir, request, link)));

  const removedAgain = await leaveOut(runDir, leftOut);
  const editedAgain = await stripMatchingLines(runDir, stripped);
  const changed = [...removedFirst, ...editedFirst, ...removedAgain, ...editedAgain];

  for (const source of request.sources.filter((entry) => entry.repo === "harness")) {
    const sourceDir = join(runDir, source.at);
    const playbooksChanged = changed.some((entry) => entry === `${join(source.at, PLAYBOOKS_HOME)}/` || entry.startsWith(`${join(source.at, PLAYBOOKS_HOME)}/`));
    const hasBuild = request.harnessDist?.[source.commit] !== undefined;
    if (playbooksChanged && hasBuild && existsSync(join(sourceDir, PLAYBOOKS_HOME))) await regenerateSkillsMap(sourceDir);
  }

  const settingsPath = join(runDir, ".claude", "settings.json");
  let baseSettings: JsonObject = {};
  try {
    baseSettings = JSON.parse(await readFile(settingsPath, "utf-8")) as JsonObject;
  } catch {
    // A harness without settings gives the run none to inherit.
  }
  const appliedSettings = Object.fromEntries(
    off.flatMap((pillar) => (pillar.setting === undefined ? [] : [[pillar.setting.key, pillar.setting.off] as const])),
  );
  await mkdir(dirname(settingsPath), { recursive: true });
  writePlain(settingsPath, `${JSON.stringify(buildRunSettings(baseSettings, runDir, removedHooks, appliedSettings, [...(request.side === undefined ? [] : commandLineRules(runDir)), ...(request.allowCommands ?? [])], request.installRoot, request.side !== undefined), null, 2)}\n`);

  const author = {
    GIT_AUTHOR_NAME: "benchmark",
    GIT_AUTHOR_EMAIL: "benchmark@localhost",
    GIT_AUTHOR_DATE: BASELINE_DATE,
    GIT_COMMITTER_NAME: "benchmark",
    GIT_COMMITTER_EMAIL: "benchmark@localhost",
    GIT_COMMITTER_DATE: BASELINE_DATE,
  };
  await git(runDir, ["add", "-A"], author);
  await git(runDir, ["-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "baseline"], author);
  const baselineCommit = (await git(runDir, ["rev-parse", "HEAD"])).trim();
  await keepStart(runDir);
  const keptSettings = keepRunSettings(runDir);
  writePlain(join(startOfRun(runDir), LINKS_FILE), JSON.stringify(links.map(({ at, target }) => ({ at: relative(runDir, at), target }))));

  return { runDir, settingsPath: keptSettings, baselineCommit, mediaLeftOut, dependencies };
}

/** The full sha a repository's HEAD names. */
export async function headCommit(dir: string): Promise<string> {
  try {
    return (await git(dir, ["rev-parse", "HEAD"])).trim();
  } catch {
    throw new BenchmarkError(`${dir} is not a git repository with a commit; the benchmark records the harness commit.`);
  }
}

const BUILD_CACHE_DIR = ".build-cache";

const BUILD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The harness built once per commit, so a run's hooks and CLI work. `mcp-server/dist/` is not in git,
 * so the export lacks it and every hook would silently do nothing. The build runs in a cache under the
 * runs root keyed by the commit, with the source repository's dependencies linked rather than
 * installed. Returns the cache's `mcp-server/dist/`; a failed build is an error that stops the round.
 */
export async function ensureHarnessBuild(harnessDir: string, commit: string, runsRoot: string): Promise<string> {
  assertRunsRootIsolated(runsRoot);
  const cacheDir = join(resolve(runsRoot), BUILD_CACHE_DIR, commit);
  const dist = join(cacheDir, "mcp-server", "dist");
  if (existsSync(dist)) return dist;

  await rm(cacheDir, { recursive: true, force: true });
  await mkdir(dirname(cacheDir), { recursive: true });
  await exportSource(harnessDir, { repo: "harness", commit, at: "." }, cacheDir);
  const modules = join(harnessDir, "mcp-server", "node_modules");
  if (existsSync(modules)) await symlink(modules, join(cacheDir, "mcp-server", "node_modules"), "dir");

  try {
    await run("npm", ["run", "build"], { cwd: join(cacheDir, "mcp-server"), env: process.env, timeout: BUILD_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  } catch (error) {
    await rm(cacheDir, { recursive: true, force: true });
    const output = `${(error as { stdout?: string }).stdout ?? ""}${(error as { stderr?: string }).stderr ?? ""}`.trim();
    throw new BenchmarkError(`The harness build failed at ${commit}; no run was started. ${output.slice(-400)}`);
  }
  if (!existsSync(dist)) throw new BenchmarkError(`The harness build at ${commit} produced no mcp-server/dist/; no run was started.`);
  return dist;
}

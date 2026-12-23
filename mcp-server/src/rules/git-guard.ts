import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { shellQuote } from "../heavy/shell.js";
import { systemPaths } from "../utils/windows.js";
import { hasOption, type Act } from "./checks.js";
import { readCommand, type CommandReading, type ProgramRun } from "./command.js";
import type { DecideContext, RuleFinding } from "./decide.js";
import type { LoadedRule } from "./load.js";
import { duncanRunOf, heavyRunLine } from "./memory-guard.js";

/**
 * The guard of the shipped rule on git: what makes or rewrites history, sends it somewhere, deletes a
 * branch, a worktree, a stash or a tag, throws away uncommitted work or changes the remotes is refused
 * to an agent by what the command does, and so is what reaches the same end with the GitHub command
 * line. Reading, fetch, a new branch or worktree, staging, stash and apply stay allowed.
 */

export const GIT_RULE = "git-is-the-persons";

export type GitActKind = "history" | "send" | "delete" | "discard" | "remotes";

/** One refused act on a line: the run, what it does, and of which kind. */
export interface GitRefusal {
  run: ProgramRun;
  what: string;
  kind: GitActKind;
}

const INSTEAD: Record<GitActKind, string> = {
  history: "Stage the change with git add and give the person the commit message to use; the person commits.",
  send: "Say what is ready to be sent and give the person the command; the person sends it.",
  delete: "Name what you would delete and why, and leave it to the person.",
  discard: "Keep the work: stash it with git stash, or name what you would throw away and leave it to the person.",
  remotes: "Name the remote and the address you would set, and leave it to the person.",
};

const MAX_DEPTH = 8;
const SHOWN_LENGTH = 200;

/** Subcommands refused whatever their options. */
const REFUSED_SUBCOMMANDS: Record<string, [GitActKind, string]> = {
  commit: ["history", "makes a commit"],
  merge: ["history", "merges into the branch"],
  rebase: ["history", "rewrites history"],
  "cherry-pick": ["history", "makes commits"],
  revert: ["history", "makes a commit"],
  am: ["history", "makes commits from patches"],
  pull: ["history", "merges or rebases what it fetches"],
  reset: ["history", "moves the branch and may throw away work"],
  "filter-branch": ["history", "rewrites history"],
  "filter-repo": ["history", "rewrites history"],
  "commit-tree": ["history", "makes a commit"],
  "update-ref": ["history", "moves or deletes a reference"],
  "fast-import": ["history", "writes history"],
  push: ["send", "sends to a remote"],
  "send-pack": ["send", "sends to a remote"],
  "http-push": ["send", "sends to a remote"],
  restore: ["discard", "throws away uncommitted work"],
  rm: ["discard", "removes files"],
  prune: ["discard", "deletes objects no commit reaches"],
};

/** Subcommands refused for some of their actions, the action being their first word that is no option. */
const REFUSED_ACTIONS: Record<string, Record<string, [GitActKind, string]>> = {
  subtree: { push: ["send", "sends to a remote"], add: ["history", "makes a commit"], merge: ["history", "makes a commit"], pull: ["history", "makes a commit"] },
  lfs: { push: ["send", "sends to a remote"] },
  worktree: { remove: ["delete", "deletes a worktree"], prune: ["delete", "deletes the records of worktrees"] },
  reflog: { expire: ["discard", "throws away what could bring work back"], delete: ["discard", "throws away what could bring work back"] },
  remote: Object.fromEntries(["add", "remove", "rm", "rename", "set-url", "set-head", "set-branches"].map((action) => [action, ["remotes", "changes the remotes"]])),
  notes: Object.fromEntries(["add", "append", "copy", "edit", "merge", "remove", "prune"].map((action) => [action, ["history", "writes notes into history"]])),
};

/** git's own commands, which an alias of the same name in git's settings does not replace. */
const GIT_COMMANDS = new Set([
  ...Object.keys(REFUSED_SUBCOMMANDS),
  ...Object.keys(REFUSED_ACTIONS),
  ...["add", "annotate", "apply", "archive", "bisect", "blame", "branch", "bundle", "cat-file", "check-attr", "check-ignore", "check-ref-format", "checkout", "checkout-index", "cherry"],
  ...["citool", "clean", "clone", "commit-graph", "config", "count-objects", "credential", "describe", "diff", "diff-files", "diff-index", "diff-tree", "difftool", "fast-export"],
  ...["fetch", "fetch-pack", "for-each-ref", "format-patch", "fsck", "gc", "grep", "gui", "hash-object", "help", "init", "instaweb", "interpret-trailers", "log", "ls-files"],
  ...["ls-remote", "ls-tree", "maintenance", "merge-base", "merge-file", "merge-tree", "mergetool", "mktag", "mktree", "mv", "name-rev", "pack-objects", "range-diff", "read-tree"],
  ...["repack", "replace", "request-pull", "rerere", "rev-list", "rev-parse", "send-email", "shortlog", "show", "show-branch", "show-ref", "sparse-checkout", "stash", "status", "submodule"],
  ...["switch", "symbolic-ref", "tag", "update-index", "var", "verify-commit", "verify-tag", "version", "whatchanged", "write-tree", "lfs"],
]);

/** What git only says, and does not do, when it is the first word after the subcommand. */
const SAYS_ONLY: Record<string, Set<string>> = { commit: new Set(["--dry-run"]), push: new Set(["--dry-run", "-n"]), rm: new Set(["--dry-run", "-n"]), prune: new Set(["--dry-run", "-n"]) };

const NOTES_VALUE_OPTIONS = new Set(["--ref"]);
const GH_VALUE_OPTIONS = new Set(["-R", "--repo", "--hostname"]);
const PACKAGE_VALUE_OPTIONS = new Set(["--prefix", "-C", "--dir", "-w", "--workspace", "--filter"]);
const TAG_VALUE_OPTIONS = new Set(["-m", "-F", "-u", "--message", "--file", "--local-user", "--sort", "--format", "--cleanup", "--trailer"]);
const TAG_OPTIONAL_VALUE_OPTIONS = new Set(["--contains", "--no-contains", "--points-at", "--merged", "--no-merged"]);
const CHECKOUT_VALUE_OPTIONS = new Set(["-b", "-B", "--orphan"]);
const CONFIG_VALUE_OPTIONS = new Set(["-f", "--file", "--blob", "--type", "--default", "--comment", "--value"]);
const CONFIG_ACTIONS = new Set(["set", "unset", "get", "list", "edit", "rename-section", "remove-section", "get-color", "get-colorbool"]);
const GH_API_VALUE_OPTIONS = new Set(["-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--cache", "--hostname", "-p", "--preview"]);

type Judged = { refusals: GitRefusal[]; unsure: string[] };

/** The words that are no option, with the values of the options named left out; everything after -- counts. */
function positional(words: string[], valueOptions: Set<string>, optionalValues: Set<string> = new Set()): string[] {
  const found: string[] = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word === "--") return [...found, ...words.slice(index + 1)];
    if (!word.startsWith("-") || word === "-") {
      found.push(word);
      continue;
    }
    if (word.includes("=")) continue;
    if (valueOptions.has(word)) index++;
    else if (optionalValues.has(word) && words[index + 1] !== undefined && !words[index + 1].startsWith("-")) index++;
  }
  return found;
}

const firstAction = (words: string[]): string | undefined => words.find((word) => !word.startsWith("-"));

const madeAtRunTime = (word: string): boolean => word.includes("$") || word.includes("__duncan_substitution_");

/** The repository's git folder and the folder of what its worktrees share, found from a folder inside it. */
export function gitFolders(folder: string | undefined, gitDirOption?: string): { top: string; gitDir: string; commonDir: string } | undefined {
  const { resolve } = systemPaths();
  let gitDir: string | undefined;
  let top: string | undefined;
  if (gitDirOption !== undefined && folder !== undefined) [gitDir, top] = [resolve(folder, gitDirOption), folder];
  for (let current = folder; gitDir === undefined && current !== undefined; current = dirname(current) === current ? undefined : dirname(current)) {
    const dotGit = join(current, ".git");
    try {
      if (statSync(dotGit).isDirectory()) gitDir = dotGit;
      else {
        const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf-8"));
        if (pointer !== null) gitDir = resolve(current, pointer[1].trim());
      }
      top = current;
    } catch {
      // No .git here; look one folder up.
    }
  }
  if (gitDir === undefined || top === undefined) return undefined;
  let commonDir = gitDir;
  try {
    commonDir = resolve(gitDir, readFileSync(join(gitDir, "commondir"), "utf-8").trim());
  } catch {
    // A main worktree shares nothing with another.
  }
  return { top, gitDir, commonDir };
}

/** The value of an alias in a git settings file, read as git reads its sections; the last definition wins. */
function aliasIn(file: string, name: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch {
    return undefined;
  }
  let section = "";
  let found: string | undefined;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[([^\]]+)\]/.exec(line);
    if (header !== null) {
      section = header[1].trim().toLowerCase();
      continue;
    }
    if (section !== "alias") continue;
    const entry = /^([A-Za-z0-9-]+)\s*=\s*(.*)$/.exec(line);
    if (entry === null || entry[1].toLowerCase() !== name.toLowerCase()) continue;
    let value = entry[2].trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1).replace(/\\(["\\])/g, "$1");
    found = value;
  }
  return found;
}

/** An alias kept in git's settings: the system's, the person's and the repository's, the last one read winning. */
function gitAliasFromSettings(name: string, folder: string | undefined, gitDirOption: string | undefined, home: string): string | undefined {
  const repository = gitFolders(folder, gitDirOption);
  const files = ["/etc/gitconfig", join(home, ".config", "git", "config"), join(home, ".gitconfig"), ...(repository === undefined ? [] : [join(repository.commonDir, "config"), join(repository.gitDir, "config.worktree")])];
  let found: string | undefined;
  for (const file of files) found = aliasIn(file, name) ?? found;
  return found;
}

function isBranch(name: string, folder: string): boolean {
  const repository = gitFolders(folder, undefined);
  if (repository === undefined) return false;
  try {
    if (statSync(join(repository.commonDir, "refs", "heads", name)).isFile()) return true;
  } catch {
    // Not a loose reference; it may be a packed one.
  }
  try {
    return readFileSync(join(repository.commonDir, "packed-refs"), "utf-8").split("\n").some((line) => line.endsWith(` refs/heads/${name}`));
  } catch {
    return false;
  }
}

class GitJudge {
  private readonly judged: Judged = { refusals: [], unsure: [] };

  constructor(
    private readonly home: string,
    private readonly platform?: NodeJS.Platform,
  ) {}

  judge(reading: CommandReading, depth: number): Judged {
    for (const part of reading.unreadable) if (part.mayBeAnything === true || /\b(git|gh)\b/.test(part.text)) this.judged.unsure.push(`${part.text} (${part.reason})`);
    for (const run of reading.runs) {
      if (run.program === "git") this.judgeGit(run, depth);
      else if (run.program === "gh") this.judgeGitHub(run, depth);
      else if (run.program === "npm" || run.program === "pnpm") this.judgePackageVersion(run);
      else this.judgeHeavyRun(run, reading, depth);
    }
    return this.judged;
  }

  private refuse(run: ProgramRun, kind: GitActKind, what: string): void {
    this.judged.refusals.push({ run, kind, what });
  }

  /** Read a text as a line of its own, from the run's folder, when an alias or a setting stands for one. */
  private readAgain(line: string, folder: string | undefined, depth: number): void {
    if (depth >= MAX_DEPTH) {
      this.judged.unsure.push(`${line} (nested more than ${MAX_DEPTH} deep)`);
      return;
    }
    this.judge(readCommand(line, folder ?? "/", this.home, this.platform), depth + 1);
  }

  private judgeGit(run: ProgramRun, depth: number): void {
    const git = run.git;
    const subcommand = git?.subcommand ?? null;
    if (git === undefined || subcommand === null) return;
    if (madeAtRunTime(subcommand)) {
      this.judged.unsure.push(`${shown(run)} (the subcommand is only known when the line runs)`);
      return;
    }
    if (git.alias === undefined && !GIT_COMMANDS.has(subcommand)) {
      const gitDirAt = git.options.indexOf("--git-dir");
      const gitDirOption = gitDirAt === -1 ? git.options.find((option) => option.startsWith("--git-dir="))?.slice("--git-dir=".length) : git.options[gitDirAt + 1];
      const standsFor = gitAliasFromSettings(subcommand, git.folder, gitDirOption, this.home);
      if (standsFor !== undefined) {
        const line = ["git", ...git.options, "-c", `alias.${subcommand}=${standsFor}`, subcommand, ...git.arguments].map(shellQuote).join(" ");
        this.readAgain(line, run.folder, depth);
      }
      return;
    }
    const words = git.arguments;
    if (words[0] === "--help" || SAYS_ONLY[subcommand]?.has(words[0])) return;
    const whole = REFUSED_SUBCOMMANDS[subcommand];
    if (whole !== undefined) return this.refuse(run, whole[0], whole[1]);
    const action = REFUSED_ACTIONS[subcommand]?.[(subcommand === "notes" ? positional(words, NOTES_VALUE_OPTIONS)[0] : firstAction(words)) ?? ""];
    if (action !== undefined) return this.refuse(run, action[0], action[1]);

    switch (subcommand) {
      case "branch":
        if (["-d", "-D", "--delete"].some((option) => hasOption(words, option))) return this.refuse(run, "delete", "deletes a branch");
        if (["-f", "--force", "-M", "-C"].some((option) => hasOption(words, option))) return this.refuse(run, "history", "moves or overwrites a branch");
        return;
      case "stash":
        // The action stands first or not at all; after an option a word is that option's value.
        if (words[0] === "drop") return this.refuse(run, "delete", "deletes a stash");
        if (words[0] === "clear") return this.refuse(run, "delete", "deletes every stash");
        return;
      case "worktree":
        if (firstAction(words) === "add" && hasOption(words, "-B")) return this.refuse(run, "history", "moves a branch that exists");
        return;
      case "fetch": {
        const isForced = ["-f", "--force"].some((option) => hasOption(words, option));
        if (positional(words, new Set()).some((word) => /^\+?[^:]*:(?!refs\/(remotes|tags)\/)./.test(word) && !word.includes("://") && !/^[^/:]+@/.test(word) && (isForced || word.startsWith("+")))) this.refuse(run, "history", "moves a branch that exists");
        return;
      }
      case "checkout-index":
        if (["-f", "--force"].some((option) => hasOption(words, option))) this.refuse(run, "discard", "throws away changes to files");
        return;
      case "read-tree":
        if (["-u", "--reset"].some((option) => hasOption(words, option))) this.refuse(run, "discard", "throws away changes to files");
        return;
      case "tag":
        return this.judgeTag(run, words);
      case "checkout":
        return this.judgeCheckout(run, words, git.folder);
      case "switch":
        if (["-f", "--force", "--discard-changes"].some((option) => hasOption(words, option))) return this.refuse(run, "discard", "throws away uncommitted work");
        if (["-C", "--force-create"].some((option) => hasOption(words, option))) return this.refuse(run, "history", "moves a branch that exists");
        return;
      case "clean":
        if (!["-n", "--dry-run"].some((option) => hasOption(words, option))) this.refuse(run, "discard", "deletes untracked files");
        return;
      case "replace":
        if (!["-l", "--list"].some((option) => hasOption(words, option)) && positional(words, new Set(["--format"])).length > 0) this.refuse(run, "history", "replaces objects of history");
        return;
      case "submodule": {
        const submoduleAction = firstAction(words);
        if (submoduleAction === "foreach") {
          const text = words.slice(words.indexOf("foreach") + 1).filter((word) => !word.startsWith("-"));
          if (text.length > 0) this.readAgain(text.join(" "), git.folder, depth);
          return;
        }
        if (submoduleAction !== undefined && submoduleAction !== "status" && submoduleAction !== "summary") this.refuse(run, "remotes", "changes the submodules");
        return;
      }
      case "config":
        return this.judgeConfig(run, words, depth);
      default:
        return;
    }
  }

  private judgeTag(run: ProgramRun, words: string[]): void {
    if (["-d", "--delete"].some((option) => hasOption(words, option))) return this.refuse(run, "delete", "deletes a tag");
    if (["-l", "--list", "-v", "--verify", "-n*"].some((option) => hasOption(words, option))) return;
    const making = ["-a", "--annotate", "-s", "--sign", "-m", "--message", "-F", "--file", "-f", "--force", "-u", "--local-user"].some((option) => hasOption(words, option));
    if (making || positional(words, TAG_VALUE_OPTIONS, TAG_OPTIONAL_VALUE_OPTIONS).length > 0) this.refuse(run, "history", "makes or moves a tag");
  }

  private judgeCheckout(run: ProgramRun, words: string[], folder: string | undefined): void {
    if (["-f", "--force", "-p", "--patch", "--ours", "--theirs", "--pathspec-from-file"].some((option) => hasOption(words, option))) return this.refuse(run, "discard", "throws away uncommitted work");
    if (hasOption(words, "-B")) return this.refuse(run, "history", "moves a branch that exists");
    const end = words.indexOf("--");
    if (end !== -1 && words.length > end + 1) return this.refuse(run, "discard", "throws away changes to files");
    if (["-b", "--orphan"].some((option) => hasOption(words, option))) return;
    const names = positional(end === -1 ? words : words.slice(0, end), CHECKOUT_VALUE_OPTIONS);
    if (names.length > 1) return this.refuse(run, "discard", "puts files back as they were in a commit");
    const [name] = names;
    if (name === undefined) return;
    if (name.startsWith(":") || /[*?[]/.test(name)) return this.refuse(run, "discard", "throws away changes to files");
    if (folder === undefined || madeAtRunTime(name)) {
      this.judged.unsure.push(`${shown(run)} (whether ${name} is a branch or a file is only known when the line runs)`);
      return;
    }
    if (existsSync(systemPaths(this.platform).resolve(folder, name)) && !isBranch(name, folder)) this.refuse(run, "discard", `throws away the changes to ${name}`);
  }

  private judgeConfig(run: ProgramRun, words: string[], depth: number): void {
    const names = positional(words, CONFIG_VALUE_OPTIONS);
    const action = names[0] !== undefined && !names[0].includes(".") && CONFIG_ACTIONS.has(names[0]) ? names[0] : undefined;
    const [key, value] = action === undefined ? names : names.slice(1);
    const writingOption = ["--add", "--unset", "--unset-all", "--replace-all", "--rename-section", "--remove-section"].some((option) => hasOption(words, option));
    const reading = ["--get", "--get-all", "--get-regexp", "--get-urlmatch", "-l", "--list"].some((option) => hasOption(words, option));
    if (action === "edit" || hasOption(words, "-e") || hasOption(words, "--edit")) {
      this.judged.unsure.push(`${shown(run)} (the settings are changed in an editor)`);
      return;
    }
    const writes = action === undefined ? writingOption || (!reading && value !== undefined) : ["set", "unset", "rename-section", "remove-section"].includes(action);
    if (!writes || key === undefined) return;
    const lowered = key.toLowerCase();
    if (lowered.startsWith("remote.") || lowered.startsWith("url.")) return this.refuse(run, "remotes", "changes the remotes");
    if (lowered.startsWith("alias.") && value !== undefined) {
      const before = this.judged.refusals.length;
      this.readAgain(value.startsWith("!") ? value.slice(1) : `git ${value}`, run.folder, depth);
      const inner = this.judged.refusals.splice(before);
      if (inner.length > 0) this.refuse(run, inner[0].kind, `sets an alias that ${inner[0].what}`);
    }
  }

  /** A new version of a package is committed and tagged unless the line says otherwise. */
  private judgePackageVersion(run: ProgramRun): void {
    const [action, version] = positional(run.arguments, PACKAGE_VALUE_OPTIONS);
    if (action === "version" && version !== undefined && !["--no-git-tag-version", "--git-tag-version=false"].some((option) => hasOption(run.arguments, option))) this.refuse(run, "history", "makes a commit and a tag");
  }

  private judgeGitHub(run: ProgramRun, depth: number): void {
    const words = run.arguments;
    const [group, action] = positional(words, GH_VALUE_OPTIONS);
    if (group === undefined || words[words.length - 1] === "--help") return;
    const has = (...options: string[]): boolean => options.some((option) => hasOption(words, option));
    switch (group) {
      case "pr":
        if (action === "merge") return this.refuse(run, "send", "merges a pull request");
        if (action === "close" && has("-d", "--delete-branch")) return this.refuse(run, "delete", "deletes a branch on GitHub");
        return;
      case "release":
        if (action === "create") return this.refuse(run, "send", "makes a release");
        if (action === "edit" || action === "upload") return this.refuse(run, "send", "changes a release");
        if (action === "delete" || action === "delete-asset") return this.refuse(run, "delete", "deletes a release or its files");
        return;
      case "repo":
        if (action === "delete") return this.refuse(run, "delete", "deletes a repository");
        if (action === "sync") return this.refuse(run, "send", "writes a branch on GitHub");
        if (action === "create" && has("--push")) return this.refuse(run, "send", "sends to a remote");
        return;
      case "api":
        return this.judgeGitHubApi(run, words.slice(words.indexOf("api") + 1));
      case "alias":
        if (action === "set") {
          const [, , , expansion] = words.filter((word) => !word.startsWith("-"));
          if (expansion === undefined) return;
          const before = this.judged.refusals.length;
          this.readAgain(has("-s", "--shell") || expansion.startsWith("!") ? expansion.replace(/^!/, "") : `gh ${expansion}`, run.folder, depth);
          const inner = this.judged.refusals.splice(before);
          if (inner.length > 0) this.refuse(run, inner[0].kind, `sets an alias that ${inner[0].what}`);
        }
        return;
      default:
        return;
    }
  }

  private judgeGitHubApi(run: ProgramRun, words: string[]): void {
    let method: string | undefined;
    let fields = false;
    const queries: string[] = [];
    for (let index = 0; index < words.length; index++) {
      const word = words[index];
      const [flag, inline] = word.startsWith("--") && word.includes("=") ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : /^-[XfF]./.test(word) ? [word.slice(0, 2), word.slice(2)] : [word, undefined];
      if (!GH_API_VALUE_OPTIONS.has(flag)) continue;
      const value = inline ?? words[index + 1] ?? "";
      if (inline === undefined) index++;
      if (flag === "-X" || flag === "--method") method = value.toUpperCase();
      if (["-f", "--raw-field", "-F", "--field", "--input"].includes(flag)) fields = true;
      if (["-f", "--raw-field", "-F", "--field"].includes(flag) && value.startsWith("query=")) queries.push(value.slice("query=".length));
    }
    const endpoint = positional(words, GH_API_VALUE_OPTIONS)[0] ?? "";
    if (endpoint === "graphql") {
      if (queries.some((query) => /\bmutation\b/.test(query))) return this.refuse(run, "send", "writes through a raw request");
      if (queries.some((query) => query.startsWith("@") || madeAtRunTime(query)) || words.includes("--input")) this.judged.unsure.push(`${shown(run)} (the query is not on the line)`);
      return;
    }
    const effective = method ?? (fields ? "POST" : "GET");
    if (effective !== "GET" && effective !== "HEAD") this.refuse(run, effective === "DELETE" ? "delete" : "send", `writes through a raw request (${effective})`);
  }

  /** heavy-run runs the command its input names, so that command is judged as if typed. */
  private judgeHeavyRun(run: ProgramRun, reading: CommandReading, depth: number): void {
    const wrapped = heavyRunLine(duncanRunOf(run, reading), this.platform);
    if (wrapped !== undefined) this.readAgain(wrapped.line, wrapped.folder, depth);
  }
}

function shown(run: ProgramRun): string {
  const text = [run.path, ...run.arguments].join(" ");
  return text.length > SHOWN_LENGTH ? `${text.slice(0, SHOWN_LENGTH)}...` : text;
}

/** The refused acts of a command line, and the parts that could not be judged. */
export function gitActsOf(command: string, cwd: string, home: string = homedir(), platform?: NodeJS.Platform): Judged & { reading: CommandReading } {
  const reading = readCommand(command, cwd, home, platform);
  return { ...new GitJudge(home, platform).judge(reading, 0), reading };
}

function refusalOf(rule: LoadedRule, refusals: GitRefusal[]): RuleFinding {
  const on = refusals.map((refusal) => `${shown(refusal.run)}: ${refusal.what}${refusal.run.git?.alias === undefined ? "" : ` (the alias ${refusal.run.git.alias})`}`).join("; ");
  const instead = [...new Set(refusals.map((refusal) => INSTEAD[refusal.kind]))].join(" ");
  return { rule, acts: "refuse", on, instead };
}

export function gitGuard(rule: LoadedRule, act: Act, context: DecideContext): RuleFinding | "clear" | { cannotJudge: string } {
  if (act.kind !== "command") return "clear";
  const home = context.home ?? homedir();
  const { refusals, unsure } = gitActsOf(act.command, act.cwd, home, context.platform);
  if (refusals.length > 0) return refusalOf(rule, refusals);
  return unsure.length === 0 ? "clear" : { cannotJudge: unsure.join("; ") };
}

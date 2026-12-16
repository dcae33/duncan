import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide } from "../rules/decide";
import { readEvents } from "../rules/events";
import { loadRules } from "../rules/load";
import { contentOf, saveProposal } from "../rules/proposals";
import { changeRepositoryHook, repositoriesWithHook, repositoryHookText, type RepositoryHookInput } from "../rules/repository";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

/** A commit's message held by git itself, in repositories the test makes, with git and the hook as a person has them. */

let base: string;
let root: string;
let repository: string;

/** No setting of the machine's own git reaches the test. */
const environment = (more: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return { ...own, HOME: base, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com", ...more };
};
const git = (folder: string, ...words: string[]): SpawnSyncReturns<string> => spawnSync("git", words, { cwd: folder, encoding: "utf-8", env: environment() });

function makeRepository(name: string): string {
  const folder = join(base, name);
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "--initial-branch=trunk");
  return folder;
}

function putRule(name: string, check: string, acts = "refuse"): void {
  const folder = join(root, "workspaces", "home", "memory", "rules");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${name}.md`), `---\nname: ${name}\nrule: The line of ${name}.\nlevel: checked\ncheck: ${check}\nacts: ${acts}\ninstead: Do what ${name} says.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);
}

const engine = (): string => join(root, "engine", "1.0.0");
const events = (): string[] => readEvents(root).events.map(({ kind, rule, step }) => `${kind} ${rule} ${step}`);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "rules-repo-hook-"));
  root = join(base, "install");
  mkdirSync(root);
  installEngineFolder(root);
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\nengine:\n  version: 1.0.0\n");
  repository = makeRepository("orders");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

(hasBuild ? describe : describe.skip)("the entry git's hook starts with the message", () => {
  /** An editor that does nothing is how git says that none was opened. */
  function check(message: string, more: NodeJS.ProcessEnv = { GIT_EDITOR: ":" }) {
    const file = join(repository, ".git", "COMMIT_EDITMSG");
    writeFileSync(file, message);
    return spawnSync("node", [join(engine(), "mcp-server", "dist-hooks", "commit-message.mjs"), root, ".git/COMMIT_EDITMSG"], { cwd: repository, encoding: "utf-8", env: environment(more) });
  }

  it.each([
    ["too many lines", "{ kind: message, max-lines: 1 }", "Add the orders\n\nWith tests.\n", "the message has 3 lines, more than 1"],
    ["a line too long", "{ kind: message, max-length: 10 }", "Add the orders view\n", "a line of the message has 19 characters, more than 10"],
    ["a trailer", "{ kind: message, no-trailer: true }", "Add the orders\n\nSigned-off-by: A <a@example.com>\n", "the message ends with a trailer"],
    ["a word", "{ kind: message, words: [WIP] }", "wip orders\n", 'the message holds "WIP"'],
  ])("refuses %s with the rule, why and what to do instead, and records it", (_name, values, message, on) => {
    putRule("short-messages", values);
    const ran = check(message);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toBe(`Refused by the rule "short-messages": The line of short-messages. (${on}). Instead: Do what short-messages says.\nNo commit was made.\n`);
    expect(events()).toEqual(["refused short-messages commit"]);
  });

  it("names every rule broken, one that asks among them, since git has nobody to ask", () => {
    putRule("no-wip", "{ kind: message, words: [WIP] }", "ask");
    putRule("one-line", "{ kind: message, max-lines: 1 }");
    const ran = check("WIP orders\n\nMore.\n");
    expect(ran.status).toBe(1);
    expect(ran.stderr).toMatch(/Refused by the rule "no-wip".*\nRefused by the rule "one-line".*\nNo commit was made/);
  });

  it("is silent on a clean message, and for a rule that is off", () => {
    putRule("no-wip", "{ kind: message, words: [WIP] }");
    expect(check("Add the orders\n")).toMatchObject({ status: 0, stdout: "", stderr: "" });
    writeFileSync(join(root, "rules-settings.yaml"), "off: [no-wip]\n");
    expect(check("WIP\n")).toMatchObject({ status: 0, stdout: "", stderr: "" });
    expect(events()).toEqual([]);
  });

  it("reads the message as git will keep it: what an editor showed as a comment is no part of it, a line of the person's own is", () => {
    putRule("one-line", "{ kind: message, max-lines: 1 }");
    const edited = `Add the orders\n# Please enter the commit message.\n# ------------------------ >8 ------------------------\ndiff --git a/a b/a\n`;
    expect(check(edited, { GIT_EDITOR: "vi" }).status).toBe(0);
    expect(check("Add the orders\n# 12 of them\n").status).toBe(1);
    git(repository, "config", "core.commentChar", ";");
    expect(check("Add the orders\n; a comment\n", { GIT_EDITOR: "vi" }).status).toBe(0);
    git(repository, "config", "commit.cleanup", "whitespace");
    expect(check("Add the orders\n; kept\n", { GIT_EDITOR: "vi" }).status).toBe(1);
  });

  it("lets the commit through with one line when it cannot check", () => {
    putRule("no-wip", "{ kind: message, words: [WIP] }");
    renameSync(join(engine(), "mcp-server"), join(engine(), "linked"));
    const entries = join(engine(), "mcp-server", "dist-hooks");
    mkdirSync(entries, { recursive: true });
    writeFileSync(join(entries, "commit-message.mjs"), spawnSync("cat", [join(engine(), "linked", "dist-hooks", "commit-message.mjs")], { encoding: "utf-8" }).stdout);
    const ran = check("WIP\n");
    expect(ran.status).toBe(0);
    expect(ran.stderr).toBe("Duncan: nothing checked this commit message (ERR_MODULE_NOT_FOUND).\n");
  });
});

(hasBuild ? describe : describe.skip)("the hook in a repository", () => {
  const PUT = (folder = repository): RepositoryHookInput => ({ repository: folder, action: "put" });
  const OUT = (folder = repository): RepositoryHookInput => ({ repository: folder, action: "take-out" });
  const hooks = (folder = repository): string => join(folder, ".git", "hooks");
  const hookOf = (folder = repository): string => join(hooks(folder), "commit-msg");
  const commit = (message: string, folder = repository) => git(folder, "commit", "--allow-empty", "-m", message);
  const commits = (folder = repository): string => git(folder, "log", "--format=%s").stdout.trim();

  function putHook(text: string, file = hookOf()): void {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, 0o755);
  }

  beforeEach(() => putRule("no-wip", "{ kind: message, words: [WIP] }"));

  it("refuses a plain commit with a message a rule forbids, and lets another through", () => {
    expect(changeRepositoryHook(PUT(), root)).toEqual({ repository: realpathSync(repository), file: realpathSync(hookOf()), changed: true });
    const refused = commit("WIP orders");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('Refused by the rule "no-wip": The line of no-wip. (the message holds "WIP"). Instead: Do what no-wip says.');
    expect(commit("Add the orders").status).toBe(0);
    expect(commits()).toBe("Add the orders");
    expect(events()).toEqual(["refused no-wip commit"]);
    expect(readFileSync(hookOf(), "utf-8")).not.toMatch(/no-wip|WIP/);
  });

  it("runs the hook that was there first, whose refusal stands, and gives it back to the byte", () => {
    const own = '#!/bin/sh\n# mine\necho "ran $(basename "$1")" >> seen.txt\ngrep -q "#[0-9]" "$1" || { echo "name the ticket" >&2; exit 4; }\n';
    putHook(own);
    const mode = statSync(hookOf()).mode;
    expect(repositoryHookText(PUT(), root)).toContain("That one is kept beside it as commit-msg.before-duncan, still runs first, and its refusal stands.");
    changeRepositoryHook(PUT(), root);
    expect(commit("Add the orders")).toMatchObject({ status: 1, stderr: expect.stringContaining("name the ticket") });
    expect(commit("WIP #12")).toMatchObject({ status: 1, stderr: expect.stringContaining("no-wip") });
    expect(commit("Add the orders #12").status).toBe(0);
    expect(readFileSync(join(repository, "seen.txt"), "utf-8")).toBe("ran COMMIT_EDITMSG\n".repeat(3));
    expect(repositoryHookText(OUT(), root)).toContain("is put back exactly as it was");
    changeRepositoryHook(OUT(), root);
    expect(readFileSync(hookOf(), "utf-8")).toBe(own);
    expect(statSync(hookOf()).mode).toBe(mode);
    expect(readdirSync(hooks()).filter((name) => name.includes("duncan"))).toEqual([]);
    expect(repositoriesWithHook(root)).toEqual([]);
  });

  it("keeps a hook that is a link leading nowhere, writes nothing where it leads, and gives it back", () => {
    const missing = join(base, "a-tool-not-installed");
    symlinkSync(missing, hookOf());
    changeRepositoryHook(PUT(), root);
    expect(commit("WIP orders").status).toBe(1);
    expect(existsSync(missing)).toBe(false);
    changeRepositoryHook(OUT(), root);
    expect(readlinkSync(hookOf())).toBe(missing);
  });

  it("changes nothing when it is put twice, and is made again for an install that moved", () => {
    changeRepositoryHook(PUT(), root);
    const text = readFileSync(hookOf(), "utf-8");
    expect(repositoryHookText(PUT(), root)).toContain("(It would change nothing.)");
    expect(changeRepositoryHook(PUT(), root)).toMatchObject({ changed: false });
    expect(readFileSync(hookOf(), "utf-8")).toBe(text);
    expect(readdirSync(hooks()).filter((name) => name.includes("before"))).toEqual([]);

    const moved = join(base, "the install's new place");
    renameSync(root, moved);
    const unchecked = commit("WIP one");
    expect(unchecked).toMatchObject({ status: 0, stderr: expect.stringContaining("Duncan: nothing checked this commit message (no install at ") });
    expect(changeRepositoryHook(PUT(), moved)).toMatchObject({ changed: true });
    expect(commit("WIP two")).toMatchObject({ status: 1, stderr: expect.stringContaining("no-wip") });
  });

  it("names the repository, its remotes without a secret in them, and that git never sends the file", () => {
    git(repository, "remote", "add", "origin", "https://someone:token@example.com/acme/orders.git");
    const text = repositoryHookText(PUT(), root);
    expect(text).toContain(`the repository ${realpathSync(repository)} by the rules of this install, your own commits among them`);
    expect(text).toContain("Its remotes, so others may share it: origin https://example.com/acme/orders.git.");
    expect(text).toContain("It has no hook for commit messages now.");
    expect(text).toContain("git never sends and no clone gets");
    expect(text).not.toContain("token");
  });

  it("holds in a worktree by the hook of its repository", () => {
    commit("Start");
    const worktree = join(base, "orders-next");
    git(repository, "worktree", "add", worktree);
    expect(changeRepositoryHook(PUT(worktree), root)).toMatchObject({ file: realpathSync(hookOf()) });
    expect(commit("WIP", worktree).status).toBe(1);
    expect(commit("WIP").status).toBe(1);
  });

  it.each<[string, () => string, string]>([
    ["a folder of hooks the repository tracks", () => (git(repository, "config", "core.hooksPath", ".githooks"), repository), "in its working folder"],
    ["a folder that several repositories use", () => (git(repository, "config", "core.hooksPath", join(base, "shared-hooks")), repository), "other repositories may use it too"],
    ["a folder that is no repository", () => (mkdirSync(join(base, "notes")), join(base, "notes")), "is no repository"],
    ["a folder that is not there", () => join(base, "nowhere"), "is no repository"],
    ["a folder inside a repository", () => (mkdirSync(join(repository, "src")), join(repository, "src")), "is a folder of the repository"],
  ])("is not written for %s, and the answer says why", (_name, make, why) => {
    const folder = make();
    expect(() => repositoryHookText(PUT(folder), root)).toThrow(why);
    expect(() => changeRepositoryHook(PUT(folder), root)).toThrow(why);
    expect(existsSync(hookOf())).toBe(false);
    for (const name of ["shared-hooks", "orders/.githooks"]) expect(existsSync(join(base, name))).toBe(false);
    expect(repositoriesWithHook(root)).toEqual([]);
  });

  it("is listed with whether it is still there, and what another hook put in its place is not touched", () => {
    putHook("#!/bin/sh\nexit 0\n");
    changeRepositoryHook(PUT(), root);
    expect(repositoriesWithHook(root)).toMatchObject([{ repository: realpathSync(repository), found: "current" }]);
    putHook("#!/bin/sh\n# another tool's\n");
    expect(repositoriesWithHook(root)).toMatchObject([{ found: "foreign" }]);
    expect(() => changeRepositoryHook(OUT(), root)).toThrow("has no hook of Duncan's");
    expect(() => changeRepositoryHook(PUT(), root)).toThrow("would lose one of them");
    expect(readFileSync(hookOf(), "utf-8")).toContain("another tool's");
    rmSync(repository, { recursive: true });
    expect(repositoriesWithHook(root)).toMatchObject([{ found: "none" }]);
  });

  it("is asked of the person with the whole text, also with every rule off, and refused where it cannot be", () => {
    writeFileSync(join(root, "rules-settings.yaml"), "off: [memory-needs-a-yes]\n");
    const keepLine = (): string => `./duncan keep '${JSON.stringify({ ...saveProposal(root, contentOf("repository-hook", PUT())), approved: true })}'`;
    const decided = () => decide({ tool: "Bash", input: { command: keepLine() }, cwd: root, session: "s" }, loadRules({ rootDir: root, engineDir: engine() }).rules, { rootDir: root, home: base }).decision;
    const text = repositoryHookText(PUT(), root);
    expect(decided()).toMatchObject({ decision: "ask", rules: ["repository-hook"], question: expect.stringContaining(text) });
    expect(existsSync(hookOf())).toBe(false);
    git(repository, "config", "core.hooksPath", ".githooks");
    expect(decided()).toMatchObject({ decision: "deny", reason: expect.stringContaining("in its working folder") });
  });
});

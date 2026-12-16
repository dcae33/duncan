import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ loadConfig: () => ({}) }));

import { layPointers, PointersRefusal, takePointersAway } from "../rules/reach";
import { SHEET_FILE, writeSheet } from "../rules/sheet";
import { generateHostSettings } from "../self-improving/host-settings";
import { treeRoot } from "./helpers/install-fixture";

/** The pointers of a folder below the root, on an install and repositories the test makes. */

let base: string;
let root: string;
let codebase: string;

const git = (folder: string, ...words: string[]): SpawnSyncReturns<string> => {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return spawnSync("git", ["-c", "user.name=A", "-c", "user.email=a@example.com", ...words], { cwd: folder, encoding: "utf-8", env: { ...own, HOME: base, GIT_CONFIG_NOSYSTEM: "1" } });
};
const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const at = (file: string, folder = codebase): string => readFileSync(join(folder, file), "utf-8");
const seenByGit = (folder = codebase): string => git(folder, "status", "--short", "--untracked-files=all").stdout;

function makeRepository(name: string, files: Record<string, string> = { "README.md": "Orders\n" }): string {
  const folder = join(root, "codebases", name);
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "--initial-branch=trunk");
  for (const [file, text] of Object.entries(files)) put(join(folder, file), text);
  git(folder, "add", "--all", "--force");
  git(folder, "commit", "--message", "Start");
  return folder;
}

const INSTRUCTIONS = "CLAUDE.local.md";
const SETTINGS = ".claude/settings.local.json";
const RULE_LINE = "Answers stay short.";
type Hooks = Record<string, { matcher?: string; hooks: { command: string; timeout?: number }[] }[]>;
const hooksIn = (path: string): Hooks => (JSON.parse(readFileSync(path, "utf-8")) as { hooks: Hooks }).hooks;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "rules-reach-"));
  root = join(base, "it's an install");
  put(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  put(join(root, "workspaces", "home", "memory", "rules", "short-answers.md"), `---\nname: short-answers\nrule: ${RULE_LINE}\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);
  writeSheet({ rootDir: root, engineDir: treeRoot });
  put(join(root, "engine", "1.0.0", "mcp-server", "templates", "product", "settings.json"), readFileSync(join(treeRoot, "mcp-server", "templates", "product", "settings.json"), "utf-8"));
  await generateHostSettings(root, join(root, "engine", "1.0.0"));
  codebase = makeRepository("orders");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("a codebase given its pointers", () => {
  it("runs every hook of the root's settings, in their groups, with the root told to each", () => {
    expect(layPointers(codebase, root)).toEqual({ folder: codebase, changed: [SETTINGS, INSTRUCTIONS] });
    const [there, here] = [hooksIn(join(root, ".claude", "settings.json")), hooksIn(join(codebase, SETTINGS))];
    expect(Object.keys(here)).toEqual(Object.keys(there));
    // The start's hook runs once more there, and first, for the word on the root and the sheet.
    const [below] = here.SessionStart.splice(0, 1);
    expect(below.hooks).toEqual([{ ...here.SessionStart[0].hooks[0], command: `${here.SessionStart[0].hooks[0].command} below` }]);
    for (const [event, groups] of Object.entries(there)) {
      expect(here[event].map((group) => ({ ...group, hooks: group.hooks.map(({ command, ...hook }) => ({ ...hook, command: command.replace(/^export CLAUDE_PROJECT_DIR=.*?; /, "") })) }))).toEqual(groups);
    }
    // As the host starts it: the shell finds the script at the root, whatever the host says of the folder.
    const command = here.PreToolUse.flatMap((group) => group.hooks).find((hook) => hook.command.includes("rules-guard.sh"))!.command;
    const ran = spawnSync("sh", ["-c", command.replace(" bash ", " echo ")], { cwd: codebase, encoding: "utf-8", env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: codebase } });
    expect(ran.stdout).toBe(`${root}/engine/1.0.0/.claude/hooks/rules-guard.sh\n`);
  });

  it("says where a session starts, and before any work, and names the two files to read and no import", () => {
    layPointers(codebase, root);
    const said = at(INSTRUCTIONS);
    expect(said).toContain(`The root is ${root}. A session that was started there passes over this file.`);
    expect(said).toContain("Before any work, tell the person so");
    expect(said).toContain(`- ${join(root, "AGENTS.md")}: how Duncan works`);
    expect(said).toContain(`- ${join(root, SHEET_FILE)}: the rules always present`);
    expect(said).not.toMatch(/^\s*@/m);
  });

  it("holds no rule's line, which stays in the sheet", () => {
    expect(readFileSync(join(root, SHEET_FILE), "utf-8")).toContain(RULE_LINE);
    layPointers(codebase, root);
    for (const file of [INSTRUCTIONS, SETTINGS]) expect(at(file)).not.toContain(RULE_LINE);
  });

  it("is the same when made twice, and says what it would change without writing", () => {
    expect(layPointers(codebase, root, { dryRun: true }).changed).toEqual([SETTINGS, INSTRUCTIONS]);
    expect(existsSync(join(codebase, INSTRUCTIONS))).toBe(false);
    layPointers(codebase, root);
    const first = [at(INSTRUCTIONS), at(SETTINGS), at(".git/info/exclude")];
    expect(layPointers(codebase, root).changed).toEqual([]);
    expect([at(INSTRUCTIONS), at(SETTINGS), at(".git/info/exclude")]).toEqual(first);
  });

  it("is seen by git as it was, with no tracked file changed", () => {
    layPointers(codebase, root);
    expect(seenByGit()).toBe("");
    expect(existsSync(join(codebase, ".gitignore"))).toBe(false);
    expect(at(".git/info/exclude")).toContain("\n/CLAUDE.local.md\n/.claude/settings.local.json\n");
  });

  it("is kept out again when the list lost its lines, and is not listed where the repository's own list names it", () => {
    const list = at(".git/info/exclude");
    layPointers(codebase, root);
    writeFileSync(join(codebase, ".git", "info", "exclude"), list);
    expect(layPointers(codebase, root).changed).toEqual([]);
    expect(seenByGit()).toBe("");
    const other = makeRepository("billing", { ".gitignore": "*.local.*\n" });
    const before = at(".git/info/exclude", other);
    layPointers(other, root);
    expect([seenByGit(other), at(".git/info/exclude", other)]).toEqual(["", before]);
  });

  it("works in a folder that is no repository", () => {
    const plain = join(root, "codebases", "plain");
    mkdirSync(plain);
    layPointers(plain, root);
    expect(existsSync(join(plain, INSTRUCTIONS))).toBe(true);
    expect(takePointersAway(plain, root).changed).toHaveLength(2);
    expect(existsSync(join(plain, ".claude"))).toBe(false);
  });
});

describe("what the person has in the files", () => {
  const OWN_SETTINGS = `${JSON.stringify({ permissions: { allow: ["Bash(make:*)"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }], Notification: [] }, model: "opus" }, null, 4)}\n`;
  const OWN_LINES = "\nRun the tests with make.\n\nNo trailing line end";

  it("stays, and Duncan's is replaced when it is made again for another version", async () => {
    put(join(codebase, SETTINGS), OWN_SETTINGS);
    put(join(codebase, INSTRUCTIONS), OWN_LINES);
    layPointers(codebase, root);
    writeFileSync(join(root, ".claude", "settings.json"), readFileSync(join(root, ".claude", "settings.json"), "utf-8").replaceAll("engine/1.0.0/", "engine/1.1.0/"));
    layPointers(codebase, root);
    const settings = JSON.parse(at(SETTINGS)) as { permissions: unknown; model: string; hooks: Hooks };
    expect([settings.permissions, settings.model]).toEqual([{ allow: ["Bash(make:*)"] }, "opus"]);
    expect(settings.hooks.Stop[0].hooks).toEqual([{ type: "command", command: "notify-send done" }]);
    expect(settings.hooks.Stop).toHaveLength(2);
    expect(at(SETTINGS)).not.toContain("1.0.0");
    expect(at(INSTRUCTIONS).endsWith(OWN_LINES)).toBe(true);
    expect(at(INSTRUCTIONS).match(/Duncan's pointer to its root/g)).toHaveLength(1);
  });

  it("is as it was when the pointers are taken away, and so is the list git is told", () => {
    put(join(codebase, SETTINGS), OWN_SETTINGS);
    put(join(codebase, INSTRUCTIONS), OWN_LINES);
    const list = at(".git/info/exclude");
    layPointers(codebase, root);
    expect(takePointersAway(codebase, root)).toEqual({ folder: codebase, changed: [SETTINGS, INSTRUCTIONS] });
    expect([at(SETTINGS), at(INSTRUCTIONS), at(".git/info/exclude")]).toEqual([OWN_SETTINGS, OWN_LINES, list]);
    expect(takePointersAway(codebase, root).changed).toEqual([]);
  });

  it("is not there when there was nothing, and neither are the files", () => {
    layPointers(codebase, root);
    takePointersAway(codebase, root);
    expect([existsSync(join(codebase, INSTRUCTIONS)), existsSync(join(codebase, ".claude"))]).toEqual([false, false]);
  });

  it("is left alone with the reason when the settings cannot be read", () => {
    put(join(codebase, SETTINGS), "{ not json");
    expect(() => layPointers(codebase, root)).toThrow("is not valid JSON, so nothing is written there");
    writeFileSync(join(codebase, SETTINGS), JSON.stringify({ hooks: { Stop: "none" } }));
    expect(() => layPointers(codebase, root)).toThrow("holds hooks in a form that is not the host's");
    expect(existsSync(join(codebase, INSTRUCTIONS))).toBe(false);
  });
});

describe("a folder that is given none, or only one", () => {
  it.each([[INSTRUCTIONS, "Ours\n"], [SETTINGS, "{}\n"]])("a repository that tracks %s: nothing written, and the reason", (file, text) => {
    const other = makeRepository("shared", { [file]: text });
    expect(() => layPointers(other, root)).toThrow(`${file} tracked by its repository, so others would get what is written there`);
    expect([seenByGit(other), at(file, other)]).toEqual(["", text]);
  });

  it("a file that is a link, or lies behind one, also one that leads nowhere", () => {
    symlinkSync(join(base, "elsewhere.md"), join(codebase, INSTRUCTIONS));
    expect(() => layPointers(codebase, root)).toThrow(`${join(codebase, INSTRUCTIONS)} is a link`);
    const other = makeRepository("billing");
    mkdirSync(join(base, "shared"));
    symlinkSync(join(base, "shared"), join(other, ".claude"));
    expect(() => layPointers(other, root)).toThrow(`${join(other, ".claude")} is a link`);
    expect([existsSync(join(base, "elsewhere.md")), existsSync(join(base, "shared", "settings.local.json"))]).toEqual([false, false]);
  });

  it("the root itself, a folder outside it, one reached by a link, and one that is not there", () => {
    const outside = join(base, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(root, "codebases", "linked"));
    for (const folder of [root, outside, join(root, "codebases", "linked"), join(root, "codebases", "gone")]) expect(() => layPointers(folder, root)).toThrow(PointersRefusal);
    expect(existsSync(join(outside, INSTRUCTIONS))).toBe(false);
  });

  it("a root of Duncan's own: the words and not the hooks, and those it had go", () => {
    layPointers(codebase, root);
    put(join(codebase, ".claude", "settings.json"), readFileSync(join(treeRoot, ".claude", "settings.json"), "utf-8"));
    expect(layPointers(codebase, root).changed).toEqual([SETTINGS]);
    expect(existsSync(join(codebase, SETTINGS))).toBe(false);
    expect(at(INSTRUCTIONS)).toContain(`The root is ${root}.`);
    put(join(codebase, SETTINGS), '{"permissions":{}}');
    expect(layPointers(codebase, root).changed).toEqual([]);
    expect(at(SETTINGS)).toBe('{"permissions":{}}');
  });
});

describe("a worktree", () => {
  it("has pointers of its own, and git's list holds as long as one of them has", () => {
    const worktree = join(root, "codebases", ".worktrees", "orders");
    git(codebase, "worktree", "add", worktree);
    layPointers(codebase, root);
    layPointers(worktree, root);
    expect([seenByGit(), seenByGit(worktree)]).toEqual(["", ""]);
    takePointersAway(codebase, root);
    expect(seenByGit(worktree)).toBe("");
    takePointersAway(worktree, root);
    expect(at(".git/info/exclude")).not.toContain("CLAUDE.local.md");
  });
});

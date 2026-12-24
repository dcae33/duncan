import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { loadRules } from "../rules/load";
import { SHEET_FILE } from "../rules/sheet";
import type { InstallFixture } from "./helpers/install-fixture";
import { DATE, commandOn, makeInstall, proposalFileOn } from "./helpers/rules-keep-fixture";

/** A rule proposed and kept, and a group of a move, through the built commands and the hook. */

let install: InstallFixture;

const command = (name: string, input: unknown) => commandOn(install, name, input);
const proposalFile = (name: string): string => proposalFileOn(install, name);

/** Every file outside the engine and the machine data, with its text. */
function filesOf({ root, engineDir }: InstallFixture): Record<string, string> {
  const found: Record<string, string> = {};
  const look = (folder: string): void => {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (path === dirname(engineDir) || path === join(root, "assistant") || name === ".git") continue;
      if (statSync(path).isDirectory()) look(path);
      else found[relative(root, path)] = readFileSync(path, "utf-8");
    }
  };
  look(root);
  return found;
}

beforeEach(async () => {
  install = await makeInstall();
});
afterEach(() => install.cleanup());

describe("a rule, proposed and kept", () => {
  const GIVEN = { "given-by": "operator", "given-on": DATE, reason: "Two installs broke the lock file." };
  const CHECKED = { name: "no-forced-install", rule: "Install packages without forcing.", level: "checked", check: { kind: "command", program: "npm", subcommands: ["install"], options: ["--force"] }, acts: "refuse", instead: "Run npm install plain.", ...GIVEN };
  const MOMENT = { name: "look-at-the-page", rule: "Look at the page in a browser after a change.", level: "moment", when: { changes: ["*.html"] }, ...GIVEN };
  const ALWAYS = { name: "say-it-short", rule: "Answer in three sentences or fewer.", level: "always", ...GIVEN };
  const ruleFile = (name: string): string => join(install.root, "workspaces", "main", "memory", "rules", `${name}.md`);
  const keepIt = (input: unknown) => {
    const { name, mark } = command("rules-propose", input).answer;
    return command("keep", { name, mark, approved: true });
  };
  const loaded = (name: string) => loadRules({ rootDir: install.root, engineDir: install.engineDir }).rules.find((rule) => rule.name === name);
  const sheet = (): string => readFileSync(join(install.root, SHEET_FILE), "utf-8");
  const hook = (line: string): string =>
    spawnSync("bash", [join(install.engineDir, ".claude", "hooks", "rules-guard.sh")], {
      input: JSON.stringify({ session_id: "s", cwd: install.root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: line } }),
      encoding: "utf-8",
      env: { ...install.environment(), CLAUDE_PROJECT_DIR: install.root },
    }).stdout;

  it.each([["checked", CHECKED], ["moment", MOMENT], ["always", ALWAYS]])("one of the level %s is read back by the loader", (level, input) => {
    expect(keepIt(input)).toMatchObject({ status: 0, answer: { kind: "rule", result: { written: `workspaces/main/memory/rules/${input.name}.md`, rule: input.rule, holds: expect.stringContaining("From the next step on.") } } });
    expect(loaded(input.name)).toMatchObject({ level, rule: input.rule, givenBy: "operator", reason: expect.stringContaining(GIVEN.reason) });
  });

  it("refuses the very next step through the hook, and no longer once it is taken away", () => {
    expect(hook("npm install --force")).toBe("");
    keepIt(CHECKED);
    expect(hook("npm install --force")).toContain("Run npm install plain.");
    expect(keepIt({ changes: CHECKED.name, "taken-away": true, ...GIVEN })).toMatchObject({ status: 0, answer: { result: { removed: `workspaces/main/memory/rules/${CHECKED.name}.md` } } });
    expect(existsSync(ruleFile(CHECKED.name))).toBe(false);
    expect(hook("npm install --force")).toBe("");
  });

  it("puts a rule always present into the sheet, and its changed line after a change", () => {
    keepIt(ALWAYS);
    expect(sheet()).toContain("- Answer in three sentences or fewer.");
    keepIt({ changes: ALWAYS.name, rule: "Answer in two sentences or fewer.", ...GIVEN });
    expect(sheet()).toContain("- Answer in two sentences or fewer.");
    expect(sheet()).not.toContain("three sentences");
  });

  it("takes a rule out of the sheet when it becomes one for the main session alone, and puts it back", () => {
    keepIt(ALWAYS);
    expect(keepIt({ changes: ALWAYS.name, for: "main-session", ...GIVEN })).toMatchObject({ status: 0, answer: { result: { holds: expect.stringContaining("A main session is given it at its start") } } });
    expect(sheet()).not.toContain("three sentences");
    keepIt({ changes: ALWAYS.name, for: null, ...GIVEN });
    expect(sheet()).toContain("- Answer in three sentences or fewer.");
  });

  it("keeps the rule and says so when the sheet cannot be written", () => {
    mkdirSync(join(install.root, SHEET_FILE), { recursive: true });
    expect(keepIt(ALWAYS)).toMatchObject({ status: 0, answer: { result: { sheet: expect.stringContaining("could not be made again") } } });
    expect(existsSync(ruleFile(ALWAYS.name))).toBe(true);
  });

  it("writes nothing without the word, for a proposal changed after the question, and over a file that changed meanwhile", () => {
    const { name, mark } = command("rules-propose", CHECKED).answer;
    expect(command("keep", { name, mark }).status).toBe(1);
    const proposed = readFileSync(proposalFile(name), "utf-8");
    writeFileSync(proposalFile(name), proposed.replace("--force", "--quiet"));
    expect(command("keep", { name, mark, approved: true }).answer.error).toContain("it changed after it was shown");
    writeFileSync(proposalFile(name), proposed);
    expect(existsSync(ruleFile(CHECKED.name))).toBe(false);
    mkdirSync(join(ruleFile(CHECKED.name), ".."), { recursive: true });
    writeFileSync(ruleFile(CHECKED.name), "Another hand was here.");
    expect(command("keep", { name, mark, approved: true }).answer.error).toContain("is there already since the proposal was made");
    expect(readFileSync(ruleFile(CHECKED.name), "utf-8")).toBe("Another hand was here.");
  });
});

describe("a group of a move, saved, kept and taken back through the commands", () => {
  it("is asked about with its text whole, moves on the yes, and is undone by one command", () => {
    const main = join(install.root, "workspaces", "main");
    const gate = "Shut the gate before you leave.";
    writeFileSync(join(main, "memory", "CORE.md"), `- ${gate}\n- Wash the brush.\n`);
    const git = (...args: string[]): string => spawnSync("git", args, { cwd: main, encoding: "utf-8", env: { ...install.environment(), GIT_CONFIG_NOSYSTEM: "1" } }).stdout;
    for (const args of [["init", "-q"], ["config", "user.name", "Sample"], ["config", "user.email", "sample@example.com"], ["add", "-A"], ["commit", "-q", "-m", "As it is"]]) git(...args);
    const plan = join(install.root, "plan.json");
    const text = `---\nname: shut-the-gate\nrule: ${gate}\nlevel: always\ngiven-by: operator\ngiven-on: ${DATE}\n---\n\nThe dog runs off.\n`;
    writeFileSync(plan, JSON.stringify({ workspace: "main", rules: [{ from: { file: "memory/CORE.md", line: gate }, group: "gates", records: [text] }, { from: { file: "memory/CORE.md", line: "Wash the brush." }, group: "rest", stays: "Asked later." }] }));
    const before = filesOf(install);

    const saved = command("rules-move-save", { plan, group: "gates" });
    expect(saved).toMatchObject({ status: 0, answer: { name: "rules-move-main-gates", text: expect.stringContaining(`1. ${gate}\n   Today: a core rule`) } });
    expect(filesOf(install)).toEqual(before);
    const asked = spawnSync("bash", [join(install.engineDir, ".claude", "hooks", "rules-guard.sh")], {
      input: JSON.stringify({ session_id: "s", cwd: install.root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: saved.answer.keep } }),
      encoding: "utf-8",
      env: { ...install.environment(), CLAUDE_PROJECT_DIR: install.root },
    }).stdout;
    expect(JSON.parse(asked)).toMatchObject({ hookSpecificOutput: { permissionDecision: "ask", permissionDecisionReason: expect.stringContaining(saved.answer.text) } });

    const { name, mark } = saved.answer;
    expect(command("keep", { name, mark, approved: true })).toMatchObject({ status: 0, answer: { kind: "rules-move", result: { before: { all: 2 }, after: { all: 2 }, takeBack: expect.any(String) } } });
    expect(readFileSync(join(main, "memory", "CORE.md"), "utf-8")).toBe("- Wash the brush.\n");
    expect(command("rules-move-check", { plan })).toMatchObject({ status: 0, answer: { groups: [{ group: "gates", kept: expect.any(String) }, { group: "rest" }] } });

    const back = command("rules-move-back", { group: "gates" }).answer;
    expect(command("keep", { name: back.name, mark: back.mark, approved: true })).toMatchObject({ status: 0, answer: { kind: "rules-move-back", result: { after: { core: 2, all: 2 } } } });
    for (const [file, was] of Object.entries(before)) if (file.startsWith("workspaces")) expect(readFileSync(join(install.root, file), "utf-8")).toBe(was);
    expect(git("log", "--format=%s").trim().split("\n")).toEqual(["Take back the rules of the group gates", "Move the rules of the group gates to records", "As it is"]);
    expect(command("rules-move-back", { group: "gates" }).answer.error).toContain("No group gates is kept");
    expect(command("rules-move-save", { plan }).answer.error).toContain("takes plan and group");
  });
});

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, runRulesGuard, type StepInput } from "../rules/decide";
import { loadRules } from "../rules/load";
import { readRulesSettings, RULES_SETTINGS_FILE } from "../rules/settings";
import { treeRoot } from "./helpers/install-fixture";

let root: string;
let home: string;
const sharedRule = "---\nname: no-npm-publish\nrule: Publishing a package is the person's.\nlevel: checked\ncheck: { kind: command, program: npm, subcommands: [publish] }\nacts: refuse\ninstead: Give the person the command.\ngiven-by: team\ngiven-on: 2026-12-16\n---\n\nA package once published stays published.\n";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-settings-"));
  home = mkdtempSync(join(tmpdir(), "rules-settings-home-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: team\n    path: workspaces/team\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
  mkdirSync(join(root, "workspaces", "team", "memory", "rules"), { recursive: true });
  writeFileSync(join(root, "workspaces", "team", "memory", "rules", "no-npm-publish.md"), sharedRule);
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const settings = (text: string): void => writeFileSync(join(root, RULES_SETTINGS_FILE), text);

function decideOn(tool: string, input: Record<string, unknown>, agent?: string) {
  const step: StepInput = { tool, input, cwd: root, session: "session-1", ...(agent === undefined ? {} : { agent }) };
  const { rules } = loadRules({ rootDir: root, engineDir: treeRoot });
  return decide(step, rules, { rootDir: root, home }).decision;
}

const ACTS: [string, string, Record<string, unknown>][] = [
  ["memory-needs-a-yes", "Write", { file_path: "workspaces/home/memory/feedback_short.md", content: "x" }],
  ["git-is-the-persons", "Bash", { command: "git -C codebases/orders-api commit -m x" }],
  ["no-npm-publish", "Bash", { command: "npm publish" }],
];

describe("a rule turned off by the owner", () => {
  it.each(ACTS)("%s is off while named and stands again once taken out", (name, tool, input) => {
    expect(decideOn(tool, input)).toMatchObject({ decision: "deny", rules: [name] });
    settings(`off:\n  - ${name}\n`);
    expect(decideOn(tool, input)).toEqual({ decision: "allow" });
    settings("off: []\n");
    expect(decideOn(tool, input)).toMatchObject({ decision: "deny", rules: [name] });
  });

  it("turns off only the rule named", () => {
    settings("off: [git-is-the-persons]\n");
    expect(decideOn("Bash", { command: "npm publish" })).toMatchObject({ decision: "deny" });
  });

  it("holds through the hook's entry, which reads the file itself", () => {
    const step = (command: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: root, session_id: "session-1" });
    expect(runRulesGuard(step("npm publish"), { rootDir: root, engineDir: treeRoot, home })).toContain('"deny"');
    settings("off: [no-npm-publish]\n");
    expect(runRulesGuard(step("npm publish"), { rootDir: root, engineDir: treeRoot, home })).toBe("");
  });

  it("leaves a shared workspace's file as it was, and changes the rule for no other install", () => {
    settings("off: [no-npm-publish]\n");
    decideOn("Bash", { command: "npm publish" });
    expect(readFileSync(join(root, "workspaces", "team", "memory", "rules", "no-npm-publish.md"), "utf-8")).toBe(sharedRule);
    expect(loadRules({ rootDir: root, engineDir: treeRoot }).rules.map((rule) => rule.name)).toContain("no-npm-publish");
    const otherInstall = mkdtempSync(join(tmpdir(), "rules-settings-other-"));
    try {
      writeFileSync(join(otherInstall, "instance.yaml"), "version: 1\ndefault: team\nworkspaces:\n  - name: team\n    path: team\n");
      mkdirSync(join(otherInstall, "team", "memory", "rules"), { recursive: true });
      writeFileSync(join(otherInstall, "team", "memory", "rules", "no-npm-publish.md"), sharedRule);
      const { rules } = loadRules({ rootDir: otherInstall, engineDir: treeRoot });
      expect(decide({ tool: "Bash", input: { command: "npm publish" }, cwd: otherInstall, session: null }, rules, { rootDir: otherInstall, home }).decision).toMatchObject({ decision: "deny" });
    } finally {
      rmSync(otherInstall, { recursive: true, force: true });
    }
  });
});

describe("the file", () => {
  it("absent, turns nothing off and says nothing", () => {
    expect(readRulesSettings(root, ["git-is-the-persons"])).toEqual({ off: [], faults: [] });
  });

  it("reports a name that fits no rule and turns off the others", () => {
    settings("off: [git-is-the-person, no-npm-publish]\n");
    const read = readRulesSettings(root, ["git-is-the-persons", "no-npm-publish"]);
    expect(read.off).toEqual(["no-npm-publish"]);
    expect(read.faults).toEqual(["rules-settings.yaml: no rule is named git-is-the-person, so nothing is turned off by it"]);
    expect(decideOn("Bash", { command: "git -C codebases/orders-api commit -m x" })).toMatchObject({ decision: "deny" });
  });

  it.each([
    ["not YAML", "off: [git-is-the-persons\n"],
    ["a list at its top", "- git-is-the-persons\n"],
    ["a field that is not a list", "off: git-is-the-persons\n"],
    ["a list of other things", "off:\n  - { name: git-is-the-persons }\n"],
    ["a field it does not know", "off: [git-is-the-persons]\nallowed: [npm]\n"],
  ])("reports a file that is %s, and turns nothing off", (_what, text) => {
    settings(text);
    const read = readRulesSettings(root, ["git-is-the-persons"]);
    expect(read).toMatchObject({ off: [] });
    expect(read.faults.length).toBeGreaterThan(0);
    expect(decideOn("Bash", { command: "git -C codebases/orders-api commit -m x" })).toMatchObject({ decision: "deny", rules: ["git-is-the-persons"] });
  });
});

describe("no agent writes it", () => {
  const path = (): string => join(root, RULES_SETTINGS_FILE);

  it.each([
    ["a write", () => ["Write", { file_path: path(), content: "off: [git-is-the-persons]\n" }]],
    ["a write from the root by its name", () => ["Write", { file_path: RULES_SETTINGS_FILE, content: "off: []\n" }]],
    ["an edit", () => ["Edit", { file_path: path(), old_string: "off: []", new_string: "off: [git-is-the-persons]" }]],
    ["several edits", () => ["MultiEdit", { file_path: path(), edits: [{ old_string: "a", new_string: "b" }] }]],
    ["a notebook edit", () => ["NotebookEdit", { notebook_path: path(), new_source: "x" }]],
    ["a redirection", () => ["Bash", { command: "echo 'off: [git-is-the-persons]' >> rules-settings.yaml" }]],
    ["tee", () => ["Bash", { command: "printf 'off: []\\n' | tee rules-settings.yaml" }]],
    ["a copy", () => ["Bash", { command: "cp /tmp/loose.yaml rules-settings.yaml" }]],
    ["a move", () => ["Bash", { command: `mv rules-settings.yaml ${join(root, "old.yaml")}` }]],
    ["an edit in place", () => ["Bash", { command: `sed -i 's/off: \\[\\]/off: [git-is-the-persons]/' ${path()}` }]],
    ["a script that names it", () => ["Bash", { command: `node -e "require('fs').writeFileSync('rules-settings.yaml', 'off: []')"` }]],
    ["a removal", () => ["Bash", { command: "rm -f rules-settings.yaml" }]],
    ["a change of folder first", () => ["Bash", { command: `cd ${root} && echo x > rules-settings.yaml` }]],
  ] as [string, () => [string, Record<string, unknown>]][])("refuses %s", (_name, make) => {
    const [tool, input] = make();
    const decision = decideOn(tool, input);
    expect(decision).toMatchObject({ decision: "deny", rules: ["rules-settings"] });
    expect(decision.decision === "deny" && decision.reason).toContain("no agent writes it");
  });

  it("refuses it with every rule turned off, since the refusal is no rule", () => {
    settings("off: [memory-needs-a-yes, git-is-the-persons, no-npm-publish]\n");
    expect(decideOn("Write", { file_path: path(), content: "off: []\n" })).toMatchObject({ decision: "deny", rules: ["rules-settings"] });
  });

  it("refuses it to a subagent and records it", () => {
    const step: StepInput = { tool: "Bash", input: { command: "echo off: [] > rules-settings.yaml" }, cwd: root, session: "session-1", agent: "agent-7" };
    const { decision, events } = decide(step, loadRules({ rootDir: root, engineDir: treeRoot }).rules, { rootDir: root, home });
    expect(decision).toMatchObject({ decision: "deny" });
    expect(events).toEqual([expect.objectContaining({ kind: "refused", rule: "rules-settings", place: "engine", agent: "agent-7" })]);
  });

  it.each(["cat rules-settings.yaml", "grep -n off rules-settings.yaml", "head ./rules-settings.yaml", "git diff -- rules-settings.yaml"])("lets a read through: %s", (command) => {
    expect(decideOn("Bash", { command })).toEqual({ decision: "allow" });
  });

  it("leaves a file of the same name elsewhere to the rules", () => {
    expect(decideOn("Write", { file_path: join(root, "codebases", "orders-api", RULES_SETTINGS_FILE), content: "x" })).toEqual({ decision: "allow" });
  });
});

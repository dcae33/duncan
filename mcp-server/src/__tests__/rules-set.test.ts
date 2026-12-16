import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRulesSettings, RULES_SETTINGS_FILE } from "../rules/settings";
import { parseSetInput, rulesSet, RulesSetRefusal, type SetInput } from "../rules/set";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-set-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const set = (input: SetInput) => rulesSet(input, { rootDir: root, engineDir: treeRoot });
const file = (): string => join(root, RULES_SETTINGS_FILE);
const fileText = (): string | undefined => (existsSync(file()) ? readFileSync(file(), "utf-8") : undefined);

describe("each change, with what is said", () => {
  it("turns a rule off and on again", () => {
    expect(set({ action: "off", rule: "git-is-the-persons" })).toMatchObject({ setting: "the rules that are off", before: [], after: ["git-is-the-persons"], changed: true, said: "the rules that are off: before none; after git-is-the-persons." });
    expect(readRulesSettings(root).off).toEqual(["git-is-the-persons"]);
    expect(set({ action: "on", rule: "git-is-the-persons" })).toMatchObject({ before: ["git-is-the-persons"], after: [], changed: true, said: "the rules that are off: before git-is-the-persons; after none." });
    expect(readRulesSettings(root).off).toEqual([]);
  });

  it("says when nothing changes, and writes nothing", () => {
    expect(set({ action: "on", rule: "git-is-the-persons" })).toMatchObject({ changed: false, said: "the rules that are off stay as they were: none. Nothing was written." });
    expect(fileText()).toBeUndefined();
    set({ action: "off", rule: "memory-needs-a-yes" });
    const before = fileText();
    expect(set({ action: "off", rule: "memory-needs-a-yes" })).toMatchObject({ changed: false });
    expect(fileText()).toBe(before);
  });

  it("keeps the other lines of a file a person wrote, comments among them", () => {
    writeFileSync(file(), "# Decided with the team on 2026-12-16.\noff:\n  - memory-needs-a-yes # while the move runs\n\n# The last line of the file.\n");
    set({ action: "off", rule: "git-is-the-persons" });
    const text = fileText() ?? "";
    for (const line of ["# Decided with the team on 2026-12-16.", "  - memory-needs-a-yes # while the move runs", "# The last line of the file.", "  - git-is-the-persons"]) expect(text).toContain(line);
    expect(readRulesSettings(root)).toMatchObject({ off: ["memory-needs-a-yes", "git-is-the-persons"], faults: [] });
  });
});

describe("each refusal, with the file unchanged", () => {
  const written = "# mine\noff: [memory-needs-a-yes]\n";

  it.each([
    ["the guard of the file", { action: "off", rule: "rules-settings" }, "is in the code and is no rule"],
    ["the sandbox", { action: "off", rule: "sandbox" }, "the sandbox is no rule"],
    ["the protection of secrets", { action: "off", rule: "secrets-guard" }, "the protection of secrets is no rule"],
    ["a name that fits no rule", { action: "off", rule: "git-is-the-person" }, "No rule is named git-is-the-person"],
  ] as [string, SetInput, string][])("refuses %s", (_what, input, said) => {
    writeFileSync(file(), written);
    expect(() => set(input)).toThrow(RulesSetRefusal);
    expect(() => set(input)).toThrow(said);
    expect(fileText()).toBe(written);
  });

  it.each([
    ["not YAML", "off: [memory-needs-a-yes\n"],
    ["a field it does not know", "off: []\nallow-all: true\n"],
  ])("refuses to change a file that is %s", (_what, text) => {
    writeFileSync(file(), text);
    expect(() => set({ action: "off", rule: "git-is-the-persons" })).toThrow("Nothing was written");
    expect(fileText()).toBe(text);
  });

  it.each([
    [{}, "action must be one of"],
    [{ action: "off" }, "off needs rule"],
    [{ action: "allow", rule: "git-is-the-persons" }, "action must be one of off, on"],
    [{ action: "off", rule: "git-is-the-persons", all: true }, "unknown field all"],
  ])("refuses the input %j", (input, said) => {
    expect(() => parseSetInput(input)).toThrow(said);
  });
});

describe("the command", () => {
  let install: InstallFixture;
  beforeAll(async () => {
    install = await makeInstallFixture("rules-set-cli-");
  });
  afterAll(async () => {
    await install.cleanup();
  });

  it("changes the owner's file of the install and says it", () => {
    expect(install.run("rules-set", { action: "off", rule: "git-is-the-persons" })).toMatchObject({ before: [], after: ["git-is-the-persons"], changed: true });
    expect(readFileSync(join(install.root, RULES_SETTINGS_FILE), "utf-8")).toBe("off:\n  - git-is-the-persons\n");
  });

  it("answers a refusal on its error stream with exit 1", () => {
    const ran = install.runRaw("rules-set", { action: "off", rule: "sandbox" });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("the sandbox is no rule");
  });
});

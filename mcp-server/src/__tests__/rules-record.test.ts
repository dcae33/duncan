jest.mock("../config.js", () => ({ config: {} }));
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectSources } from "../graph/refresh";
import { loadReminders } from "../memory/reminder";
import { memoryFileNames, scanMemory } from "../memory/scan";
import { loadRules } from "../rules/load";
import { readRule } from "../rules/record";
import { loadInstance } from "../workspaces/instance";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

const REASON = "The operator asked for it after a commit went out unread (2026-12-16).\n\n## History\n\n- 2026-12-16: given.";

function ruleText(fields: Record<string, string>, reason = REASON): string {
  return `---\n${Object.entries(fields)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n")}\n---\n\n${reason}\n`;
}

const CHECKED = {
  name: "no-force-push",
  rule: "Never send a branch with force.",
  level: "checked",
  check: "{ kind: command, program: git, subcommands: [push], options: [--force, -f] }",
  acts: "refuse",
  instead: "Send it without force, or ask the person.",
  "lets-through": "[a branch of the agent's own worktree]",
  "given-by": "operator",
  "given-on": "2026-12-16",
};
const MOMENT = { name: "page-copy", rule: "Read the copy of a page as prose before it ships.", level: "moment", applies: "when a page's text file is changed", "given-by": "operator", "given-on": "2026-12-16" };
const ALWAYS = { name: "plain-words", rule: "Write plainly.", level: "always", "given-by": "operator", "given-on": "2026-12-16" };

describe("one rule file", () => {
  it("reads a rule of each level", () => {
    const checked = readRule(ruleText(CHECKED));
    expect(checked).toEqual({
      rule: {
        name: "no-force-push",
        rule: "Never send a branch with force.",
        level: "checked",
        check: { kind: "command", program: "git", subcommands: ["push"], options: ["--force", "-f"] },
        acts: "refuse",
        instead: "Send it without force, or ask the person.",
        letsThrough: ["a branch of the agent's own worktree"],
        givenBy: "operator",
        givenOn: "2026-12-16",
        reason: REASON,
      },
    });
    expect(readRule(ruleText(MOMENT))).toMatchObject({ rule: { level: "moment", applies: "when a page's text file is changed" } });
    expect(readRule(ruleText(ALWAYS))).toMatchObject({ rule: { level: "always", letsThrough: [] } });
  });

  it.each([
    ["no level", { ...ALWAYS, level: undefined }, "level", "is missing"],
    ["an unknown level", { ...ALWAYS, level: "sometimes" }, "level", "is not one of"],
    ["an unknown check", { ...CHECKED, check: "{ kind: run-script, program: x }" }, "check.kind", "unknown check"],
    ["a value of the wrong kind", { ...CHECKED, check: "{ kind: command, program: git, options: --force }" }, "check.options", "wrong kind"],
    ["a count of the wrong kind", { ...CHECKED, check: "{ kind: message, max-lines: one }" }, "check.max-lines", "wrong kind"],
    ["an unknown field of a check", { ...CHECKED, check: "{ kind: path, paths: [memory/*], pattern: '.*' }" }, "check", "unknown field"],
    ["a value too long to check quickly", { ...CHECKED, check: `{ kind: command, program: git, arguments: [${"a".repeat(300)}] }` }, "check.arguments.0", "longer than"],
    ["a value with too many stars", { ...CHECKED, check: "{ kind: path, paths: ['*a*b*c*d*e*'] }" }, "check.paths.0", "stars"],
    ["a checked rule with no check", { ...CHECKED, check: undefined }, "check", "names its check"],
    ["a refusing rule with nothing to do instead", { ...CHECKED, instead: undefined }, "instead", "what to do in place"],
    ["a check on a rule of another level", { ...ALWAYS, check: "{ kind: path, paths: [x] }" }, "check", "belongs to a checked rule"],
    ["no giver", { ...ALWAYS, "given-by": undefined }, "given-by", "is missing"],
    ["an unknown field", { ...ALWAYS, run: "rm -rf /" }, "frontmatter", "unknown field"],
  ])("refuses %s, naming the field", (_name, fields, field, reason) => {
    const defined = Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const reading = readRule(ruleText(defined));
    expect("faults" in reading && reading.faults).toEqual(expect.arrayContaining([{ field, reason: expect.stringContaining(reason) }]));
  });

  it("refuses a rule with no reason below it", () => {
    expect(readRule(ruleText(ALWAYS, ""))).toEqual({ faults: [{ field: "reason", reason: expect.stringContaining("is missing") }] });
  });

  it("refuses a file with no frontmatter, and one that is not YAML", () => {
    expect(readRule("Just words.")).toEqual({ faults: [{ field: "frontmatter", reason: expect.stringContaining("is missing") }] });
    expect(readRule("---\nname: [unclosed\n---\n\nWhy.\n")).toEqual({ faults: [{ field: "frontmatter", reason: expect.stringContaining("not valid YAML") }] });
  });
});

describe("the rules of a root", () => {
  let fixture: InstallFixture;
  const rulesOf = (workspace: string): string => join(fixture.root, "workspaces", workspace, "memory", "rules");
  const engineRules = (): string => join(fixture.engineDir, "domains", "it", "rules");
  const load = () => loadRules({ rootDir: fixture.root, engineDir: fixture.engineDir });

  beforeEach(async () => {
    fixture = await makeInstallFixture("rules-record-", [{ name: "home" }, { name: "billing", boundary: "may-sync" }, { name: "orders" }]);
    rmSync(engineRules(), { recursive: true, force: true });
    for (const folder of [engineRules(), rulesOf("home"), rulesOf("billing")]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(engineRules(), "no-force-push.md"), ruleText(CHECKED));
    writeFileSync(join(rulesOf("home"), "plain-words.md"), ruleText(ALWAYS));
    writeFileSync(join(rulesOf("billing"), "page-copy.md"), ruleText(MOMENT));
  });
  afterEach(async () => fixture.cleanup());

  it("takes the engine's rules, then each workspace's in the instance's order, each with where it comes from", () => {
    const loaded = load();
    expect(loaded.faults).toEqual([]);
    expect(loaded.rules.map((rule) => [rule.name, rule.source.place, rule.source.file])).toEqual([
      ["no-force-push", "engine", expect.stringMatching(/^engine\/.+\/domains\/it\/rules\/no-force-push\.md$/)],
      ["plain-words", "home", "workspaces/home/memory/rules/plain-words.md"],
      ["page-copy", "billing", "workspaces/billing/memory/rules/page-copy.md"],
    ]);
  });

  it("names each file it cannot take beside the rules, and one bad file silences no other", () => {
    writeFileSync(join(rulesOf("home"), "a-broken.md"), ruleText({ ...ALWAYS, name: "broken", level: "never" }));
    writeFileSync(join(rulesOf("home"), "z-twin.md"), ruleText(ALWAYS));
    const loaded = load();
    expect(loaded.rules.map((rule) => rule.name)).toEqual(["no-force-push", "plain-words", "page-copy"]);
    expect(loaded.faults).toEqual([
      { place: "home", file: "workspaces/home/memory/rules/a-broken.md", faults: [{ field: "level", reason: expect.stringContaining("is not one of") }] },
      { place: "home", file: "workspaces/home/memory/rules/z-twin.md", faults: [{ field: "name", reason: expect.stringContaining("workspaces/home/memory/rules/plain-words.md") }] },
    ]);
  });

  it("keeps a name that two places hold as two rules, each with its place", () => {
    writeFileSync(join(rulesOf("billing"), "plain-words.md"), ruleText(ALWAYS));
    expect(load().rules.filter((rule) => rule.name === "plain-words").map((rule) => rule.source.place)).toEqual(["home", "billing"]);
  });

  it("finds no rules in a workspace with no such folder", () => {
    expect(load().rules.some((rule) => rule.source.place === "orders")).toBe(false);
  });

  it("gives the same answer when the same records are read twice", () => {
    expect(load()).toEqual(load());
  });

  it("reads five hundred rules well within the time a hook has", () => {
    for (let index = 0; index < 500; index++) writeFileSync(join(rulesOf("home"), `rule-${index}.md`), ruleText({ ...CHECKED, name: `rule-${index}` }));
    const started = performance.now();
    const loaded = load();
    const took = performance.now() - started;
    expect(loaded.rules).toHaveLength(503);
    expect(took).toBeLessThan(1500);
  });
});

describe("a legacy root with no instance file", () => {
  it("reads the rules in the memory folder under assistant", async () => {
    const root = await mkdtemp(join(tmpdir(), "rules-record-legacy-"));
    mkdirSync(join(root, "assistant", "memory", "rules"), { recursive: true });
    writeFileSync(join(root, "assistant", "memory", "rules", "plain-words.md"), ruleText(ALWAYS));
    const loaded = loadRules({ rootDir: root, engineDir: root });
    expect(loaded.rules.map((rule) => [rule.name, rule.source])).toEqual([["plain-words", { place: "main", file: "assistant/memory/rules/plain-words.md" }]]);
    await rm(root, { recursive: true, force: true });
  });
});

describe("the readers of the memory that exist", () => {
  let fixture: InstallFixture;
  beforeEach(async () => {
    fixture = await makeInstallFixture("rules-record-readers-");
    const memory = join(fixture.root, "workspaces", "main", "memory");
    writeFileSync(join(memory, "feedback_tests.md"), `---\nname: tests\ndescription: Run the tests through heavy-run.\nmetadata:\n  type: feedback\n  rule: "Tests run through heavy-run."\n  triggers:\n    commands: ["jest"]\n---\n\nWhy.\n`);
    writeFileSync(join(memory, "MEMORY.md"), "# Memory index\n\n- [Run the tests through heavy-run](feedback_tests.md)\n");
  });
  afterEach(async () => fixture.cleanup());

  async function whatTheyRead(): Promise<unknown> {
    const instance = loadInstance(fixture.root, "it");
    const scan = scanMemory(instance, instance.workspaces[0], new Date("2026-12-16T12:00:00Z"));
    const sources = await collectSources(fixture.root, "it", instance.workspaces);
    return {
      names: memoryFileNames(join(fixture.root, "workspaces", "main", "memory")),
      scan: { files: scan.files, characters: scan.characters, broken: scan.frontmatter.broken, newSinceLastRun: scan.newSinceLastRun },
      reminders: loadReminders(fixture.root).map((reminder) => reminder.path),
      graph: sources.filter((source) => source.kind === "memory").map((source) => source.path),
      recall: fixture.runRaw("recall").stdout,
    };
  }

  it("read the same with a rules folder in the memory as without one", async () => {
    const before = await whatTheyRead();
    const rules = join(fixture.root, "workspaces", "main", "memory", "rules");
    mkdirSync(rules);
    writeFileSync(join(rules, "plain-words.md"), `---\nname: plain-words\nrule: Write plainly.\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\nmetadata:\n  rule: "Write plainly."\n  triggers:\n    commands: ["jest"]\n---\n\nWhy.\n`);
    expect(await whatTheyRead()).toEqual(before);
  });
});

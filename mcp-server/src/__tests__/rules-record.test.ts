jest.mock("../config.js", () => ({ config: {} }));
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectSources } from "../graph/refresh";
import { loadReminders } from "../memory/reminder";
import { memoryFileNames, scanMemory } from "../memory/scan";
import { loadMemoryMoments, loadRules } from "../rules/load";
import { levelInWords } from "../rules/in-words";
import { EMPTY_MOMENT, readRule } from "../rules/record";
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
const MOMENT = { name: "page-copy", rule: "Read the copy of a page as prose before it ships.", level: "moment", applies: "when a page's text file is changed", when: '{ changes: ["*.html"] }', "given-by": "operator", "given-on": "2026-12-16" };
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
    ["a check on texts that names neither files nor the conversation", { ...CHECKED, check: "{ kind: text, words: [delve] }" }, "check.files", "does not name the conversation"],
    ["the same with the conversation named as not meant", { ...CHECKED, check: "{ kind: text, conversation: false, words: [delve] }" }, "check.files", "does not name the conversation"],
    ["no giver", { ...ALWAYS, "given-by": undefined }, "given-by", "is missing"],
    ["an unknown field", { ...ALWAYS, run: "rm -rf /" }, "frontmatter", "unknown field"],
  ])("refuses %s, naming the field", (_name, fields, field, reason) => {
    const defined = Object.fromEntries(Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const reading = readRule(ruleText(defined));
    expect("faults" in reading && reading.faults).toEqual(expect.arrayContaining([{ field, reason: expect.stringContaining(reason) }]));
  });

  it.each([
    ["files alone", '{ kind: text, files: ["*.md"], words: [delve] }', { files: ["*.md"] }],
    ["the conversation alone", "{ kind: text, conversation: true, words: [delve] }", { conversation: true }],
    ["both", '{ kind: text, files: ["*.md"], conversation: true, words: [delve] }', { files: ["*.md"], conversation: true }],
  ])("reads a check on texts that names %s", (_name, check, where) => {
    expect(readRule(ruleText({ ...CHECKED, check }))).toMatchObject({ rule: { check: { kind: "text", words: ["delve"], ...where } } });
  });

  it("reads for whom a rule always present is, says it to a person, and refuses it on another level and for another audience", () => {
    const read = readRule(ruleText({ ...ALWAYS, for: "main-session" }));
    expect(read).toMatchObject({ rule: { level: "always", for: "main-session" } });
    expect(levelInWords((read as { rule: Parameters<typeof levelInWords>[0] }).rule)).toBe("Always present in a main session alone: it is given the rule at its start, and no subagent is given it.");
    expect(readRule(ruleText({ ...CHECKED, for: "main-session" }))).toEqual({ faults: [{ field: "for", reason: expect.stringContaining("write level: always with for: main-session") }] });
    expect(readRule(ruleText({ ...ALWAYS, for: "subagents" }))).toEqual({ faults: [{ field: "for", reason: "is not one of main-session" }] });
  });

  it("refuses a rule with no reason below it", () => {
    expect(readRule(ruleText(ALWAYS, ""))).toEqual({ faults: [{ field: "reason", reason: expect.stringContaining("is missing") }] });
  });

  it("refuses a file with no frontmatter, and one that is not YAML", () => {
    expect(readRule("Just words.")).toEqual({ faults: [{ field: "frontmatter", reason: expect.stringContaining("is missing") }] });
    expect(readRule("---\nname: [unclosed\n---\n\nWhy.\n")).toEqual({ faults: [{ field: "frontmatter", reason: expect.stringContaining("not valid YAML") }] });
  });
});

describe("a check on texts with weak signs and the source of each part", () => {
  const FINDING = "How notices are written, https://example.org/notices";
  const weak = (fields: string, sources = `{ weak: ["${FINDING}"] }`): string => ruleText({ ...CHECKED, check: `{ kind: text, files: ["*.md"], words: [heretofore], weak: ${fields} }`, ...(sources === "" ? {} : { sources }) });
  const faultsOf = (text: string): unknown => ("faults" in readRule(text) ? (readRule(text) as { faults: unknown }).faults : []);

  it("reads refused and weak signs, patterns among both, how often one must stand, and the sources", () => {
    const text = ruleText({
      ...CHECKED,
      check: '{ kind: text, files: ["*.md"], patterns: [chat-markup], weak: { together: 3, words: [whilst], phrases: ["kindly note"], signs: ["!"], patterns: [closing-words], times: { "!": 4, whilst: 2 } } }',
      sources: `{ refused: ["${FINDING}"], weak: ["${FINDING}", "own correction, 2026-02-03"], judgement: ["own correction, 2026-02-03"] }`,
    });
    expect(readRule(text)).toMatchObject({
      rule: {
        check: { kind: "text", patterns: ["chat-markup"], weak: { together: 3, words: ["whilst"], phrases: ["kindly note"], signs: ["!"], patterns: ["closing-words"], times: { "!": 4, whilst: 2 } } },
        sources: { refused: [FINDING], weak: [FINDING, "own correction, 2026-02-03"], judgement: ["own correction, 2026-02-03"] },
      },
    });
  });

  it("reads one that names weak signs alone, and sources on a rule of another level", () => {
    const alone = readRule(ruleText({ ...CHECKED, check: "{ kind: text, conversation: true, weak: { together: 2, words: [whilst, thereof] } }", sources: `{ weak: ["${FINDING}"] }` }));
    expect(alone).toMatchObject({ rule: { check: { conversation: true, weak: { together: 2 } } } });
    expect(readRule(ruleText({ ...ALWAYS, sources: `{ judgement: ["${FINDING}"] }` }))).toMatchObject({ rule: { level: "always", sources: { judgement: [FINDING] } } });
  });

  it.each([
    ["no number", "{ words: [whilst, thereof] }", undefined, "check.weak.together", "is missing"],
    ["a number of one", "{ together: 1, words: [whilst, thereof] }", undefined, "check.weak.together", "is less than 2"],
    ["a number that is not whole", "{ together: 2.5, words: [whilst, thereof] }", undefined, "check.weak.together", "wrong kind"],
    ["a number with no weak sign", "{ together: 2 }", undefined, "check.weak", "names no weak sign"],
    ["a number never reached", "{ together: 3, words: [whilst, thereof] }", undefined, "check.weak.together", "only 2 weak signs are named"],
    ["a pattern that is none", "{ together: 2, words: [whilst], patterns: [long-sentences] }", undefined, "check.weak.patterns.0", "is not one of chat-markup, unfilled-placeholder"],
    ["how often for a sign it does not name", '{ together: 2, words: [whilst, thereof], times: { "!": 4 } }', undefined, "check.weak.times", 'names "!", which is none of the weak signs'],
    ["how often as once", "{ together: 2, words: [whilst, thereof], times: { whilst: 1 } }", undefined, "check.weak.times.whilst", "is less than 2"],
    ["a sign twice", "{ together: 2, words: [whilst], phrases: [whilst] }", undefined, "check.weak", 'names "whilst" twice'],
    ["a sign the check refuses", "{ together: 2, words: [whilst, heretofore] }", undefined, "check.weak", "which the check refuses already"],
    ["an expression", "{ together: 2, words: [whilst, thereof], expression: w.* }", undefined, "check.weak", 'has an unknown field "expression"'],
    ["a value too long", `{ together: 2, words: [whilst, ${"x".repeat(201)}] }`, undefined, "check.weak.words.1", "is longer than 200 characters"],
    ["no sources", "{ together: 2, words: [whilst, thereof] }", "", "sources.weak", "is missing"],
    ["a source for another part alone", "{ together: 2, words: [whilst, thereof] }", `{ refused: ["${FINDING}"] }`, "sources.weak", "is missing"],
    ["a source with no address and no day", "{ together: 2, words: [whilst, thereof] }", "{ weak: [everybody knows] }", "sources.weak.0", "says neither where it is found"],
    ["a part that is none", "{ together: 2, words: [whilst, thereof] }", `{ weak: ["${FINDING}"], rumours: ["${FINDING}"] }`, "sources", 'has an unknown field "rumours"'],
  ])("refuses weak signs with %s, naming the field", (_case, fields, sources, field, reason) => {
    expect(faultsOf(weak(fields, sources))).toContainEqual({ field, reason: expect.stringContaining(reason) });
  });

  it("refuses a pattern that is none among the refused signs", () => {
    expect(faultsOf(ruleText({ ...CHECKED, check: '{ kind: text, files: ["*.md"], patterns: [long-sentences] }' }))).toEqual([{ field: "check.patterns.0", reason: expect.stringContaining("is not one of chat-markup") }]);
  });

  it("reads the files a check leaves out, says them to a person, and refuses them where it names none to look at", () => {
    const read = readRule(ruleText({ ...CHECKED, check: '{ kind: text, files: ["*.md"], except-files: ["drafts/*", "*.note.md"], words: [heretofore] }' }));
    expect(read).toMatchObject({ rule: { check: { files: ["*.md"], "except-files": ["drafts/*", "*.note.md"] } } });
    expect(levelInWords((read as { rule: Parameters<typeof levelInWords>[0] }).rule)).toBe('Checked by code: it refuses a text written to *.md (but not to drafts/* or *.note.md) that adds "heretofore".');
    expect(faultsOf(ruleText({ ...CHECKED, check: '{ kind: text, conversation: true, except-files: ["drafts/*"], words: [heretofore] }' }))).toEqual([{ field: "check.except-files", reason: expect.stringContaining('for example files: ["*.md"], except-files: ["drafts/*"]') }]);
    expect(faultsOf(ruleText({ ...CHECKED, check: '{ kind: text, files: ["*.md"], except-files: [], words: [heretofore] }' }))).toEqual([{ field: "check.except-files", reason: "names no kind of file" }]);
  });

  it("is said to a person with the number, the patterns and a line for each source", () => {
    const inWords = (fields: Record<string, string>): string[] => levelInWords((readRule(ruleText({ ...CHECKED, ...fields })) as { rule: Parameters<typeof levelInWords>[0] }).rule).split("\n");
    const sources = `{ refused: ["own correction, 2026-02-03"], weak: ["${FINDING}"] }`;
    expect(inWords({ check: '{ kind: text, files: ["*.md"], words: [heretofore], patterns: [chat-markup], weak: { together: 2, words: [whilst], signs: ["!"], times: { "!": 4 } } }', sources })).toEqual([
      'Checked by code: it refuses a text written to *.md that adds "heretofore" or the pattern chat-markup. From 2 of these together in one section of a text written to *.md, the agent is shown them and asked to read it again, and nothing is stopped: "whilst" and "!" (from 4 times on).',
      expect.stringMatching(/^The pattern chat-markup: What a chat program leaves/),
      "Source of what is refused: own correction, 2026-02-03",
      `Source of the signs that count only together: ${FINDING}`,
    ]);
    expect(inWords({ check: "{ kind: text, conversation: true, weak: { together: 2, words: [whilst, thereof] } }", sources: `{ weak: ["${FINDING}"] }` })[0]).toBe(
      'Checked by code: from 2 of these together in one section of a message to you, the agent is shown them and asked to read it again, and nothing is stopped: "whilst" and "thereof".',
    );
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

describe("the moment of a rule", () => {
  const moment = (when: string | undefined) => {
    const { when: _when, ...without } = MOMENT;
    return readRule(ruleText(when === undefined ? without : { ...without, when }));
  };

  it.each([
    ["a command", '{ commands: ["git commit", npm] }', { commands: ["git commit", "npm"] }],
    ["a file read", '{ reads: ["*.scss", "src/pages/"] }', { reads: ["*.scss", "src/pages/"] }],
    ["a file changed", '{ changes: ["*.html"] }', { changes: ["*.html"] }],
    ["a step of the workflow", "{ steps: [create-plan, update-status] }", { steps: ["create-plan", "update-status"] }],
    ["words of a prompt", "{ prompts: [deploy, release notes] }", { prompts: ["deploy", "release notes"] }],
    ["several, narrowed to a project and a workspace", '{ changes: ["*.html"], prompts: [copy], projects: [orders-api], workspaces: [home] }', { changes: ["*.html"], prompts: ["copy"], projects: ["orders-api"], workspaces: ["home"] }],
  ])("reads %s", (_kind, when, expected) => {
    expect(moment(when)).toEqual({ rule: expect.objectContaining({ level: "moment", when: { ...EMPTY_MOMENT, ...expected } }) });
  });

  it.each([
    ["no moment", undefined, "when", "is missing: a rule of the level moment says when it applies"],
    ["an empty set", "{}", "when", "names no moment"],
    ["only a project", "{ projects: [orders-api] }", "when", "names only a project or a workspace"],
    ["only a workspace", "{ workspaces: [home] }", "when", "names only a project or a workspace"],
    ["an unknown kind", '{ files: ["*.html"] }', "when", 'has an unknown field "files"'],
    ["a step that is none", "{ steps: [deploy] }", "when.steps.0", "is not one of"],
    ["a value that is no list", '{ changes: "*.html" }', "when.changes", "is a value of the wrong kind"],
    ["a value too long", `{ prompts: [${"x".repeat(201)}] }`, "when.prompts.0", "is longer than 200 characters"],
  ])("refuses %s, naming the field", (_case, when, field, reason) => {
    const read = moment(when);
    expect(read).toEqual({ faults: expect.arrayContaining([expect.objectContaining({ field, reason: expect.stringContaining(reason) })]) });
  });

  it("refuses a free sentence in place of the kinds, saying what to write", () => {
    expect(moment('"when a page is edited"')).toEqual({ faults: [{ field: "when", reason: expect.stringContaining('is not a set of moments; write it as a set of moments under when, each a list: commands, reads, changes, steps, prompts, projects, workspaces; for example when: { changes: ["*.html"], commands: ["git commit"] }') }] });
  });

  it("refuses a moment on a rule of another level", () => {
    expect(readRule(ruleText({ ...ALWAYS, when: '{ prompts: [copy] }' }))).toEqual({ faults: [{ field: "when", reason: "belongs to a rule of the level moment, and this one is of the level always" }] });
  });

  it("reads today's triggers of memory files into the same form, without a loss", async () => {
    const root = await mkdtemp(join(tmpdir(), "rules-record-moments-"));
    const memory = join(root, "workspaces", "home", "memory");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
    const triggers = { commands: ["(^|[\\s;&|(])(jest|tsc)(\\s|$)", "\\bnpm\\s+run\\s+build\\b", "[unclosed"], prompts: ["gate", "release notes"] };
    writeFileSync(join(memory, "topic_heavy.md"), `---\nname: topic-heavy\nmetadata:\n  rule: "One heavy job at a time."\n  triggers:\n    commands: ${JSON.stringify(triggers.commands)}\n    prompts: ${JSON.stringify(triggers.prompts)}\n---\n\nBody.\n`);
    writeFileSync(join(memory, "topic_quiet.md"), "---\nname: topic-quiet\nmetadata:\n  rule: No trigger here.\n---\n\nBody.\n");
    writeFileSync(join(memory, "CORE.md"), "- Core.\n");
    const reminders = loadReminders(root);
    expect(loadMemoryMoments(root)).toEqual([{ place: "home", file: "workspaces/home/memory/topic_heavy.md", rule: "One heavy job at a time.", when: { ...EMPTY_MOMENT, commandPatterns: triggers.commands, prompts: triggers.prompts } }]);
    expect(reminders.map((reminder) => reminder.path)).toEqual(["workspaces/home/memory/topic_heavy.md"]);
    await rm(root, { recursive: true, force: true });
  });
});

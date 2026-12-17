import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { loadRules } from "../rules/load";
import { PROPOSALS_FOLDER } from "../rules/proposals";
import { SHEET_FILE } from "../rules/sheet";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

let install: InstallFixture;

const DATE = "2026-12-16";
const proposal = (fields: Record<string, unknown>): Record<string, unknown> => ({ evidence: [{ kind: "operator-correction", ref: "session-1" }], dedupKey: "key:billing", confidence: 0.9, layer: "personal", ...fields });
const SKILL_TEXT = "---\nname: orders\ndescription: Sort the orders\n---\n\n# Orders\n\nSort them by day, then by customer, and say which are late.\n";
const FACT = { proposal: proposal({ type: "memory-fact", target: "billing_rounding.md", change: "Amounts are rounded per line." }), date: DATE };

/** Each kind with the command that takes the same input whole. */
const KINDS: [string, string, string, Record<string, unknown>][] = [
  ["a memory fact", "learned", "apply-proposal", FACT],
  ["a profile fact", "learned", "apply-proposal", { proposal: proposal({ type: "profile-fact", target: "profile.md", change: "Reads the bills on Fridays." }), date: DATE }],
  ["a convention", "learned", "apply-proposal", { proposal: proposal({ type: "convention-rule", target: "conventions.md", change: "Name a list by what it holds.", layer: "product" }), date: DATE, source: "a review" }],
  ["a skill", "learned", "apply-proposal", { proposal: proposal({ type: "skill-create", target: "skills/bills/SKILL.md", change: "# Bills\n\nAdd them up.", description: "Add up the bills", layer: "product" }), date: DATE }],
  ["a patch of a skill", "learned", "apply-proposal", { proposal: proposal({ type: "skill-patch", target: "skills/orders/SKILL.md", change: "Leave out the paid ones.", layer: "product" }), date: DATE }],
  ["a promotion", "established", "promote", { target: "workspaces/main/memory/orders.md", date: DATE }],
  ["a retired skill", "retired-skill", "retire", { target: "skills/orders/SKILL.md", date: DATE, reason: "nobody uses it" }],
  ["a change of the settings", "rules-settings", "rules-set", { action: "off", rule: "git-is-the-persons" }],
];

async function makeInstall(): Promise<InstallFixture> {
  const made = await makeInstallFixture("rules-keep-");
  await made.addBuiltCommand();
  const main = join(made.root, "workspaces", "main");
  for (const folder of [join(main, "memory"), join(main, "skills", "orders")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(main, "memory", "orders.md"), "---\nsource: self-improving-loop\nadded: '2026-12-01'\nprovisional: true\nuse-count: 1\n---\n\nOrders come in by day.\n");
  writeFileSync(join(main, "skills", "orders", "SKILL.md"), SKILL_TEXT);
  return made;
}
const command = (name: string, input: unknown, on = install) => {
  const { status, stdout, stderr } = on.runBuiltRaw(on.engineDir, name, input);
  return { status, answer: JSON.parse(status === 0 ? stdout : stderr) as Record<string, any> };
};
const proposalFile = (name: string): string => join(install.root, PROPOSALS_FOLDER, `${name}.json`);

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

describe("saved, then kept", () => {
  it.each(KINDS)("%s: the same files as its own command writes", async (_name, kind, old, input) => {
    const before = filesOf(install);
    const saved = command("proposal-save", { kind, input });
    expect(saved).toMatchObject({ status: 0, answer: { name: expect.any(String), mark: expect.stringMatching(/^[0-9a-f]{32}$/), text: expect.any(String) } });
    expect(filesOf(install)).toEqual(before);
    const { name, mark } = saved.answer;
    expect(saved.answer.keep).toBe(`./duncan keep '{"name":"${name}","mark":"${mark}","approved":true}'`);
    expect(command("keep", { name, mark, approved: true })).toMatchObject({ status: 0, answer: { kept: name, kind } });
    expect(filesOf(install)).not.toEqual(before);

    const other = await makeInstall();
    try {
      expect(command(old, { ...input, ...(old === "rules-set" ? {} : { approved: true }) }, other).status).toBe(0);
      expect(filesOf(install)).toEqual(filesOf(other));
    } finally {
      await other.cleanup();
    }
  });
});

describe("the hook of a repository", () => {
  it("is put there only by the keeping, and what cannot be done is refused at the saving", () => {
    const repository = join(install.root, "codebases", "billing");
    mkdirSync(repository, { recursive: true });
    const refused = command("proposal-save", { kind: "repository-hook", input: { repository, action: "put" } });
    expect(refused).toMatchObject({ status: 1, answer: { error: expect.stringContaining("is no repository") } });
    spawnSync("git", ["init"], { cwd: repository });
    const hook = join(repository, ".git", "hooks", "commit-msg");
    const saved = command("proposal-save", { kind: "repository-hook", input: { repository: "codebases/billing", action: "put" } }).answer;
    expect(saved).toMatchObject({ name: "repository-hook-billing-put", text: expect.stringContaining(hook) });
    expect(command("keep", { name: saved.name, mark: saved.mark }).status).toBe(1);
    expect(existsSync(hook)).toBe(false);
    expect(command("keep", { name: saved.name, mark: saved.mark, approved: true })).toMatchObject({ status: 0, answer: { result: { file: hook, changed: true } } });
    expect(existsSync(hook)).toBe(true);
    expect(command("proposal-save", { kind: "repository-hook", input: { repository, action: "away" } }).answer.error).toContain("put or take-out");
  });
});

describe("what keep refuses, writing nothing", () => {
  let saved: Record<string, any>;
  let before: Record<string, string>;
  beforeEach(() => {
    saved = command("proposal-save", { kind: "learned", input: FACT }).answer;
    before = filesOf(install);
  });

  it("a proposal changed after it was shown", () => {
    writeFileSync(proposalFile(saved.name), readFileSync(proposalFile(saved.name), "utf-8").replace("per line", "per page"));
    const refused = command("keep", { name: saved.name, mark: saved.mark, approved: true });
    expect(refused.status).toBe(1);
    expect(refused.answer.error).toContain("it changed after it was shown. Save it again and show the person its new text.");
    expect(filesOf(install)).toEqual(before);
  });

  it("the same one twice, one that is not there, and one without the word or with more than it takes", () => {
    const short = { name: saved.name, mark: saved.mark };
    expect(command("keep", short).answer.error).toContain("keep needs approved:true");
    expect(command("keep", { ...short, approved: true, proposal: FACT.proposal }).answer.error).toBe("keep takes name, mark and approved:true, and nothing else.");
    expect(command("keep", { ...short, name: "not-there", approved: true }).answer.error).toBe("No proposal is saved under the name not-there.");
    expect(filesOf(install)).toEqual(before);
    expect(command("keep", { ...short, approved: true }).status).toBe(0);
    const once = filesOf(install);
    expect(command("keep", { ...short, approved: true }).answer.error).toContain("was kept already");
    expect(filesOf(install)).toEqual(once);
  });
});

describe("what its keeping would refuse is said at the saving, and nothing is saved", () => {
  it.each([
    ["a target the constitution protects", "learned", { ...FACT, proposal: proposal({ type: "skill-patch", target: "mcp-server/src/self-improving/constitution.ts", change: "x", layer: "product" }) }, "is a constitution file"],
    ["a layer that does not fit", "learned", { ...FACT, proposal: { ...FACT.proposal, layer: "product" } }, "layer leakage"],
    ["a workspace that is not there", "learned", { ...FACT, workspace: "acme" }, "acme"],
    ["a patch that would shrink a skill", "learned", { ...FACT, proposal: proposal({ type: "skill-patch", target: "skills/orders/SKILL.md", change: "Short.", layer: "product", patch: { mode: "replace" } }) }, "would shrink"],
    ["a skill with no description", "learned", { ...FACT, proposal: proposal({ type: "skill-create", target: "skills/bills/SKILL.md", change: "Add.", layer: "product" }) }, "needs a description"],
    ["a file that is not there", "established", { target: "workspaces/main/memory/none.md", date: DATE }, 'promote target "workspaces/main/memory/none.md" not found'],
    ["a skill that is not there", "retired-skill", { target: "skills/none/SKILL.md", date: DATE }, 'no skill "none" in this instance'],
    ["a rule name that fits none", "rules-settings", { action: "off", rule: "no-such-rule" }, "No rule is named no-such-rule"],
    ["the word approved, which is the person's", "learned", { ...FACT, approved: true }, "does not take approved"],
    ["a group of a move, which a checked plan makes", "rules-move", {}, "is saved with rules-move-save"],
  ])("%s", (_name, kind, input, words) => {
    const refused = command("proposal-save", { kind, input });
    expect(refused.status).toBe(1);
    expect(refused.answer.error).toContain(words);
    expect(existsSync(join(install.root, PROPOSALS_FOLDER))).toBe(false);
  });
});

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

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_EVENTS_FILE } from "../rules/events";
import { RULES_NOTES_FILE } from "../rules/follow";
import { changeRepositoryHook } from "../rules/repository";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { rulesStatus, shortStatus, startLines } from "../rules/status";
import { hasBuiltCommand } from "./helpers/built-command";
import { installEngineFolder } from "./helpers/hook-fixture";
import { makeInstallFixture, treeRoot, type InstallFixture } from "./helpers/install-fixture";

let root: string;

const rule = (name: string, level: string, extra = ""): string => `---\nname: ${name}\nrule: The line of ${name}.\nlevel: ${level}\n${extra}given-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy ${name} exists.\n`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-status-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: team\n    path: workspaces/team\n");
  for (const workspace of ["home", "team"]) mkdirSync(join(root, "workspaces", workspace, "memory", "rules"), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const status = () => rulesStatus({ rootDir: root, engineDir: treeRoot });
const at = (workspace: string, name: string): string => join(root, "workspaces", workspace, "memory", "rules", `${name}.md`);

function everyCase(): void {
  writeFileSync(at("home", "no-npm-publish"), rule("no-npm-publish", "checked", "check: { kind: command, program: npm, subcommands: [publish] }\nacts: refuse\ninstead: Give the person the command.\n"));
  writeFileSync(at("home", "plain-copy"), rule("plain-copy", "moment", "applies: when a page's text is written\nwhen: { changes: [\"*.html\"] }\n"));
  writeFileSync(at("team", "short-answers"), rule("short-answers", "always"));
  writeFileSync(at("team", "no-level"), "---\nname: no-level\nrule: A rule with no level.\ngiven-by: team\ngiven-on: 2026-12-16\n---\n\nWhy.\n");
  writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [git-is-the-persons, no-such-rule]\n");
  mkdirSync(join(root, "assistant", "rules"), { recursive: true });
  const event = (rule: string, kind: string): string => JSON.stringify({ at: "2026-12-16T10:00:00.000Z", kind, rule, place: "home", step: "Bash", session: "s1" });
  writeFileSync(join(root, RULES_EVENTS_FILE), [event("no-npm-publish", "refused"), event("no-npm-publish", "refused"), event("memory-needs-a-yes", "asked"), event("memory-needs-a-yes", "cannot-judge"), "{broken", event("no-npm-publish", "failed"), ""].join("\n"));
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|Write|Edit|MultiEdit|NotebookEdit|Agent|Task", hooks: [{ type: "command", command: 'bash "$CLAUDE_PROJECT_DIR"/engine/1.0.16/.claude/hooks/rules-guard.sh', timeout: 5 }] }] } }));
}

describe("the full form", () => {
  it("says every case", () => {
    everyCase();
    const said = status();
    expect(said.byLevel).toEqual({ checked: 5, moment: 1, always: 2 });
    expect(said.byPlace).toEqual({ engine: 5, home: 2, team: 1 });
    expect(said.rules).toContainEqual({ name: "git-is-the-persons", level: "checked", place: "engine", file: expect.stringContaining("git-is-the-persons.md"), off: true });
    expect(said.rules).toContainEqual({ name: "plain-copy", level: "moment", place: "home", file: "workspaces/home/memory/rules/plain-copy.md", off: false });
    expect(said.off).toEqual(["git-is-the-persons"]);
    expect(said.unreadable).toEqual([{ place: "team", file: "workspaces/team/memory/rules/no-level.md", faults: ["level: is missing"] }]);
    expect(said.settingsFaults).toEqual(["rules-settings.yaml: no rule is named no-such-rule, so nothing is turned off by it"]);
    expect(said.events).toEqual({
      byRule: { "no-npm-publish": { refused: 2, asked: 0, said: 0, broken: 0, "cannot-judge": 0, failed: 1 }, "memory-needs-a-yes": { refused: 0, asked: 1, said: 0, broken: 0, "cannot-judge": 1, failed: 0 } },
      broken: 1,
    });
    expect(said.byPlaceAndLevel).toEqual({ engine: { checked: 4, moment: 0, always: 1 }, home: { checked: 1, moment: 1, always: 0 }, team: { checked: 0, moment: 0, always: 1 } });
    // Every file once: three shipped and one of home held, one off, one called by a moment, one in the sheet, one for the main session alone, one unreadable.
    expect(said.account).toEqual({ files: 9, sheet: 1, mainSession: 1, held: 4, moment: 1, off: 1, unreadable: 1 });
    const { files, ...parts } = said.account;
    expect(Object.values(parts).reduce((sum, count) => sum + count, 0)).toBe(files);
    expect(said.hosts[0]).toMatchObject({ host: "Claude Code", holds: false, why: expect.stringContaining("the checked rules hold nothing here: the hook's script") });
    expect(said.hosts[1]).toMatchObject({ holds: false, why: expect.stringContaining("words the agent reads") });
    expect(said.reach).toEqual({ root: expect.stringContaining("Every session starts at the root"), codebases: [], repositories: [] });
  });

  it("says for each rule whether it is followed, also for one that is off, what that proposes and what code cannot see", () => {
    everyCase();
    const now = new Date("2026-12-16T12:00:00.000Z");
    const said = rulesStatus({ rootDir: root, engineDir: treeRoot }, { now });
    const of = (name: string) => said.follow.rules.find((each) => each.name === name);
    expect(said.follow.rules).toHaveLength(8);
    expect(of("no-npm-publish")).toMatchObject({ off: false, span: { refused: 2, applied: 2, failed: 1 }, all: { refused: 2 }, lastAt: "2026-12-16T10:00:00.000Z" });
    expect(said.follow.advice).toEqual([expect.objectContaining({ name: "no-npm-publish", kind: "in-the-way", why: "Its check failed once." })]);
    expect(said.unseen).toHaveLength(4);
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [no-npm-publish]\n");
    const later = rulesStatus({ rootDir: root, engineDir: treeRoot }, { now });
    expect(later.off).toEqual(["no-npm-publish"]);
    expect(later.follow.rules.find((each) => each.name === "no-npm-publish")).toMatchObject({ off: true, offAfterRefusal: true, span: { refused: 2 } });
  });

  it("says when the host runs no hook of the rules, or the settings cannot be read", () => {
    expect(status().hosts[0]).toEqual({ host: "Claude Code", holds: false, why: "the checked rules hold nothing here: its settings, .claude/settings.json, could not be read, so no hook of the rules runs" });
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [] } }));
    expect(status().hosts[0]).toMatchObject({ holds: false, why: "the checked rules hold nothing here: its settings run no rules-guard.sh before a step, so the rules are words only" });
  });

  (hasBuiltCommand() ? it : it.skip)("says that they hold when the hook the settings name refuses the invented step", () => {
    installEngineFolder(root);
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'bash "$CLAUDE_PROJECT_DIR"/engine/1.0.0/.claude/hooks/rules-guard.sh' }] }] } }));
    expect(status().hosts[0]).toMatchObject({ host: "Claude Code", holds: true });
  });
});

describe("a rule with weak signs and sources", () => {
  it("stands in the status as any other rule of its level", () => {
    everyCase();
    const before = status();
    writeFileSync(at("home", "no-npm-publish"), rule("no-npm-publish", "checked", 'check: { kind: text, files: ["*.txt"], weak: { together: 2, words: [whilst, thereof] } }\nacts: refuse\ninstead: Say it plainly.\nsources: { weak: ["own correction, 2026-02-03"] }\n'));
    const { account, byLevel, unreadable, rules } = status();
    expect({ account, byLevel, unreadable, rules }).toEqual({ account: before.account, byLevel: before.byLevel, unreadable: before.unreadable, rules: before.rules });
  });
});

describe("a rule for the main session alone", () => {
  const short = (name: string, line = `The line of ${name}.`): void => writeFileSync(at("home", name), rule(name, "always", "for: main-session\n").replace(`The line of ${name}.`, line));
  const start = (): string[] => startLines({ rootDir: root, engineDir: treeRoot });

  it("is counted apart, with for whom it is, and stays one of the level always", () => {
    everyCase();
    short("plain-letters");
    const { account, byLevel, rules } = status();
    expect(account).toEqual({ files: 10, sheet: 1, mainSession: 2, held: 4, moment: 1, off: 1, unreadable: 1 });
    expect(byLevel.always).toBe(3);
    expect(rules.find(({ name }) => name === "plain-letters")).toMatchObject({ for: "main-session", off: false });
    expect(rules.find(({ name }) => name === "short-answers")).not.toHaveProperty("for");
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [plain-letters]\n");
    expect(status().account).toMatchObject({ mainSession: 1, off: 1 });
    expect(start().join("\n")).not.toContain("The line of plain-letters.");
  });

  it("is given whole at the start, ahead of what is off or unreadable", () => {
    everyCase();
    short("plain-letters");
    expect(start().slice(1, 5)).toEqual([
      "Rules for the main session alone, 2 in all. Act on each line as it stands; no agent you start is given them, and .ai/rules.md does not hold them:",
      expect.stringContaining("- Text for people is written plainly"),
      "- The line of plain-letters.",
      expect.stringContaining("Rules off on this install"),
    ]);
  });

  it("is named as missing when it does not fit, and no rule is lost without a word", () => {
    const names = Array.from({ length: 30 }, (_each, index) => `rule-${String(index).padStart(2, "0")}`);
    for (const name of names) short(name, `${name} ${"x".repeat(180)}`);
    const lines = start();
    const given = names.filter((name) => lines.includes(`- ${name} ${"x".repeat(180)}`));
    const missing = names.filter((name) => !given.includes(name));
    expect(given.length).toBeGreaterThan(15);
    expect(lines.find((line) => line.startsWith("- and "))).toBe(`- and ${missing.length} that did not fit here, so this session lacks them: ${missing.join(", ")}. Read each one's file before any work; rules-status names the files.`);
  });
});

describe("where the rules reach", () => {
  const repository = (name: string): string => {
    const folder = join(root, "codebases", name);
    mkdirSync(folder, { recursive: true });
    spawnSync("git", ["init", "--quiet", folder]);
    return folder;
  };
  const reach = () => status().reach;
  const start = (): string => startLines({ rootDir: root, engineDir: treeRoot }).join("\n");
  const POINTER = "CLAUDE.local.md";

  it("names each codebase with whether its pointers are there, and the start says only what is not well or new", () => {
    const orders = repository("orders");
    expect(reach().codebases).toEqual([{ folder: "codebases/orders", hasPointers: false, why: `${POINTER} is not there or not as Duncan writes it; the next start of a session at the root mends that.` }]);
    expect(start()).toContain("Given the way to the rules at this start, for a session started there by mistake: codebases/orders.");
    expect(reach().codebases).toEqual([{ folder: "codebases/orders", hasPointers: true }]);
    expect(start()).not.toContain("codebases/");
    rmSync(join(orders, POINTER));
    expect(reach().codebases[0]).toMatchObject({ hasPointers: false });
    expect(start()).toContain("codebases/orders");
    expect(reach().codebases[0]).toEqual({ folder: "codebases/orders", hasPointers: true });
  });

  it("names a codebase that cannot have them with the reason, at the start too", () => {
    const shared = repository("shared");
    writeFileSync(join(shared, POINTER), "Ours\n");
    spawnSync("git", ["-C", shared, "add", "--force", POINTER]);
    expect(reach().codebases).toEqual([{ folder: "codebases/shared", hasPointers: false, why: expect.stringContaining(`${POINTER} tracked by its repository`) }]);
    expect(start()).toContain("The codebase codebases/shared could not be given the way to the rules");
  });

  it("names each repository with the hook for commit messages, and one whose hook was replaced or is gone, and the start says nothing of them", () => {
    const orders = repository("orders");
    const hook = join(orders, ".git", "hooks", "commit-msg");
    changeRepositoryHook({ repository: orders, action: "put" }, root);
    start();
    const before = start();
    expect(reach().repositories).toEqual([{ repository: realpathSync(orders), holds: true, why: expect.stringContaining("its hook is Duncan's: ") }]);
    writeFileSync(hook, readFileSync(hook, "utf-8").replace(root, "/another/install"));
    expect(reach().repositories).toEqual([expect.objectContaining({ holds: true, why: expect.stringContaining("another install") })]);
    writeFileSync(hook, "#!/bin/sh\nexit 0\n");
    expect(reach().repositories).toEqual([expect.objectContaining({ holds: false, why: expect.stringContaining("another hook for commit messages stands where Duncan's was") })]);
    rmSync(hook);
    expect(reach().repositories).toEqual([expect.objectContaining({ holds: false, why: expect.stringContaining("is gone") })]);
    expect(start()).toBe(before);
  });
});

describe("the short form", () => {
  it("says the rules that are off in one line and the files that could not be read in another", () => {
    everyCase();
    expect(shortStatus(status())).toEqual([
      "Rules off on this install, by the owner's rules-settings.yaml: git-is-the-persons. They hold nothing here.",
      "Rule files that could not be read, so what they say does not hold: workspaces/team/memory/rules/no-level.md (level: is missing); rules-settings.yaml: no rule is named no-such-rule, so nothing is turned off by it. rules-status says more.",
    ]);
  });

  it("says a settings file that cannot be read", () => {
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [git-is-the-persons\n");
    const lines = shortStatus(status());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("rules-settings.yaml is not YAML");
  });

  it("says nothing for an install with nothing to say", () => {
    expect(shortStatus(status())).toEqual([]);
    const said = status();
    expect(said).toMatchObject({ off: [], unreadable: [], settingsFaults: [], events: { byRule: {}, broken: 0 } });
    expect(said.byPlace).toEqual({ engine: 5 });
  });

  it("says none of the figures, and the same with a long record", () => {
    everyCase();
    const before = startLines({ rootDir: root, engineDir: treeRoot });
    expect(before.join(" ")).not.toContain("refused");
    const line = JSON.stringify({ at: "2026-12-16T10:00:00.000Z", kind: "refused", rule: "no-npm-publish", place: "home", step: "Bash", session: "s1" });
    writeFileSync(join(root, RULES_EVENTS_FILE), `${line}\n`.repeat(50_000));
    expect(startLines({ rootDir: root, engineDir: treeRoot })).toEqual(before);
  });

  it("counts a record whose lines are all broken without failing", () => {
    mkdirSync(join(root, "assistant", "rules"), { recursive: true });
    writeFileSync(join(root, RULES_EVENTS_FILE), "not json\n{}\n");
    expect(status().events).toEqual({ byRule: {}, broken: 2 });
    expect(shortStatus(status())).toEqual([]);
  });
});

describe("rules-note", () => {
  it("writes what the person said of a rule, with the session the host names, and refuses a name that fits none", async () => {
    const install = await makeInstallFixture("rules-note-");
    try {
      const { noted } = install.run("rules-note", { rule: "memory-needs-a-yes", what: "in-the-way", session: "s1" });
      expect(noted).toMatchObject({ rule: "memory-needs-a-yes", place: "engine", what: "in-the-way", session: "s1" });
      expect(readFileSync(join(install.root, RULES_NOTES_FILE), "utf-8")).toBe(`${JSON.stringify(noted)}\n`);
      const refused = install.runRaw("rules-note", { rule: "no-such", what: "broken" });
      expect({ status: refused.status, stderr: refused.stderr }).toEqual({ status: 1, stderr: expect.stringContaining("No rule is named no-such") });
    } finally {
      await install.cleanup();
    }
  });
});

describe("the command", () => {
  let install: InstallFixture;
  beforeAll(async () => {
    install = await makeInstallFixture("rules-status-cli-");
    // A hook that holds: the checkout's own, which finds its built engine.
    mkdirSync(join(install.root, ".claude"), { recursive: true });
    writeFileSync(join(install.root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `bash "${join(treeRoot, ".claude", "hooks", "rules-guard.sh")}"` }] }] } }));
  });
  afterAll(async () => {
    await install.cleanup();
  });

  it("prints the rules for the main session alone in short form and nothing more with nothing to say, the lines when there is, and the full form as JSON", () => {
    const shipped = install.runRaw("rules-status", { short: true });
    expect(shipped).toMatchObject({ status: 0, stdout: expect.stringMatching(/^Rules for the main session alone, 1 in all\. .*\n- Text for people is written plainly, .*\n$/) });
    writeFileSync(join(install.root, RULES_SETTINGS_FILE), "off: [memory-needs-a-yes]\n");
    expect(install.runRaw("rules-status", { short: true }).stdout).toBe(`${shipped.stdout}Rules off on this install, by the owner's rules-settings.yaml: memory-needs-a-yes. They hold nothing here.\n`);
    expect(install.run("rules-status")).toMatchObject({ off: ["memory-needs-a-yes"], byLevel: { checked: 4 }, follow: { weeks: 4, rules: expect.arrayContaining([expect.objectContaining({ name: "git-is-the-persons", off: false }), expect.objectContaining({ name: "memory-needs-a-yes", off: true })]) } });
  });
});

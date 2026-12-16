import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_EVENTS_FILE } from "../rules/events";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { rulesStatus, shortStatus } from "../rules/status";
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
    expect(said.byLevel).toEqual({ checked: 3, moment: 1, always: 1 });
    expect(said.byPlace).toEqual({ engine: 2, home: 2, team: 1 });
    expect(said.rules).toContainEqual({ name: "git-is-the-persons", level: "checked", place: "engine", file: expect.stringContaining("git-is-the-persons.md"), off: true });
    expect(said.rules).toContainEqual({ name: "plain-copy", level: "moment", place: "home", file: "workspaces/home/memory/rules/plain-copy.md", off: false });
    expect(said.off).toEqual(["git-is-the-persons"]);
    expect(said.unreadable).toEqual([{ place: "team", file: "workspaces/team/memory/rules/no-level.md", faults: ["level: is missing"] }]);
    expect(said.settingsFaults).toEqual(["rules-settings.yaml: no rule is named no-such-rule, so nothing is turned off by it"]);
    expect(said.events).toEqual({
      byRule: { "no-npm-publish": { refused: 2, asked: 0, said: 0, broken: 0, "cannot-judge": 0, failed: 1 }, "memory-needs-a-yes": { refused: 0, asked: 1, said: 0, broken: 0, "cannot-judge": 1, failed: 0 } },
      broken: 1,
    });
    expect(said.byPlaceAndLevel).toEqual({ engine: { checked: 2, moment: 0, always: 0 }, home: { checked: 1, moment: 1, always: 0 }, team: { checked: 0, moment: 0, always: 1 } });
    // Every file once: two shipped and one of home held, one off, one called by a moment, one in the sheet, one unreadable.
    expect(said.account).toEqual({ files: 6, sheet: 1, held: 2, moment: 1, off: 1, unreadable: 1 });
    const { files, ...parts } = said.account;
    expect(Object.values(parts).reduce((sum, count) => sum + count, 0)).toBe(files);
    expect(said.hosts[0]).toMatchObject({ host: "Claude Code", holds: false, why: expect.stringContaining("the checked rules hold nothing here: the hook's script") });
    expect(said.hosts[1]).toMatchObject({ holds: false, why: expect.stringContaining("words the agent reads") });
    expect(said.reach).toContain("A session started in a folder below the root, such as a codebase, gets none of the root's instructions, the sheet included.");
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
    expect(said.byPlace).toEqual({ engine: 2 });
  });

  it("counts a record whose lines are all broken without failing", () => {
    mkdirSync(join(root, "assistant", "rules"), { recursive: true });
    writeFileSync(join(root, RULES_EVENTS_FILE), "not json\n{}\n");
    expect(status().events).toEqual({ byRule: {}, broken: 2 });
    expect(shortStatus(status())).toEqual([]);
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

  it("prints nothing in short form with nothing to say, the lines when there is, and the full form as JSON", () => {
    expect(install.runRaw("rules-status", { short: true })).toMatchObject({ status: 0, stdout: "" });
    writeFileSync(join(install.root, RULES_SETTINGS_FILE), "off: [memory-needs-a-yes]\n");
    expect(install.runRaw("rules-status", { short: true }).stdout).toBe("Rules off on this install, by the owner's rules-settings.yaml: memory-needs-a-yes. They hold nothing here.\n");
    expect(install.run("rules-status")).toMatchObject({ off: ["memory-needs-a-yes"], byLevel: { checked: 2 } });
  });
});

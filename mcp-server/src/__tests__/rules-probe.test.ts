import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AFTER_FOLDER } from "../rules/after";
import { RULES_EVENTS_FILE } from "../rules/events";
import { probeHook } from "../rules/probe";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { hasBuild, installEngineFolder, installHooks } from "./helpers/hook-fixture";

/** Whether the rules hold, asked of the hook the settings name, on fixture installs. */

const mcpRoot = join(__dirname, "..", "..");
const treeRoot = join(mcpRoot, "..");

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-probe-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory"), { recursive: true });
  writeFileSync(join(root, "workspaces", "home", "workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const settings = (version = "1.0.0", matcher = "Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Agent|Task"): void => {
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command: `BASH_ENV= bash "\${CLAUDE_PROJECT_DIR:-.}/engine/${version}/.claude/hooks/rules-guard.sh"`, timeout: 5 }] }] } }));
};
const probe = (environment?: NodeJS.ProcessEnv) => probeHook({ rootDir: root, engineDir: treeRoot }, environment === undefined ? {} : { environment });

/** An engine folder whose built code is given: the hooks copied, the entry copied, and decide.js as written. */
function engineWithBuild(decide: string): void {
  const engine = join(root, "engine", "1.0.0");
  installHooks(engine);
  mkdirSync(join(engine, "mcp-server", "dist-hooks"), { recursive: true });
  mkdirSync(join(engine, "mcp-server", "dist", "rules"), { recursive: true });
  copyFileSync(join(mcpRoot, "dist-hooks", "rules-guard.mjs"), join(engine, "mcp-server", "dist-hooks", "rules-guard.mjs"));
  writeFileSync(join(engine, "mcp-server", "dist", "rules", "decide.js"), decide);
}

(hasBuild ? describe : describe.skip)("a hook that answers", () => {
  it("holds: the hook refuses the invented push, and records, notes and says nothing", () => {
    installEngineFolder(root);
    settings();
    expect(probe()).toEqual({ holds: true, why: expect.stringContaining("it refused an invented step") });
    expect(existsSync(join(root, RULES_EVENTS_FILE))).toBe(false);
    expect(existsSync(join(root, AFTER_FOLDER))).toBe(false);
  });

  it("holds with the git rule off, by a write into the memory", () => {
    installEngineFolder(root);
    settings();
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [git-is-the-persons]\n");
    expect(probe().holds).toBe(true);
    expect(existsSync(join(root, "workspaces", "home", "memory", "rules-probe.md"))).toBe(false);
  });
});

describe("each reason it does not hold", () => {
  it("no settings", () => {
    expect(probe()).toMatchObject({ holds: false, reason: "no-settings" });
  });

  it("no entry in the settings, or none before a shell step", () => {
    settings("1.0.0", "Write");
    expect(probe()).toMatchObject({ holds: false, reason: "no-entry", why: "its settings run no rules-guard.sh before a step, so the rules are words only" });
  });

  it("the shipped rules off", () => {
    settings();
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [git-is-the-persons, memory-needs-a-yes]\n");
    expect(probe()).toMatchObject({ holds: false, reason: "rules-off" });
  });

  it("a script that is missing", () => {
    settings("9.9.9");
    expect(probe()).toMatchObject({ holds: false, reason: "no-script", why: expect.stringContaining("engine/9.9.9/.claude/hooks/rules-guard.sh is missing") });
  });

  it("no build", () => {
    installHooks(join(root, "engine", "1.0.0"));
    settings();
    expect(probe()).toMatchObject({ holds: false, reason: "no-build" });
  });

  it("a program that is missing", () => {
    engineWithBuild("export function runRulesGuard() { return \"\"; }\n");
    settings();
    const bin = mkdtempSync(join(tmpdir(), "rules-probe-bin-"));
    for (const program of ["bash", "dirname"]) symlinkSync(spawnSync("bash", ["-c", `command -v ${program}`], { encoding: "utf-8" }).stdout.trim(), join(bin, program));
    try {
      expect(probe({ PATH: bin })).toMatchObject({ holds: false, reason: "no-program" });
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  it("a package that cannot be loaded, named", () => {
    engineWithBuild('import "acme-missing-package";\nexport function runRulesGuard() { return ""; }\n');
    settings();
    expect(probe()).toMatchObject({ holds: false, reason: "no-package", why: expect.stringContaining("acme-missing-package") });
  });

  it("a hook that runs and refuses nothing", () => {
    engineWithBuild("export function runRulesGuard() { return \"\"; }\n");
    settings();
    expect(probe()).toMatchObject({ holds: false, reason: "no-answer" });
  });
});

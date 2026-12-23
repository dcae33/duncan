import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_EVENTS_FILE } from "../rules/events";
import { contentOf, saveProposal } from "../rules/proposals";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

/** The built hooks, started as the host starts them, on steps for PowerShell and for programs of Windows. */

const domains = join(__dirname, "..", "..", "..", "domains", "it", "rules");
const TEXT_RULE = "---\nname: plain-docs\nrule: The line of plain-docs.\nlevel: checked\ncheck: { kind: text, files: [\"docs/*.md\"], words: [foo] }\nacts: refuse\ninstead: Say it plainly.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n";
const MOMENT_RULE = "---\nname: publish-needs-notes\nrule: The line of publish-needs-notes.\nlevel: moment\nwhen: { commands: [npm publish] }\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n";

let root: string;
let temporary: string;
let hooks: string;

(hasBuild ? describe : describe.skip)("the built hooks", () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "windows-hooks-"));
    temporary = mkdtempSync(join(tmpdir(), "windows-hooks-state-"));
    hooks = installEngineFolder(root);
    cpSync(domains, join(root, "engine", "1.0.0", "domains", "it", "rules"), { recursive: true });
    const rules = join(root, "workspaces", "home", "memory", "rules");
    mkdirSync(rules, { recursive: true });
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
    writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "jest" } }));
    writeFileSync(join(rules, "plain-docs.md"), TEXT_RULE);
    writeFileSync(join(rules, "publish-needs-notes.md"), MOMENT_RULE);
  });
  afterEach(() => {
    for (const folder of [root, temporary]) rmSync(folder, { recursive: true, force: true });
  });

  function hook(script: string, tool: string, input: Record<string, unknown>): Record<string, unknown> {
    const ran = spawnSync("bash", [join(hooks, script)], {
      input: JSON.stringify({ session_id: "session-1", cwd: root, tool_name: tool, tool_input: input, tool_use_id: "toolu_1" }),
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: temporary },
    });
    expect(ran.status).toBe(0);
    return ran.stdout === "" ? {} : (JSON.parse(ran.stdout) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput;
  }
  const guard = (tool: string, command: string) => hook("rules-guard.sh", tool, { command });

  it.each([
    ["PowerShell", "git push origin main"],
    ["PowerShell", "if ($ready) { git commit -m 'x' }"],
    ["PowerShell", "$answer = git commit -am x"],
    ["PowerShell", "Set-Content workspaces\\home\\memory\\a.md 'x'"],
    ["PowerShell", "'x' | ac workspaces\\home\\memory\\a.md"],
    ["PowerShell", "'x' > workspaces\\home\\memory\\a.md"],
    ["Bash", "git.exe push"],
    ["Bash", `"/mnt/c/Program Files/Git/cmd/git.exe" push`],
    ["Bash", "cmd.exe /c 'git push'"],
    ["Bash", "powershell.exe -Command 'git push'"],
    ["Bash", "wsl.exe -- git push"],
  ])("the rules guard refuses in %s: %s", (tool, command) => {
    expect(guard(tool, command)).toMatchObject({ permissionDecision: "deny" });
  });

  it.each([
    ["PowerShell", "git status --short; Get-Content workspaces\\home\\memory\\a.md"],
    ["Bash", "cmd.exe /c 'git status'"],
  ])("the rules guard says nothing in %s to: %s", (tool, command) => {
    expect(guard(tool, command)).toEqual({});
    expect(existsSync(join(root, RULES_EVENTS_FILE))).toBe(false);
  });

  it("asks about a keep in PowerShell, with the person's own command unchanged", () => {
    const { name, mark } = saveProposal(root, contentOf("rules-move-back", { workspace: "home", group: "gates", stopped: true, rules: [], files: [], uncommitted: [] }));
    const command = `bash .\\duncan keep '${JSON.stringify({ name, mark, approved: true }).replaceAll('"', '\\"')}'`;
    const asked = hook("rules-guard.sh", "PowerShell", { command: command.replace("bash ", "& "), description: "Keep" });
    expect(asked).toMatchObject({ permissionDecision: "ask", permissionDecisionReason: expect.stringContaining("Put the group gates of the workspace home back as it was") });
    expect(asked.updatedInput).toEqual({ command: command.replace("bash ", "& "), description: expect.stringContaining("asks for your yes") });
  });

  it("says the rules a PowerShell step calls, and records the step by its tool", () => {
    expect(guard("PowerShell", "npm.cmd publish")).toMatchObject({ additionalContext: expect.stringContaining("The line of publish-needs-notes.") });
    expect(readFileSync(join(root, RULES_EVENTS_FILE), "utf-8")).toContain('"step":"PowerShell"');
  });

  it("looks after a PowerShell step at the files it named", () => {
    expect(guard("PowerShell", "node write.js docs\\a.md")).toEqual({});
    writeFileSync(join(root, "docs", "a.md"), "a foo\n");
    expect(hook("rules-after.sh", "PowerShell", { command: "node write.js docs\\a.md" })).toMatchObject({ hookEventName: "PostToolUse", additionalContext: expect.stringContaining('"foo" in docs/a.md') });
    expect(readFileSync(join(root, RULES_EVENTS_FILE), "utf-8")).toContain('"kind":"broken","rule":"plain-docs","place":"home","step":"PowerShell"');
  });

  it("refuses a secrets file, a heavy job and the session scratchpad in PowerShell", () => {
    expect(hook("secrets-guard.sh", "PowerShell", { command: "Get-Content api\\.env" })).toMatchObject({ permissionDecision: "deny" });
    expect(hook("heavy-guard.sh", "PowerShell", { command: "npm test" })).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("with the Bash tool") });
    expect(hook("scratchpad-guard.sh", "PowerShell", { command: "Set-Content /tmp/claude-1000/a/b/scratchpad/x.md y" })).toMatchObject({ permissionDecision: "deny" });
    for (const script of ["secrets-guard.sh", "heavy-guard.sh", "scratchpad-guard.sh"]) expect(hook(script, "PowerShell", { command: "Get-Date" })).toEqual({});
  });
});

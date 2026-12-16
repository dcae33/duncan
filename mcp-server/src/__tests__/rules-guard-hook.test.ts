import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_EVENTS_FILE } from "../rules/events";
import { hasBuild, installEngineFolder, installHooks } from "./helpers/hook-fixture";

const mcpRoot = join(__dirname, "..", "..");

function ruleFile(name: string, check: string, acts: "refuse" | "ask"): string {
  return `---\nname: ${name}\nrule: The line of ${name}.\nlevel: checked\ncheck: ${check}\nacts: ${acts}\ninstead: Do what ${name} says.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;
}

let root: string;
let hooks: string;

function makeRoot(): void {
  root = mkdtempSync(join(tmpdir(), "rules-guard-hook-"));
  hooks = installEngineFolder(root);
  mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  const rules = join(root, "workspaces", "home", "memory", "rules");
  writeFileSync(join(rules, "no-force-push.md"), ruleFile("no-force-push", "{ kind: command, program: git, subcommands: [push], options: [--force, -f] }", "refuse"));
  writeFileSync(join(rules, "publish-asks.md"), ruleFile("publish-asks", "{ kind: command, program: npm, subcommands: [publish] }", "ask"));
  writeFileSync(join(rules, "no-secrets-file.md"), ruleFile("no-secrets-file", "{ kind: path, paths: [secrets/*] }", "refuse"));
  writeFileSync(join(rules, "orders-say-no-commit.md"), ruleFile("orders-say-no-commit", "{ kind: agent-order, must-hold: [no commit] }", "refuse"));
}

/** The hook as the host starts it: bash on the adapter, the root named, the step on standard input. */
function runHook(input: unknown, environment: NodeJS.ProcessEnv = {}, script = join(hooks, "rules-guard.sh")) {
  return spawnSync("bash", [script], {
    input: typeof input === "string" ? input : JSON.stringify(input),
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...environment },
  });
}

const step = (tool: string, toolInput: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput, tool_use_id: "toolu_1", ...extra });
const decisionOf = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput;

(hasBuild ? describe : describe.skip)("the entry started as the host starts it", () => {
  beforeEach(makeRoot);
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("refuses a shell step with the rule's words", () => {
    const ran = runHook(step("Bash", { command: "git push --force origin home", description: "Send" }));
    expect(ran.status).toBe(0);
    expect(decisionOf(ran.stdout)).toEqual({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.stringContaining('Refused by the rule "no-force-push"') });
  });

  it("asks about a shell step, with the question in the reason and in the step's description, the command unchanged", () => {
    const ran = runHook(step("Bash", { command: "npm publish", description: "Publish" }));
    const decision = decisionOf(ran.stdout);
    expect(decision).toMatchObject({ permissionDecision: "ask", updatedInput: { command: "npm publish", description: expect.stringContaining('The rule "publish-asks" asks for your yes') } });
    expect(decision.permissionDecisionReason).toContain("waits for the person's yes");
  });

  it("refuses a write tool on a protected path, and the start of an agent whose order lacks what it must hold", () => {
    expect(decisionOf(runHook(step("Write", { file_path: join(root, "secrets", "key.txt"), content: "x" })).stdout).permissionDecision).toBe("deny");
    expect(decisionOf(runHook(step("Edit", { file_path: join(root, "secrets", "key.txt"), old_string: "a", new_string: "b" })).stdout).permissionDecision).toBe("deny");
    expect(decisionOf(runHook(step("Agent", { description: "Build", prompt: "Build the billing view.", subagent_type: "general-purpose" })).stdout).permissionDecision).toBe("deny");
  });

  it("lets through a step no rule speaks of, printing nothing", () => {
    for (const input of [step("Bash", { command: "git fetch origin home" }), step("Write", { file_path: join(root, "notes.md"), content: "x" }), step("Read", { file_path: join(root, "secrets", "key.txt") }), step("Agent", { prompt: "Build it, no commit." })]) {
      const ran = runHook(input);
      expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
    }
  });

  it("decides the same for a subagent's step, and records whose it was", () => {
    const ran = runHook(step("Bash", { command: "git push -f" }, { agent_id: "agent-7", agent_type: "general-purpose" }));
    expect(decisionOf(ran.stdout).permissionDecision).toBe("deny");
    const lines = readFileSync(join(root, RULES_EVENTS_FILE), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      expect.objectContaining({ kind: "refused", rule: "git-is-the-persons", place: "engine", step: "Bash", session: "session-1", agent: "agent-7" }),
      expect.objectContaining({ kind: "refused", rule: "no-force-push", step: "Bash", session: "session-1", agent: "agent-7" }),
    ]);
  });

  it("prints nothing and stops nothing on input it cannot read", () => {
    for (const input of ["", "not json", "null", "[]", JSON.stringify({ tool_name: "Bash" }), JSON.stringify({ tool_name: 7, tool_input: {} })]) {
      const ran = runHook(input);
      expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
    }
  });

  it("prints nothing and stops nothing without node", () => {
    const bin = mkdtempSync(join(tmpdir(), "rules-guard-no-node-"));
    symlinkSync(spawnSync("bash", ["-c", "command -v dirname"], { encoding: "utf-8" }).stdout.trim(), join(bin, "dirname"));
    const ran = spawnSync("/bin/bash", [join(hooks, "rules-guard.sh")], { input: JSON.stringify(step("Bash", { command: "git push -f" })), encoding: "utf-8", env: { PATH: bin, CLAUDE_PROJECT_DIR: root } });
    expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
    rmSync(bin, { recursive: true, force: true });
  });
});

describe("the entry where something is missing", () => {
  let folder: string;
  beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "rules-guard-missing-"))));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("prints nothing and stops nothing when the build is missing", () => {
    const entry = join(folder, "mcp-server", "dist-hooks", "rules-guard.mjs");
    mkdirSync(join(folder, "mcp-server", "dist-hooks"), { recursive: true });
    copyFileSync(join(mcpRoot, "dist-hooks", "rules-guard.mjs"), entry);
    const ran = spawnSync("node", [entry], { input: JSON.stringify(step("Bash", { command: "git push -f" })), encoding: "utf-8", env: { ...process.env, NODE_OPTIONS: "", CLAUDE_PROJECT_DIR: folder } });
    expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
  });

  it("prints nothing and stops nothing when the entry itself is missing", () => {
    const scripts = installHooks(folder);
    const ran = runHook(step("Bash", { command: "git push -f" }), { CLAUDE_PROJECT_DIR: folder }, join(scripts, "rules-guard.sh"));
    expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
  });
});

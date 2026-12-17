import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_EVENTS_FILE } from "../rules/events";
import { HOOK_TEXT_LIMIT } from "../rules/moments";
import { contentOf, saveProposal } from "../rules/proposals";
import { anyRuleOnReads } from "../rules/read-filter";
import { hasBuild, installEngineFolder, installHooks } from "./helpers/hook-fixture";

const mcpRoot = join(__dirname, "..", "..");

function ruleFile(name: string, check: string, acts: "refuse" | "ask"): string {
  return `---\nname: ${name}\nrule: The line of ${name}.\nlevel: checked\ncheck: ${check}\nacts: ${acts}\ninstead: Do what ${name} says.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;
}

function momentFile(name: string, when: string): string {
  return `---\nname: ${name}\nrule: The line of ${name}.\nlevel: moment\nwhen: ${when}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;
}

let root: string;
let hooks: string;
/** The hook keeps what each session was told in the temporary folder; each test gets its own. */
let temporary: string;

function makeRoot(): void {
  root = mkdtempSync(join(tmpdir(), "rules-guard-hook-"));
  temporary = mkdtempSync(join(tmpdir(), "rules-guard-hook-state-"));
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
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: temporary, ...environment },
  });
}

const step = (tool: string, toolInput: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput, tool_use_id: "toolu_1", ...extra });
const decisionOf = (stdout: string) => (JSON.parse(stdout) as { hookSpecificOutput: Record<string, unknown> }).hookSpecificOutput;
const eventsOf = (): Record<string, unknown>[] => readFileSync(join(root, RULES_EVENTS_FILE), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
const putMoment = (name: string, when: string): void => writeFileSync(join(root, "workspaces", "home", "memory", "rules", `${name}.md`), momentFile(name, when));

(hasBuild ? describe : describe.skip)("the entry started as the host starts it", () => {
  beforeEach(makeRoot);
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(temporary, { recursive: true, force: true });
  });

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

  it("still stops a keeping through the launcher for the person and refuses a commit through it, where their local settings let the launcher through", () => {
    cpSync(join(mcpRoot, "..", "domains", "it", "rules"), join(root, "engine", "1.0.0", "domains", "it", "rules"), { recursive: true });
    mkdirSync(join(root, ".claude"), { recursive: true });
    writeFileSync(join(root, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(./duncan:*)"] } }));
    const input = { workspace: "home", group: "gates", stopped: true, rules: [], files: [], uncommitted: [] };
    const { name, mark } = saveProposal(root, contentOf("rules-move-back", input));
    const kept = decisionOf(runHook(step("Bash", { command: `./duncan keep '${JSON.stringify({ name, mark, approved: true })}'` })).stdout);
    expect(kept).toMatchObject({ permissionDecision: "ask", permissionDecisionReason: expect.stringContaining("Put the group gates of the workspace home back as it was") });
    const commit = decisionOf(runHook(step("Bash", { command: `./duncan heavy-run '{"command":["git","commit","-m","Orders"]}'` })).stdout);
    expect(commit).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining('"git-is-the-persons"') });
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
    expect(eventsOf()).toEqual([
      expect.objectContaining({ kind: "refused", rule: "git-is-the-persons", place: "engine", step: "Bash", session: "session-1", agent: "agent-7" }),
      expect.objectContaining({ kind: "refused", rule: "no-force-push", step: "Bash", session: "session-1", agent: "agent-7" }),
    ]);
  });

  it("says the rules a step calls beside a step let through, to a session and apart to its subagent, and records each saying without the step's text", () => {
    putMoment("tests-run-alone", "{ commands: [npm test] }");
    const command = "npm test -- --filter billing-secret-word";
    const first = decisionOf(runHook(step("Bash", { command })).stdout);
    expect(first).toEqual({ hookEventName: "PreToolUse", additionalContext: expect.stringContaining("- The line of tests-run-alone. (workspaces/home/memory/rules/tests-run-alone.md)") });
    expect(first.permissionDecision).toBeUndefined();
    expect(runHook(step("Bash", { command })).stdout).toBe("");
    const inSubagent = decisionOf(runHook(step("Bash", { command }, { agent_id: "agent-7" })).stdout);
    expect(inSubagent.additionalContext).toContain("The line of tests-run-alone.");
    expect(eventsOf()).toEqual([
      expect.objectContaining({ kind: "said", rule: "tests-run-alone", place: "home", step: "Bash", session: "session-1" }),
      expect.objectContaining({ kind: "said", rule: "tests-run-alone", place: "home", step: "Bash", session: "session-1", agent: "agent-7" }),
    ]);
    expect(readFileSync(join(root, RULES_EVENTS_FILE), "utf-8")).not.toContain("billing-secret-word");
  });

  it("takes the reading of a file for the rules on files, and is silent on a read nothing speaks of", () => {
    putMoment("styles-read", '{ reads: ["*.scss"] }');
    const read = (path: string) => runHook(step("Read", { file_path: join(root, "codebases", "orders-api", path) }));
    expect(decisionOf(read("theme.scss").stdout).additionalContext).toContain("The line of styles-read.");
    const silent = read("billing.ts");
    expect({ status: silent.status, stdout: silent.stdout }).toEqual({ status: 0, stdout: "" });
    expect(eventsOf()).toEqual([expect.objectContaining({ kind: "said", rule: "styles-read", step: "Read" })]);
  });

  it("carries only the refusal or the question when a step is refused or asked, and says nothing then", () => {
    putMoment("pushes-said", "{ commands: [git push] }");
    putMoment("npm-said", "{ commands: [npm] }");
    const refused = decisionOf(runHook(step("Bash", { command: "git push --force origin home" })).stdout);
    expect(refused.permissionDecision).toBe("deny");
    expect(refused.additionalContext).toBeUndefined();
    expect(JSON.stringify(refused)).not.toContain("pushes-said");
    const asked = decisionOf(runHook(step("Bash", { command: "npm publish" })).stdout);
    expect(asked.permissionDecision).toBe("ask");
    expect(asked.additionalContext).toBeUndefined();
    expect(eventsOf().filter((event) => event.kind === "said")).toEqual([]);
  });

  it("never gives more than a hook's text carries, with several hundred rules called at once, and names the command that lists them all", () => {
    for (let index = 0; index < 400; index++) putMoment(`page-rule-${String(index).padStart(3, "0")}`, '{ changes: ["*.html"] }');
    const ran = runHook(step("Edit", { file_path: join(root, "codebases", "orders-api", "src", "billing.html"), old_string: "a", new_string: "b" }, { agent_id: "agent-7" }));
    const said = decisionOf(ran.stdout).additionalContext as string;
    expect(said.length).toBeLessThanOrEqual(HOOK_TEXT_LIMIT);
    const closing = /^(\d+) more rules apply here than this message can name\..*: (\.\/duncan rules-called '.*')$/m.exec(said);
    expect(closing).not.toBeNull();
    const named = said.split("\n").filter((line) => line.startsWith("- ")).length;
    expect(named + Number(closing?.[1])).toBe(400);
    const listener = (JSON.parse(/'(.*)'/.exec(closing?.[2] ?? "")?.[1] ?? "{}") as { listener: string }).listener;
    expect(listener).toBe("session-1-agent-7");
    writeFileSync(join(root, "workspaces", "home", "workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
    const listed = spawnSync("node", [join(mcpRoot, "dist", "cli.js"), "rules-called", JSON.stringify({ listener })], { encoding: "utf-8", env: { ...process.env, DUNCAN_ROOT: root } });
    expect({ status: listed.status, stderr: listed.stderr }).toEqual({ status: 0, stderr: "" });
    const answer = JSON.parse(listed.stdout) as { count: number; rules: { name: string; line: string; file: string }[] };
    expect(answer.count).toBe(400);
    expect(answer.rules[399]).toEqual({ name: "page-rule-399", line: "The line of page-rule-399.", file: "workspaces/home/memory/rules/page-rule-399.md" });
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

describe("the look before a read", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "rules-read-filter-"));
    mkdirSync(join(folder, "engine", "domains", "it", "rules"), { recursive: true });
    writeFileSync(join(folder, "engine", "domains", "it", "rules", "shipped.md"), "---\nname: shipped\nlevel: checked\n---\n\nThe guard reads the instance.\n");
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const look = (): boolean => anyRuleOnReads(folder, join(folder, "engine"));

  it("says no when no rule's head names reads, a body that says the word among them", () => {
    expect(look()).toBe(false);
  });

  it("says yes for a rule on reads in a workspace the instance names, and in one it does not", () => {
    writeFileSync(join(folder, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: spheres/home\n");
    mkdirSync(join(folder, "spheres", "home", "memory", "rules"), { recursive: true });
    writeFileSync(join(folder, "spheres", "home", "memory", "rules", "styles.md"), momentFile("styles", '{ reads: ["*.scss"] }'));
    expect(look()).toBe(true);
    rmSync(join(folder, "spheres"), { recursive: true, force: true });
    mkdirSync(join(folder, "workspaces", "team", "memory", "rules"), { recursive: true });
    writeFileSync(join(folder, "workspaces", "team", "memory", "rules", "styles.md"), momentFile("styles", '{ reads: ["*.scss"] }'));
    expect(look()).toBe(true);
  });
});

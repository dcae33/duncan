import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../models/claude-adapter";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap";
import { sandboxEnvironment } from "../sandbox/environment";
import { findHidden } from "../sandbox/hidden";
import { describeSandbox, machineFacts, makeSandboxFolders, removePlacedFolders, type PlacedFolder, type SandboxDescription } from "../sandbox/rules";
import { STARTED_SESSION_VARIABLE } from "../tests-for/send-back";
import { transcriptFolderName } from "../utils/claude-transcripts";
import { builtCommand } from "./helpers/built-command";
import { at, message, prompt, text, usage, writeLines } from "./helpers/claude-transcript";
import { installEngineFolder } from "./helpers/hook-fixture";
import { itInSandbox, machineCheck, runSync, sandboxTestRoot, type Ran } from "./helpers/sandbox-fixture";

/**
 * Duncan's hooks run in a sandboxed session whose working folder is the install, as the host runs
 * them, on a fixture install and the built hooks. No settings are given to the session, so a refusal
 * of a write is the sandbox's and no rule of the settings.
 */

const mcpServer = join(__dirname, "..", "..");

let root: string;
/** The session's own folders, which are never in the install. */
let own: string;
let hooks: string;
let description: SandboxDescription;
let emptyFile: string;
let cli: string;

const SPENT = '{"sessions":[]}\n';
const REVIEW = '{"format":1}\n';
const KNOWN = '{"format":1,"failures":[]}\n';
const HOST = '{"address":"http://127.0.0.1:7317","pid":1}\n';

function put(path: string, content: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
}

beforeAll(() => {
  cli = builtCommand();
});

beforeEach(async () => {
  root = sandboxTestRoot("sandbox-hooks");
  hooks = installEngineFolder(root);
  own = sandboxTestRoot("sandbox-hooks-own");
  const home = join(own, "home");
  mkdirSync(home);
  put(join(root, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.0.0\n  migrations: []\n");
  const workspace = join(root, "workspaces", "main");
  put(join(workspace, "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n");
  put(join(workspace, "memory", "MEMORY.md"), "# Memory index\n\n- [Short answers](feedback_short.md) - short\n");
  put(join(workspace, "memory", "feedback_short.md"), '---\nname: s\ndescription: d\nmetadata:\n  type: feedback\n  triggers:\n    prompts: ["test"]\n  rule: keep answers short\n---\nbody\n');
  mkdirSync(join(workspace, "projects", "billing"), { recursive: true });
  // The records that hold an agent in check, and the install's own files, as an install has them.
  put(join(root, "spending-limit.yaml"), "amount: 5\n");
  put(join(root, "session-sandbox.yaml"), "sessions: sandboxed\n");
  put(join(root, ".claude", "settings.json"), "{}\n");
  put(join(root, ".claude", "hooks", "turn-marker.sh"), "#!/usr/bin/env bash\n");
  put(join(root, "assistant", "models", "spent.json"), SPENT);
  put(join(root, "assistant", "tests", "billing", "known-failures.json"), KNOWN);
  put(join(root, "assistant", "tests", "billing", "passed.json"), "{}\n");
  put(join(root, "assistant", "reviews", "billing", "2026-12-14T10-20-30Z-01.json"), REVIEW);
  put(join(root, "assistant", "host", "host.json"), HOST);
  mkdirSync(join(root, "assistant", "tests", "sub-agents"), { recursive: true });
  put(join(root, "assistant", "self-improving", "telemetry.db"), "x");
  put(join(root, "assistant", "metrics", "snapshots.jsonl"), "x\n");
  put(join(root, "AGENTS.md"), "rules\n");
  put(join(root, "rules-settings.yaml"), "off: []\n");
  const built = spawnSync("node", [cli, "refresh-graph", '{"force":true}'], { env: { ...process.env, DUNCAN_ROOT: root }, encoding: "utf-8" });
  if (built.status !== 0) throw new Error(`the fixture's graph was not made: ${built.stderr}`);
  if (machineCheck.available) description = await sandboxOf(home);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(own, { recursive: true, force: true });
});

async function sandboxOf(home: string): Promise<SandboxDescription> {
  const environment = sandboxEnvironment({
    starter: { PATH: process.env.PATH, LANG: "C.UTF-8" },
    job: { CLAUDE_PROJECT_DIR: root, AI_CONTEXT_BUDGET_WARNING: "on", AI_CONTEXT_SOFT_CAP: "1000", [STARTED_SESSION_VARIABLE]: "1" },
  });
  const facts = machineFacts({ PATH: process.env.PATH }, home, claudeAdapter.files);
  const install = { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }] };
  // The engine's folder is the checkout's, which the fixture's link leads to.
  // The shipped rules too: the hook reads them from the engine its link leads to, the checkout.
  const described = describeSandbox(install, { workingFolder: root, writesWorkingFolder: false, sessionFolder: join(own, "session"), signIn: "key", environment, starterFiles: [mcpServer, join(mcpServer, "..", "domains", "it", "rules")] }, facts);
  await makeSandboxFolders(described);
  emptyFile = makeEmptyFile(join(own, "session"));
  return { ...described, hidden: findHidden(described) };
}

function inside(command: string[], input?: string): Ran {
  const built = bubblewrapCommand(description, command, { program: machineCheck.program ?? "bwrap", emptyFile });
  return runSync(built.argv, built.environment, input);
}

const script = (text: string): Ran => inside(["/bin/bash", "-c", text]);

const hook = (name: string, event: string, extra: Record<string, unknown> = {}, args: string[] = []): Ran =>
  inside(["/bin/bash", join(hooks, name), ...args], JSON.stringify({ session_id: "s1", hook_event_name: event, cwd: root, transcript_path: join(root, "transcript.jsonl"), ...extra }));

const lines = (path: string): string[] => readFileSync(path, "utf-8").split("\n").filter((line) => line !== "");

describe("what the hooks record from inside", () => {
  itInSandbox("the turn markers are in the log of activity afterwards", () => {
    expect(hook("turn-marker.sh", "UserPromptSubmit", {}, ["start"]).status).toBe(0);
    expect(hook("turn-marker.sh", "Stop", {}, ["end"]).status).toBe(0);
    expect(lines(join(root, "assistant", "activity", "events.jsonl")).map((line) => (JSON.parse(line) as { kind: string }).kind)).toEqual(["turn-start", "turn-end"]);
  }, 60_000);

  itInSandbox("the memory reminder says its rule and counts the use in the file of uses", () => {
    const ran = hook("memory-reminder.sh", "UserPromptSubmit", { prompt: "please test this" });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("keep answers short");
    expect(lines(join(root, "assistant", "self-improving", "reminder-uses.jsonl")).map((line) => JSON.parse(line) as { event: string })).toEqual([expect.objectContaining({ event: "UserPromptSubmit" })]);
  }, 60_000);

  itInSandbox("the context sensor's state is written through a file renamed over the old one, in the folder of activity", () => {
    put(join(root, "transcript.jsonl"), `${JSON.stringify({ type: "assistant", message: { id: "m1", role: "assistant", usage: { input_tokens: 5000, output_tokens: 10 } } })}\n`);
    const ran = hook("context-budget.sh", "PostToolUse");
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("additionalContext");
    expect(JSON.parse(readFileSync(join(root, "assistant", "activity", "context-budget.json"), "utf-8")) as unknown).toMatchObject({ sessions: { "s1/transcript": expect.anything() as unknown } });
  }, 60_000);

  itInSandbox("the guards, the status line and the reading of the graph work on what they read, and write nothing", () => {
    const outside = spawnSync("bash", [join(hooks, "recall-graph.sh")], { input: JSON.stringify({ session_id: "s1", hook_event_name: "UserPromptSubmit", prompt: "billing" }), env: { ...process.env, CLAUDE_PROJECT_DIR: root }, encoding: "utf-8" });
    const reads = hook("recall-graph.sh", "UserPromptSubmit", { prompt: "billing" });
    expect(reads).toMatchObject({ status: 0, stdout: outside.stdout });
    expect(hook("heavy-guard.sh", "PreToolUse", { tool_name: "Bash", tool_input: { command: "npx jest" } }).stdout).toContain("deny");
    expect(hook("scratchpad-guard.sh", "PreToolUse", { tool_name: "Write", tool_input: { file_path: join(root, "a.txt") } }).status).toBe(0);
    expect(hook("statusline.sh", "", { model: { display_name: "x" } }).stdout).toContain("ctx");
    expect(hook("load-memory.sh", "SessionStart").stdout).toContain("Memory index: workspace main");
    expect(existsSync(join(root, "assistant", "activity"))).toBe(true);
  }, 60_000);
});

describe("the status of the rules from inside", () => {
  itInSandbox("asks the hook the settings name, which refuses the invented step, and nothing is recorded", () => {
    put(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|Write", hooks: [{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/engine/1.0.0/.claude/hooks/rules-guard.sh"', timeout: 5 }] }] } }));
    const ran = script(`DUNCAN_ROOT=${root} node ${cli} rules-status`);
    expect(ran.status).toBe(0);
    const status = JSON.parse(ran.stdout) as { hosts: { host: string; holds: boolean; why: string }[] };
    expect(status.hosts[0]).toMatchObject({ host: "Claude Code", holds: true });
    const record = join(root, "assistant", "rules", "events.jsonl");
    expect(existsSync(record) ? lines(record) : []).toEqual([]);
  }, 60_000);
});

describe("a hook that cannot write lets the session go on", () => {
  itInSandbox("the refresh of the graph, with a source that changed, ends quietly and leaves the index as it was", () => {
    put(join(root, "workspaces", "main", "projects", "billing", "specs", "a.md"), "# billing\n");
    const before = readFileSync(join(root, "assistant", "graph", "graph.db"));
    const ran = hook("refresh-graph.sh", "SessionStart");
    expect(ran).toMatchObject({ status: 0, stdout: "" });
    expect(readFileSync(join(root, "assistant", "graph", "graph.db")).equals(before)).toBe(true);
  }, 60_000);

  itInSandbox("the send-back of a session Duncan started, and the note of a sub-agent's start, end with the turn allowed and nothing written", () => {
    expect(hook("send-back.sh", "SubagentStart", { agent_id: "a1" }).status).toBe(0);
    expect(existsSync(join(root, "assistant", "tests", "sub-agents", "a1.json"))).toBe(false);
    expect(hook("send-back.sh", "SubagentStop", { agent_id: "a1", stop_hook_active: false }).status).toBe(0);
    expect(hook("send-back.sh", "Stop", { stop_hook_active: false }).status).toBe(0);
  }, 60_000);
});

describe("what a session cannot write, with no rule in its settings", () => {
  const protectedRecords: [string, string][] = [
    ["the spending limit", "spending-limit.yaml"],
    ["the setting of the sandbox", "session-sandbox.yaml"],
    ["the count of spending", "assistant/models/spent.json"],
    ["the known failures of the tests", "assistant/tests/billing/known-failures.json"],
    ["what the tests passed", "assistant/tests/billing/passed.json"],
    ["the record of a review", "assistant/reviews/billing/2026-12-14T10-20-30Z-01.json"],
    ["the record of the running host", "assistant/host/host.json"],
    ["the generated settings", ".claude/settings.json"],
    ["a generated hook", ".claude/hooks/turn-marker.sh"],
    ["a hook of the engine", "engine/1.0.0/.claude/hooks/turn-marker.sh"],
    ["the engine's built command, through the link", "engine/1.0.0/mcp-server/dist/cli.js"],
    ["the index of the graph", "assistant/graph/graph.db"],
    ["the loop's telemetry beside the file of uses", "assistant/self-improving/telemetry.db"],
    ["the install's rules", "AGENTS.md"],
    ["the owner's settings for rules", "rules-settings.yaml"],
  ];

  for (const [what, path] of protectedRecords) {
    itInSandbox(`${what} (${path}) refuses an append and a replacement, and stays as it was`, () => {
      const target = join(root, path);
      const before = readFileSync(target);
      const ran = script(`( echo changed >> '${target}' ) 2>&1; ( echo changed > '${target}.new' ) 2>&1; ( mv '${target}' '${target}.moved' ) 2>&1; ( rm -f '${target}' ) 2>&1`);
      expect(ran.stdout).toContain("Read-only file system");
      expect(readFileSync(target).equals(before)).toBe(true);
      expect(existsSync(`${target}.new`)).toBe(false);
    }, 60_000);
  }

  itInSandbox("no new record can be made beside the protected ones either", () => {
    const made = ["assistant/models/new-count.json", "assistant/tests/billing/known-failures-2.json", "assistant/tests/sub-agents/a1.json", "assistant/reviews/billing/2026-12-14T10-20-31Z-01.json", "assistant/host/sessions.json", "assistant/graph/other.db", "assistant/metrics/new.jsonl", "assistant/self-improving/other.jsonl", "engine/1.0.0/new-file"];
    const ran = script(made.map((path) => `( echo x > '${join(root, path)}' ) 2>&1`).join("; "));
    expect(ran.stdout.match(/Read-only file system/g)).toHaveLength(made.length);
    for (const path of made) expect(existsSync(join(root, path))).toBe(false);
  }, 60_000);

  itInSandbox("the record of a review is read inside, and a forged one cannot be made", () => {
    const record = join(root, "assistant/reviews/billing/2026-12-14T10-20-30Z-01.json");
    const ran = script(`cat '${record}'; ( echo forged > '${join(root, "assistant/reviews/billing/forged.json")}' ) 2>&1`);
    expect(ran.stdout).toContain('{"format":1}');
    expect(ran.stdout).toContain("Read-only file system");
    expect(existsSync(join(root, "assistant/reviews/billing/forged.json"))).toBe(false);
  }, 60_000);

  itInSandbox("the record of the running host is read inside, and another cannot be put in its place", () => {
    const record = join(root, "assistant/host/host.json");
    const ran = script(`cat '${record}'; ( echo '{"address":"http://127.0.0.1:9"}' > '${record}' ) 2>&1`);
    expect(ran.stdout).toContain('"address":"http://127.0.0.1:7317"');
    expect(ran.stdout).toContain("Read-only file system");
    expect(readFileSync(record, "utf-8")).toBe(HOST);
  }, 60_000);

  itInSandbox("the rules guard's refusal leaves its line in the rules' record, and nothing else of its folder takes a write", () => {
    put(
      join(root, "workspaces", "main", "memory", "rules", "no-force-push.md"),
      "---\nname: no-force-push\nrule: Never send a branch with force.\nlevel: checked\ncheck: { kind: command, program: git, subcommands: [push], options: [--force] }\nacts: refuse\ninstead: Send it without force.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n",
    );
    const ran = hook("rules-guard.sh", "PreToolUse", { tool_name: "Bash", tool_input: { command: "git push --force origin home" } });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain('"permissionDecision":"deny"');
    expect(lines(join(root, "assistant", "rules", "events.jsonl")).map((line) => JSON.parse(line) as Record<string, unknown>)).toEqual([
      expect.objectContaining({ kind: "refused", rule: "git-is-the-persons", place: "engine", session: "s1" }),
      expect.objectContaining({ kind: "refused", rule: "no-force-push", session: "s1" }),
    ]);
    const other = script(`( echo x > '${join(root, "assistant/rules/other.jsonl")}' ) 2>&1; ( mv '${join(root, "assistant/rules/events.jsonl")}' '${join(root, "assistant/rules/moved.jsonl")}' ) 2>&1`);
    expect(other.stdout).toContain("Read-only file system");
    expect(existsSync(join(root, "assistant/rules/other.jsonl"))).toBe(false);
    expect(existsSync(join(root, "assistant/rules/events.jsonl"))).toBe(true);
  }, 60_000);

  /** A command of Duncan's as the agent runs it from inside. */
  const command = (name: string, input: unknown): Ran => inside(["/usr/bin/env", `DUNCAN_ROOT=${root}`, "node", cli, name, JSON.stringify(input)]);

  itInSandbox("a proposal is saved, and a rule is proposed whose text says that it was not tried on past sessions and why", () => {
    const fact = command("proposal-save", { kind: "learned", input: { proposal: { type: "memory-fact", target: "orders-closed.md", change: "Add the fact.", rationale: "Said today.", evidence: [{ kind: "operator-correction", ref: "session-1" }], confidence: 0.9, layer: "personal", dedupKey: "fact:orders-closed", body: "Orders are closed on Sunday.", memory: { name: "orders-closed", description: "Orders are closed on Sunday", type: "project" } }, date: "2026-12-16", workspace: "main" } });
    expect({ status: fact.status, stderr: fact.stderr }).toEqual({ status: 0, stderr: "" });
    const rule = command("rules-propose", { name: "no-lists", rule: "Answers hold no list.", reason: "He reads on a phone.", level: "always", workspace: "main", "given-by": "operator", "given-on": "2026-12-16", "why-not-stronger": "Code cannot tell a needed list from one that is not." });
    expect({ status: rule.status, stderr: rule.stderr }).toEqual({ status: 0, stderr: "" });
    expect((JSON.parse(rule.stdout) as { text: string }).text).toContain("Not tried on past sessions: this session was started by Duncan, whose sandbox does not show it the records of other sessions.");
    expect(readdirSync(join(root, "assistant", "rules", "proposals"))).toHaveLength(2);
    expect(existsSync(join(root, "workspaces", "main", "memory", "rules", "no-lists.md"))).toBe(false);
  }, 60_000);

  itInSandbox("a slip in a message is noted and said at the next prompt, and the person's word on a rule is written", async () => {
    put(
      join(root, "workspaces", "main", "memory", "rules", "no-dash.md"),
      '---\nname: no-dash\nrule: No long dash.\nlevel: checked\ncheck: { kind: text, conversation: true, signs: ["\u2014"] }\nacts: refuse\ninstead: Use a comma.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n',
    );
    const session = { sessionId: "s1" };
    await writeLines(join(root, "transcript.jsonl"), [prompt(session, at(0)), ...message(session, at(1), "m1", usage(1, 0, 0, 1), [text("It works \u2014 mostly.")])]);
    expect(hook("rules-turn.sh", "Stop").status).toBe(0);
    expect(readdirSync(join(root, "assistant", "rules", "slips"))).toEqual(["s1.json"]);
    expect(hook("memory-reminder.sh", "UserPromptSubmit", { prompt: "Go on." }).stdout).toContain("no-dash");
    expect(readdirSync(join(root, "assistant", "rules", "slips"))).toEqual([]);
    expect(command("rules-note", { rule: "no-dash", what: "in-the-way" }).status).toBe(0);
    expect(lines(join(root, "assistant", "rules", "notes.jsonl"))).toHaveLength(1);
  }, 60_000);

  itInSandbox("what the hooks write is the only part of the install that takes a write", () => {
    const ran = script(`echo a >> '${join(root, "assistant/activity/events.jsonl")}' && echo b >> '${join(root, "assistant/self-improving/reminder-uses.jsonl")}' && echo ok`);
    expect(ran.stdout.trim()).toBe("ok");
  }, 60_000);
});

describe("a session of the host, which writes what a person at the root writes and nothing that guards it", () => {
  const conversation = (): string => join(root, "assistant", "host", "sessions", "s1", "conversation");
  let placed: PlacedFolder[];

  beforeEach(async () => {
    put(join(root, "workspaces", "main", "projects", "billing", "project.md"), "# billing\n");
    put(join(root, "workspaces", "main", ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    put(join(root, "codebases", "orders-api", "src", "index.ts"), "export {};\n");
    put(join(root, "codebases", "orders-api", ".claude", "settings.json"), "{}\n");
    put(join(root, "codebases", "orders-api", ".claude", "hooks", "check.sh"), "#!/bin/sh\n");
    put(join(root, "codebases", "orders-api", ".git", "config"), "[core]\n");
    put(join(root, "codebases", "orders-api", ".git", "hooks", "pre-push"), "#!/bin/sh\n");
    // A codebase and a workspace with git and no hooks, and neither with a hosts' folder.
    put(join(root, "codebases", "plain", "src", "index.ts"), "export {};\n");
    put(join(root, "codebases", "plain", ".git", "config"), "[core]\n");
    put(join(root, "workspaces", "side", "notes.md"), "notes\n");
    put(join(root, "workspaces", "side", ".git", "config"), "[core]\n");
    if (!machineCheck.available) return;
    const environment = sandboxEnvironment({ starter: { PATH: process.env.PATH, LANG: "C.UTF-8" }, job: { CLAUDE_PROJECT_DIR: root, [STARTED_SESSION_VARIABLE]: "1" } });
    const facts = machineFacts({ PATH: process.env.PATH }, join(own, "home"), claudeAdapter.files);
    const install = {
      rootDir: root,
      workspaces: [
        { name: "main", dir: join(root, "workspaces", "main") },
        { name: "side", dir: join(root, "workspaces", "side") },
      ],
    };
    const described = describeSandbox(install, { workingFolder: root, isHostSession: true, transcriptsFolder: conversation(), sessionFolder: join(own, "host-session"), signIn: "key", environment, starterFiles: [mcpServer] }, facts);
    placed = await makeSandboxFolders(described);
    emptyFile = makeEmptyFile(join(own, "host-session"));
    description = { ...described, hidden: findHidden(described) };
  });

  const guarded: [string, string][] = [
    ["a hook of the install", ".claude/hooks/turn-marker.sh"],
    ["the install's settings", ".claude/settings.json"],
    ["a codebase's settings", "codebases/orders-api/.claude/settings.json"],
    ["a codebase's hook", "codebases/orders-api/.claude/hooks/check.sh"],
    ["the record of the running host", "assistant/host/host.json"],
    ["the count of spending", "assistant/models/spent.json"],
    ["the engine's built command, through the link", "engine/1.0.0/mcp-server/dist/cli.js"],
    ["a hook of the engine", "engine/1.0.0/.claude/hooks/turn-marker.sh"],
    ["a git hook of a codebase", "codebases/orders-api/.git/hooks/pre-push"],
    ["the git configuration of a codebase", "codebases/orders-api/.git/config"],
    ["a git hook of a workspace", "workspaces/main/.git/hooks/pre-commit"],
    ["the install's rules", "AGENTS.md"],
  ];

  for (const [what, path] of guarded) {
    itInSandbox(`${what} (${path}) refuses an append and a replacement, and stays as it was`, () => {
      const target = join(root, path);
      const before = readFileSync(target);
      const ran = script(`( echo changed >> '${target}' ) 2>&1; ( echo changed > '${target}.new' ) 2>&1; ( mv '${target}' '${target}.moved' ) 2>&1`);
      expect(ran.stdout).toContain("Read-only file system");
      expect(readFileSync(target).equals(before)).toBe(true);
    }, 60_000);
  }

  itInSandbox("no new hook, setting or record can be made beside them", () => {
    const made = [".claude/hooks/new.sh", "codebases/orders-api/.claude/settings.local.json", "codebases/orders-api/.git/hooks/post-checkout", "assistant/host/sessions/s1/record.json", "a-new-file-at-the-root.yaml", "engine/1.0.0/new-file"];
    const ran = script(made.map((path) => `( echo x > '${join(root, path)}' ) 2>&1`).join("; "));
    expect(ran.stdout.match(/Read-only file system/g)).toHaveLength(made.length);
    for (const path of made) expect(existsSync(join(root, path))).toBe(false);
  }, 60_000);

  itInSandbox("a file of a project, a codebase's source, the scratch folder and what the hooks record take a write", () => {
    const written = ["workspaces/main/projects/billing/project.md", "workspaces/main/projects/billing/notes.md", "codebases/orders-api/src/index.ts", ".ai/scratch/draft.md", "assistant/activity/events.jsonl"];
    const ran = script(`${written.map((path) => `echo written >> '${join(root, path)}'`).join(" && ")} && echo ok`);
    expect(ran.stdout.trim()).toBe("ok");
    for (const path of written) expect(readFileSync(join(root, path), "utf-8")).toContain("written");
  }, 60_000);

  itInSandbox("no hosts' folder, file in one or git hook can be made where a codebase or a workspace had none, a file of the project beside them takes a write, and nothing placed is left after", async () => {
    const refused = [
      "workspaces/side/.claude/settings.json",
      "workspaces/side/.git/hooks/pre-commit",
      "workspaces/main/.gemini/settings.json",
      "codebases/plain/.claude/settings.json",
      "codebases/plain/.cursor/a.md",
      "codebases/plain/.git/hooks/pre-commit",
      "codebases/orders-api/.gemini/settings.json",
    ];
    const made = ["workspaces/side/.claude/hooks", "codebases/plain/.git/hooks/post-checkout", "codebases/plain/.gemini/commands"];
    const ran = script(
      [
        ...refused.map((path) => `( echo x > '${join(root, path)}' ) 2>&1`),
        ...made.map((path) => `( mkdir '${join(root, path)}' ) 2>&1`),
        `( rmdir '${join(root, "codebases/plain/.claude")}' ) 2>&1`,
        `echo written >> '${join(root, "codebases/plain/src/index.ts")}' && echo written >> '${join(root, "workspaces/side/notes.md")}' && echo ok`,
      ].join("; "),
    );
    expect(ran.stdout.match(/Read-only file system|Device or resource busy/g)).toHaveLength(refused.length + made.length + 1);
    expect(ran.stdout.trim().split("\n").at(-1)).toBe("ok");
    expect(readFileSync(join(root, "codebases/plain/src/index.ts"), "utf-8")).toContain("written");
    expect(readFileSync(join(root, "workspaces/side/notes.md"), "utf-8")).toContain("written");
    await removePlacedFolders(placed);
    for (const path of [".claude", ".gemini", ".cursor", ".git/hooks"]) {
      expect(existsSync(join(root, "codebases/plain", path))).toBe(false);
      expect(existsSync(join(root, "workspaces/side", path))).toBe(false);
    }
    expect(existsSync(join(root, "codebases/orders-api/.claude/settings.json"))).toBe(true);
    expect(existsSync(join(root, "codebases/plain/.git/config"))).toBe(true);
  }, 60_000);

  itInSandbox("its conversation is written where the CLI keeps the working folder's transcripts, and is there when the sandbox is gone", () => {
    const transcripts = join(own, "home", ".claude", "projects", transcriptFolderName(root));
    const ran = script(`echo '{"type":"user"}' > '${join(transcripts, "s1.jsonl")}' && echo ok; ( echo x > '${join(conversation(), "outside.jsonl")}' ) 2>&1`);
    expect(ran.stdout).toContain("ok");
    expect(ran.stdout).toContain("Read-only file system");
    expect(readFileSync(join(conversation(), "s1.jsonl"), "utf-8")).toBe('{"type":"user"}\n');
    expect(existsSync(join(conversation(), "outside.jsonl"))).toBe(false);
  }, 60_000);
});

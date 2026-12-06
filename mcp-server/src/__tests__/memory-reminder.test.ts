import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_REMINDERS, REMINDER_USE_LOG, REPEAT_AFTER_MS, runMemoryReminder } from "../memory/reminder.js";

/** Reminders at the moment a rule applies, against fixture roots, and through the real hook script. */

const repoRoot = join(__dirname, "..", "..", "..");
const hook = join(repoRoot, ".claude", "hooks", "memory-reminder.sh");
const entryBuilt = existsSync(join(__dirname, "..", "..", "dist", "memory", "reminder.js"));

let root: string;
let stateDir: string;
const NOW = 1_800_000_000_000;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "memory-reminder-"));
  stateDir = await mkdtemp(join(tmpdir(), "memory-reminder-state-"));
  await mkdir(join(root, "workspaces", "work", "memory"), { recursive: true });
  await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n", "utf-8");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function topic(rule: string, commands: string[], prompts: string[]): string {
  return [
    "---",
    "name: a-topic",
    "description: a topic",
    "metadata:",
    "  type: feedback",
    `  rule: ${JSON.stringify(rule)}`,
    "  triggers:",
    `    commands: ${JSON.stringify(commands)}`,
    `    prompts: ${JSON.stringify(prompts)}`,
    "---",
    "",
    "The body.",
    "",
  ].join("\n");
}

async function memory(name: string, text: string): Promise<void> {
  await writeFile(join(root, "workspaces", "work", "memory", name), text, "utf-8");
}

function prompt(text: string, session = "s1"): string {
  return JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: session, prompt: text });
}

function shell(command: string, session = "s1"): string {
  return JSON.stringify({ hook_event_name: "PreToolUse", session_id: session, tool_name: "Bash", tool_input: { command } });
}

function run(raw: string, now = NOW): string {
  return runMemoryReminder(raw, { root, now, stateDir });
}

const COMMIT_RULE = "Commit messages: one short line per repo, no body.";

describe("what fires", () => {
  beforeEach(async () => {
    await memory("topic_commits.md", topic(COMMIT_RULE, ["\\bgit commit\\b"], ["commit", "commits"]));
  });

  it("says the rule when a prompt has the word, as host JSON", () => {
    const parsed = JSON.parse(run(prompt("give me the commit messages")));
    expect(parsed.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(parsed.hookSpecificOutput.additionalContext).toContain(COMMIT_RULE);
    expect(parsed.hookSpecificOutput.additionalContext).toContain("workspaces/work/memory/topic_commits.md");
  });

  it("matches a prompt word in any case, and whole words only", () => {
    expect(run(prompt("COMMIT this", "a"))).not.toBe("");
    expect(run(prompt("the committee met", "b"))).toBe("");
  });

  it("says the rule when a shell command matches, and only then", () => {
    const parsed = JSON.parse(run(shell('git commit -m "x"', "c")));
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(run(shell("git log --oneline", "d"))).toBe("");
  });

  it("never decides whether a command runs", () => {
    expect(run(shell("git commit -m x", "e"))).not.toContain("permissionDecision");
  });

  it("ignores other tools and other events", () => {
    expect(run(JSON.stringify({ hook_event_name: "PreToolUse", session_id: "f", tool_name: "Write", tool_input: { command: "git commit" } }))).toBe("");
    expect(run(JSON.stringify({ hook_event_name: "Stop", session_id: "f", prompt: "commit" }))).toBe("");
  });
});

describe("how often", () => {
  beforeEach(async () => {
    await memory("topic_commits.md", topic(COMMIT_RULE, [], ["commit"]));
  });

  it("says a rule once, again after the repeat time, and separately per session", () => {
    expect(run(prompt("commit"))).not.toBe("");
    expect(run(prompt("commit"), NOW + 60_000)).toBe("");
    expect(run(prompt("commit", "other"), NOW + 60_000)).not.toBe("");
    expect(run(prompt("commit"), NOW + REPEAT_AFTER_MS)).not.toBe("");
  });

  it("logs each saying for the use counts, and leaves the memory file alone", async () => {
    const path = join(root, "workspaces", "work", "memory", "topic_commits.md");
    const before = readFileSync(path, "utf-8");
    run(prompt("commit"));
    const logged = JSON.parse(readFileSync(join(root, REMINDER_USE_LOG), "utf-8").trim());
    expect(logged).toEqual({ date: "2027-01-15", path: "workspaces/work/memory/topic_commits.md", event: "UserPromptSubmit" });
    expect(readFileSync(path, "utf-8")).toBe(before);
  });

  it("holds to the limits on one event", async () => {
    for (const n of [1, 2, 3, 4, 5]) await memory(`topic_${n}.md`, topic(`Rule ${n}.`, [], ["deploy"]));
    const context = JSON.parse(run(prompt("deploy"))).hookSpecificOutput.additionalContext as string;
    expect(context.split("\n").length - 1).toBe(MAX_REMINDERS);
    const long = "x".repeat(500);
    await memory("topic_1.md", topic(long, [], ["ship"]));
    await memory("topic_2.md", topic(long, [], ["ship"]));
    const shipped = JSON.parse(run(prompt("ship", "g"))).hookSpecificOutput.additionalContext as string;
    expect(shipped.split(long).length - 1).toBe(1);
  });
});

describe("what it survives", () => {
  it("is silent on input it cannot parse", () => {
    expect(run("not json")).toBe("");
    expect(run("")).toBe("");
  });

  it("skips a broken memory and still says the others", async () => {
    await memory("topic_bad.md", "---\nmetadata: [unclosed\n---\n");
    await memory("topic_badregex.md", topic("Bad pattern.", ["("], []));
    await memory("topic_good.md", topic("Good rule.", [], ["deploy"]));
    expect(run(prompt("deploy"))).toContain("Good rule.");
  });

  it("is silent with no memory folder, no triggers, or an unreadable instance", async () => {
    expect(run(prompt("deploy"))).toBe("");
    await memory("feedback_plain.md", "---\nname: plain\ndescription: no triggers\nmetadata:\n  type: feedback\n---\n\nBody.\n");
    expect(run(prompt("deploy"))).toBe("");
    await writeFile(join(root, "instance.yaml"), "workspaces: [unclosed", "utf-8");
    expect(() => run(prompt("deploy"))).not.toThrow();
  });

  it("does not read files outside the root through instance.yaml", async () => {
    await writeFile(join(root, "instance.yaml"), "workspaces:\n  - name: evil\n    path: ../elsewhere\n", "utf-8");
    expect(run(prompt("deploy"))).toBe("");
  });

  it("reads the legacy memory folder when there is no instance", async () => {
    await rm(join(root, "instance.yaml"));
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "topic_a.md"), topic("Legacy rule.", [], ["deploy"]), "utf-8");
    expect(run(prompt("deploy"))).toContain("Legacy rule.");
  });
});

describe("the hook script", () => {
  it("is valid bash", () => {
    execFileSync("bash", ["-n", hook]);
  });

  it("is registered on prompts and before every Bash call", () => {
    const settings = JSON.parse(readFileSync(join(repoRoot, ".claude", "settings.json"), "utf-8")) as {
      hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
    };
    const registered = (event: string) => settings.hooks[event].filter((group) => group.hooks.some((entry) => entry.command.includes("memory-reminder.sh")));
    expect(registered("UserPromptSubmit")).toHaveLength(1);
    expect(registered("PreToolUse").map((group) => group.matcher)).toEqual(["Bash"]);
  });

  it("exits zero with nothing to say when the root has no entry", () => {
    const out = execFileSync("bash", [hook], { input: prompt("deploy"), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    expect(out).toBe("");
  });

  (entryBuilt ? it : it.skip)("runs end to end through the checked-in entry", async () => {
    await memory("topic_commits.md", topic(COMMIT_RULE, [], ["commit"]));
    await mkdir(join(root, "mcp-server", "dist-hooks"), { recursive: true });
    const target = join(__dirname, "..", "..", "dist-hooks", "memory-reminder.mjs");
    const session = `hook-test-${process.pid}`;
    const out = execFileSync("node", [target], { input: prompt("commit", session), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    expect(out).toContain(COMMIT_RULE);
    await rm(join(tmpdir(), `duncan-reminders-${session}.json`), { force: true });
  });
});

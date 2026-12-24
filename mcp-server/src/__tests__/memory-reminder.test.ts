import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { REMINDER_USE_LOG, REPEAT_AFTER_MS, runMemoryReminder } from "../memory/reminder.js";
import { HOOK_TEXT_LIMIT } from "../rules/moments.js";
import { keepSlips } from "../rules/slips.js";
import { HOST_SETTINGS_TEMPLATE, renderHostSettings } from "../self-improving/host-settings.js";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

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

  it("says nothing before a shell step, where the rules guard says what applies", () => {
    expect(run(shell('git commit -m "x"', "c"))).toBe("");
  });

  it("says a rule of each form at the prompt: a memory file of today and a rule of the level moment", async () => {
    await mkdir(join(root, "workspaces", "work", "memory", "rules"), { recursive: true });
    await writeFile(
      join(root, "workspaces", "work", "memory", "rules", "commit-words.md"),
      "---\nname: commit-words\nrule: Say which repository each commit message is for.\nlevel: moment\nwhen: { prompts: [commit] }\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n",
      "utf-8",
    );
    const said = JSON.parse(run(prompt("write the commit messages", "e"))).hookSpecificOutput.additionalContext as string;
    expect(said).toContain(`- ${COMMIT_RULE} (workspaces/work/memory/topic_commits.md)`);
    expect(said).toContain("- Say which repository each commit message is for. (workspaces/work/memory/rules/commit-words.md)");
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

  it("says a rule once in a conversation, again after a compaction, and separately per session", () => {
    const start = (source: string, session = "s1"): string => JSON.stringify({ hook_event_name: "SessionStart", session_id: session, source });
    expect(run(prompt("commit"))).not.toBe("");
    expect(run(prompt("commit"), NOW + 60_000)).toBe("");
    expect(run(prompt("commit", "other"), NOW + 60_000)).not.toBe("");
    expect(run(prompt("commit"), NOW + REPEAT_AFTER_MS)).toBe("");
    expect(run(start("startup"))).toBe("");
    expect(run(prompt("commit"), NOW + REPEAT_AFTER_MS)).toBe("");
    expect(run(start("compact"))).toBe("");
    expect(run(prompt("commit"), NOW + REPEAT_AFTER_MS)).not.toBe("");
    expect(run(prompt("commit", "other"), NOW + REPEAT_AFTER_MS)).toBe("");
  });

  it("says a rule again only after a time where the host names no conversation", () => {
    expect(run(prompt("commit", ""))).not.toBe("");
    expect(run(prompt("commit", ""), NOW + 60_000)).toBe("");
    expect(run(prompt("commit", ""), NOW + REPEAT_AFTER_MS)).not.toBe("");
  });

  it("logs each saying for the use counts, and leaves the memory file alone", async () => {
    const path = join(root, "workspaces", "work", "memory", "topic_commits.md");
    const before = readFileSync(path, "utf-8");
    run(prompt("commit"));
    const logged = JSON.parse(readFileSync(join(root, REMINDER_USE_LOG), "utf-8").trim());
    expect(logged).toEqual({ date: "2027-01-15", path: "workspaces/work/memory/topic_commits.md", event: "UserPromptSubmit" });
    expect(readFileSync(path, "utf-8")).toBe(before);
  });

  it("says every rule that applies, whole while they fit a hook's text and by name and file past it", async () => {
    for (const number of [1, 2, 3, 4, 5]) await memory(`topic_${number}.md`, topic(`Rule ${number}.`, [], ["deploy"]));
    const context = JSON.parse(run(prompt("deploy"))).hookSpecificOutput.additionalContext as string;
    for (const number of [1, 2, 3, 4, 5]) expect(context).toContain(`- Rule ${number}. (workspaces/work/memory/topic_${number}.md)`);
    const long = "x".repeat(500);
    for (const number of Array.from({ length: 30 }, (_value, index) => index)) await memory(`topic_long_${String(number).padStart(2, "0")}.md`, topic(`${long} ${number}`, [], ["ship"]));
    const shipped = JSON.parse(run(prompt("ship", "g"))).hookSpecificOutput.additionalContext as string;
    expect(shipped.length).toBeLessThanOrEqual(HOOK_TEXT_LIMIT);
    expect(shipped).toContain("More rules apply here than fit in this message; read each file before you go on:");
    for (const number of Array.from({ length: 30 }, (_value, index) => index)) expect(shipped).toContain(`topic_long_${String(number).padStart(2, "0")}.md`);
  });
});

describe("a slip of the last message", () => {
  it("is given to the agent at the next prompt, before the rules the prompt calls", async () => {
    await memory("topic_commits.md", topic(COMMIT_RULE, [], ["commit"]));
    keepSlips(root, "s1", "2026-12-16T10:00:00Z", [{ rule: "plain-messages", place: "work", line: "A message holds no dash of that kind.", found: [{ shown: "the sign —", times: 1 }] }]);
    const said = (JSON.parse(run(prompt("commit it"), Date.now())) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    expect(said.indexOf("the sign — once")).toBeGreaterThan(0);
    expect(said.indexOf(COMMIT_RULE)).toBeGreaterThan(said.indexOf("the sign — once"));
    expect(run(prompt("go on"), Date.now())).toBe("");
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

  it("is registered on prompts only, in the shipped settings and the tree's own", () => {
    for (const file of [join(repoRoot, "mcp-server", "templates", "product", "settings.json"), join(repoRoot, ".claude", "settings.json")]) {
      const settings = JSON.parse(readFileSync(file, "utf-8")) as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> };
      const registered = (event: string) => settings.hooks[event].filter((group) => group.hooks.some((entry) => entry.command.includes("memory-reminder.sh")));
      expect(registered("UserPromptSubmit")).toHaveLength(1);
      expect(registered("PreToolUse")).toEqual([]);
    }
  });

  (hasBuild ? it : it.skip)("says nothing twice for one step: every hook a fresh install runs before a shell step, a read and an edit, each rule once", async () => {
    const hooksRoot = await mkdtemp(join(tmpdir(), "memory-reminder-hooks-"));
    const temporary = await mkdtemp(join(tmpdir(), "memory-reminder-hooks-state-"));
    installEngineFolder(hooksRoot);
    const memoryFolder = join(hooksRoot, "workspaces", "work", "memory");
    mkdirSync(join(memoryFolder, "rules"), { recursive: true });
    writeFileSync(join(hooksRoot, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n");
    writeFileSync(join(memoryFolder, "topic_history.md"), topic("Read the history before you change it.", ["\\bgit log\\b"], []));
    const moment = (name: string, line: string, when: string): void =>
      writeFileSync(join(memoryFolder, "rules", `${name}.md`), `---\nname: ${name}\nrule: ${line}\nlevel: moment\nwhen: ${when}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);
    moment("log-short", "Keep the log short.", "{ commands: [git log] }");
    moment("styles-read", "Styles use the tokens.", '{ reads: ["*.scss"], changes: ["*.scss"] }');
    const engineDir = join(hooksRoot, "engine", "1.0.0");
    const settings = JSON.parse(renderHostSettings(readFileSync(join(repoRoot, HOST_SETTINGS_TEMPLATE), "utf-8"), hooksRoot, engineDir)) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };
    const sayings = (tool: string, toolInput: Record<string, unknown>, session = "s9"): string[] => {
      const commands = settings.hooks.PreToolUse.filter((group) => new RegExp(`^(${group.matcher})$`).test(tool)).flatMap((group) => group.hooks.map((entry) => entry.command));
      const input = JSON.stringify({ session_id: session, cwd: hooksRoot, hook_event_name: "PreToolUse", tool_name: tool, tool_input: toolInput });
      return commands.flatMap((command) => {
        const ran = spawnSync("bash", ["-c", command], { input, encoding: "utf-8", cwd: hooksRoot, env: { ...process.env, CLAUDE_PROJECT_DIR: hooksRoot, TMPDIR: temporary } });
        const said = ran.stdout.trim() === "" ? undefined : (JSON.parse(ran.stdout) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput?.additionalContext;
        return said === undefined ? [] : [said];
      });
    };
    const count = (texts: string[], line: string): number => texts.join("\n").split(line).length - 1;
    const shellSaid = sayings("Bash", { command: "git log --oneline", description: "History" });
    expect(count(shellSaid, "Read the history before you change it.")).toBe(1);
    expect(count(shellSaid, "Keep the log short.")).toBe(1);
    expect(count(sayings("Read", { file_path: join(hooksRoot, "codebases", "orders-api", "theme.scss") }), "Styles use the tokens.")).toBe(1);
    expect(count(sayings("Edit", { file_path: join(hooksRoot, "codebases", "orders-api", "page.scss"), old_string: "a", new_string: "b" }, "s10"), "Styles use the tokens.")).toBe(1);
    await rm(hooksRoot, { recursive: true, force: true });
    await rm(temporary, { recursive: true, force: true });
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

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { CONTEXT_BUDGET_STATE_PATH, readSensorState } from "../governor/claude-sensor";
import { at, bash, message, prompt, sessionPath, usage, writeLines } from "./helpers/claude-transcript";

/**
 * The entry and the wrapper, driven the way the harness drives them. The entry is copied into a
 * scratch install whose dist/ holds two one-line shims onto the TypeScript sources, run under the
 * tsx loader — so the test exercises the checked-in entry against the code as it stands, built or
 * not, and an install without those shims is the unbuilt clone.
 */

const mcpRoot = join(__dirname, "..", "..");
const repoRoot = join(mcpRoot, "..");
const entrySource = join(mcpRoot, "dist-hooks", "context-budget.mjs");
const wrapper = join(repoRoot, ".claude", "hooks", "context-budget.sh");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "context-budget-hook-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A scratch install with the entry; `built` adds the dist shims. Returns the entry's path. */
function install(built: boolean): string {
  const hooks = join(root, "mcp-server", "dist-hooks");
  mkdirSync(hooks, { recursive: true });
  const entry = join(hooks, "context-budget.mjs");
  copyFileSync(entrySource, entry);
  if (built) {
    const dist = join(root, "mcp-server", "dist");
    mkdirSync(join(dist, "governor"), { recursive: true });
    writeFileSync(join(dist, "config.js"), `export * from ${JSON.stringify(join(mcpRoot, "src", "config.ts"))};\n`);
    writeFileSync(
      join(dist, "governor", "claude-sensor.js"),
      `export * from ${JSON.stringify(join(mcpRoot, "src", "governor", "claude-sensor.ts"))};\n`,
    );
  }
  return entry;
}

async function transcript(context: number): Promise<string> {
  const anchors = { sessionId: "s-1" };
  return writeLines(sessionPath(root, "transcripts", "s-1"), [
    prompt(anchors, at(0)),
    ...message(anchors, at(1), "m-1", usage(5, 1_000, context - 1_005, 80), [bash("t-1", "ls")]),
  ]);
}

const harnessInput = (transcriptPath: string): string =>
  JSON.stringify({
    session_id: "s-1",
    transcript_path: transcriptPath,
    cwd: root,
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: "ls" },
    tool_response: { stdout: "" },
  });

/**
 * Run the entry with the warning on unless told otherwise; execFileSync throws on a non-zero exit,
 * so a returned string is an exit zero. The shim loads the real config, so the cap is pinned against
 * an instance's own config.json.
 */
function runEntry(entry: string, input: string, cap = 300_000, warning: string | null = "on"): string {
  const env: NodeJS.ProcessEnv = { ...process.env, AI_CONTEXT_SOFT_CAP: String(cap), CLAUDE_PROJECT_DIR: root, NODE_OPTIONS: "" };
  delete env.AI_CONTEXT_BUDGET_WARNING;
  if (warning !== null) env.AI_CONTEXT_BUDGET_WARNING = warning;
  return execFileSync("node", ["--import", tsxLoader, entry], { input, encoding: "utf-8", cwd: tmpdir(), env });
}

describe("the entry script", () => {
  it("above the cap prints the host JSON and exits zero", async () => {
    const entry = install(true);
    const output = runEntry(entry, harnessInput(await transcript(312_000)));

    const parsed = JSON.parse(output) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(parsed.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("312k, past the 300k soft cap");
    const state = await readSensorState(join(root, CONTEXT_BUDGET_STATE_PATH));
    expect(state.sessions["s-1"]?.step).toBe(300_000);
  });

  it("with the warning left at its default prints nothing, even above the cap", async () => {
    const entry = install(true);
    expect(runEntry(entry, harnessInput(await transcript(312_000)), undefined, null)).toBe("");
  });

  it("below the cap prints nothing", async () => {
    const entry = install(true);
    expect(runEntry(entry, harnessInput(await transcript(120_000)))).toBe("");
  });

  it("takes the cap from AI_CONTEXT_SOFT_CAP for one session", async () => {
    const entry = install(true);
    const output = runEntry(entry, harnessInput(await transcript(120_000)), 100_000);
    expect(output).toContain("120k, past the 100k soft cap");
  });

  it("prints nothing for stdin that is not JSON", () => {
    const entry = install(true);
    expect(runEntry(entry, "not json")).toBe("");
  });

  it("with no dist present exits zero silently", async () => {
    const entry = install(false);
    expect(runEntry(entry, harnessInput(await transcript(312_000)))).toBe("");
  });

  it("is a thin wrapper over the tested module", () => {
    const source = readFileSync(entrySource, "utf-8");
    expect(source).toContain('await import("../dist/governor/claude-sensor.js")');
    expect(source).toContain('await import("../dist/config.js")');
    expect(source).toContain("config.contextSoftCap");
    expect(source).toContain("config.contextBudgetWarning");
    expect(source).toContain("CLAUDE_PROJECT_DIR");
    expect(source).toContain("process.exit(0)");
    expect(source).not.toMatch(/decideBudget|warningLine|readLatestContext/);
  });
});

describe("the shell wrapper", () => {
  const runWrapper = (projectDir: string, input: string): string =>
    execFileSync("bash", [wrapper], {
      input,
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
    });

  it("is valid bash and calls the entry", () => {
    execFileSync("bash", ["-n", wrapper]);
    const source = readFileSync(wrapper, "utf-8");
    expect(source).toContain("mcp-server/dist-hooks/context-budget.mjs");
    expect(source).toContain("CLAUDE_PROJECT_DIR");
  });

  it("exits zero silently where there is no entry", async () => {
    expect(runWrapper(root, harnessInput(await transcript(312_000)))).toBe("");
  });

  it("exits zero silently on an unbuilt install", async () => {
    install(false);
    expect(runWrapper(root, harnessInput(await transcript(312_000)))).toBe("");
  });
});

describe("the registration", () => {
  // BASH_ENV is cleared: an operator's BASH_ENV (nvm, say) is sourced by every non-interactive
  // bash, which cost each hook about a second; the hooks need nothing from it.
  const command = (script: string, argument = ""): string =>
    `BASH_ENV= bash "\${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/${script}"${argument === "" ? "" : ` ${argument}`}`;

  function hooks(): Record<string, { matcher?: string; hooks: Record<string, unknown>[] }[]> {
    return JSON.parse(readFileSync(join(repoRoot, ".claude", "settings.json"), "utf-8")).hooks;
  }

  it("registers the wrapper under PostToolUse for every tool, with a short timeout", () => {
    const budget = (hooks().PostToolUse as { hooks: { command: string }[] }[]).filter((group) => group.hooks.some((entry) => entry.command.includes("context-budget.sh")));
    expect(budget).toEqual([{ hooks: [{ type: "command", command: command("context-budget.sh"), timeout: 5 }] }]);
  });

  it("leaves every other hook registered as it was", () => {
    const registered = hooks();
    expect(Object.keys(registered).sort()).toEqual(["PostToolUse", "PreToolUse", "SessionStart", "Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
    expect(registered.SessionStart).toEqual([
      {
        hooks: [
          { type: "command", command: command("load-memory.sh") },
          { type: "command", command: command("refresh-graph.sh"), timeout: 10 },
        ],
      },
    ]);
    expect(registered.UserPromptSubmit).toEqual([
      {
        hooks: [
          { type: "command", command: command("recall-graph.sh"), timeout: 15 },
          { type: "command", command: command("turn-marker.sh", "start"), timeout: 5 },
          { type: "command", command: command("memory-reminder.sh"), timeout: 5 },
        ],
      },
    ]);
    expect(registered.Stop).toEqual([
      {
        hooks: [
          { type: "command", command: command("turn-marker.sh", "end"), timeout: 5 },
          { type: "command", command: command("send-back.sh"), timeout: 420 },
          { type: "command", command: command("rules-turn.sh"), timeout: 5 },
        ],
      },
    ]);
  });

  it("keeps the sensor state out of git", () => {
    const ignore = readFileSync(join(repoRoot, ".gitignore"), "utf-8").split("\n");
    expect(CONTEXT_BUDGET_STATE_PATH.startsWith("assistant/activity/")).toBe(true);
    expect(ignore).toContain("/assistant/activity/");
  });
});

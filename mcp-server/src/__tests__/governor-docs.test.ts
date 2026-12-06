import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The governor's handoff is documented where an agent looks it up: agent-rules' clean-context
 * section names checkpoint and resume, the context-budget line and the soft-cap implementer budget,
 * the catchup playbook resumes before anything else, and TOOLS.md documents both commands, the
 * update-status handoff line, claim-task's notes path and the context-budget hook.
 */

const repo = join(__dirname, "..", "..", "..");
const rules = readFileSync(join(repo, "domains", "it", "agent-rules.md"), "utf-8");
const catchup = readFileSync(join(repo, "domains", "it", "playbooks", "catchup", "SKILL.md"), "utf-8");
const tools = readFileSync(join(repo, "mcp-server", "TOOLS.md"), "utf-8");

const sectionOf = (text: string, heading: string): string => {
  const start = text.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = text.slice(start + heading.length).search(/\n#{2,3} /);
  return text.slice(start, next === -1 ? undefined : start + heading.length + next);
};

describe("agent-rules § Clean-context plan execution", () => {
  const section = sectionOf(rules, "### Clean-context plan execution");

  it("says checkpoint writes the notes file and the agent keeps to its own part", () => {
    expect(section).toContain("written by `checkpoint`");
    expect(section).toContain("never edit it");
  });

  it("hands off with checkpoint handoff, and the fresh session starts with resume", () => {
    expect(section).toContain("`checkpoint` with `handoff: true`");
    expect(section).toContain("`resumePrompt`");
    expect(section).toMatch(/first call is the `resume`/);
  });

  it("puts the implementer budget at the soft cap, handing off the same way", () => {
    const budget = section.slice(section.indexOf("**Implementer context budget"));
    const rule = budget.slice(0, budget.indexOf("\n"));
    expect(rule).toContain("**soft cap**");
    expect(rule).toContain("`contextSoftCap`, default 300k");
    expect(rule).toContain("`checkpoint` with `handoff: true` and stops");
    expect(rule).not.toMatch(/250k|400k|500k|plus 100k/);
  });

  it("says the host may inject a context-budget line, followed like a phase boundary", () => {
    const line = section.slice(section.indexOf("**The context-budget line**"));
    const rule = line.slice(0, line.indexOf("\n"));
    expect(rule).toContain("soft cap");
    expect(rule).toContain("PostToolUse");
    expect(rule).toContain("as a reset");
    expect(rule).toContain("`checkpoint` with `handoff: true`");
    expect(rule).toContain("`resumePrompt`");
  });
});

describe("the catchup playbook", () => {
  it("runs resume first on an active milestone with a notes file and reports its next action", () => {
    const resume = catchup.indexOf("### 0. Resume First");
    expect(resume).toBeGreaterThanOrEqual(0);
    expect(resume).toBeLessThan(catchup.indexOf("### 1. Determine Timeframe"));
    const step = sectionOf(catchup, "### 0. Resume First");
    expect(step).toContain("node mcp-server/dist/cli.js resume");
    expect(step).toContain("`nextAction`");
    expect(step).toContain("`notesBehind`");
  });
});

describe("TOOLS.md", () => {
  it("documents checkpoint: its fields, both parts of the notes file and the handoff outputs", () => {
    const section = sectionOf(tools, "## checkpoint");
    for (const word of ["`project`", "`milestone`", "`handoff`", "`notesPath`", "`changed`", "`handoffId`", "`resumePrompt`"]) {
      expect(section).toContain(word);
    }
    expect(section).toContain("byte-identical");
    expect(section).toContain("kept verbatim");
    expect(section).toContain("`session-handoff`");
  });

  it("documents resume: its outputs, an unknown handoff and notesBehind", () => {
    const section = sectionOf(tools, "## resume");
    for (const word of ["`notesPath`", "`nextAction`", "`inProgress`", "`handoff`", "`notesBehind`", "`session-resumed`"]) {
      expect(section).toContain(word);
    }
    expect(section).toContain("`found: false`, not an error");
  });

  it("documents the update-status handoff line and the claim-task notes path", () => {
    const update = sectionOf(tools, "## update-status");
    expect(update).toContain("**The phase-boundary handoff.**");
    expect(update).toContain("`handoff`");
    expect(update).toContain("`checkpoint` with `handoff: true`");
    expect(sectionOf(tools, "## claim-task")).toContain("`notesPath`");
  });

  it("documents the status line: its wrapper, entry, fields and fallback", () => {
    const section = sectionOf(tools, "## The status line");
    for (const word of [".claude/hooks/statusline.sh", "mcp-server/dist-hooks/statusline.mjs", "`statusLine`", "`contextSoftCap`", "`NO_COLOR`", "`ctx ?`"]) {
      expect(section).toContain(word);
    }
  });

  it("documents the warning setting: off by default, subagents or on, and its environment override", () => {
    const section = sectionOf(tools, "## The context-budget hook");
    for (const word of ["`contextBudgetWarning`", '`"off"` (the default', '`"subagents"`', '`"on"`', "`AI_CONTEXT_BUDGET_WARNING`", "`agent_id`"]) {
      expect(section).toContain(word);
    }
  });

  it("documents the context-budget hook, the soft-cap setting and its environment override", () => {
    const section = sectionOf(tools, "## The context-budget hook");
    for (const word of [
      ".claude/hooks/context-budget.sh",
      "mcp-server/dist-hooks/context-budget.mjs",
      "PostToolUse",
      "`contextSoftCap`",
      "**300000**",
      "`AI_CONTEXT_SOFT_CAP`",
      "every further 100k",
      "assistant/activity/context-budget.json",
      "`resumePrompt`",
    ]) {
      expect(section).toContain(word);
    }
    expect(section).toContain("prints nothing and exits zero");
  });
});

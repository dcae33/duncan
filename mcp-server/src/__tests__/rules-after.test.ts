import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AFTER_FOLDER, LOOK_LIMIT_BYTES, noteBefore, runAfterLook } from "../rules/after";
import { runRulesGuard } from "../rules/decide";
import { readEvents } from "../rules/events";
import { loadRules } from "../rules/load";

/** A text a script writes, looked at once the step is done. */

const NOW = Date.parse("2026-12-16T10:00:00Z");
const RULE = [
  "---",
  "name: plain-notes",
  "rule: The notes hold no dash of that kind and no stock words.",
  "level: checked",
  'check: { kind: text, files: ["*.md"], signs: ["—"], words: [leverage] }',
  "acts: refuse",
  "instead: Use a comma or a period, and a plain word.",
  "given-by: operator",
  "given-on: 2026-12-16",
  "---",
  "",
  "Why.",
  "",
].join("\n");

let root: string;
let stateDir: string;
let step = 0;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-after-"));
  stateDir = mkdtempSync(join(tmpdir(), "rules-after-state-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
  writeFileSync(join(root, "workspaces", "home", "memory", "rules", "plain-notes.md"), RULE);
  // A script of the agent's own: writes its second argument into the file its first names, or into one it does not name.
  writeFileSync(join(root, "write.mjs"), 'import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2] === "--hidden" ? "hidden.md" : process.argv[2], process.argv[3] ?? "");\n');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

/** One shell step as the host takes it: the guard before, the line run, the look after. */
function shellStep(command: string, options: { agent?: string; at?: number } = {}): { before: string; after: string; id: string } {
  const id = `toolu_${++step}`;
  const at = options.at ?? NOW;
  const input = { session_id: "session-1", cwd: root, hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id, ...(options.agent === undefined ? {} : { agent_id: options.agent }) };
  const before = runRulesGuard(JSON.stringify(input), { rootDir: root, engineDir: join(root, "engine"), now: at, stateDir });
  spawnSync("bash", ["-c", command], { cwd: root, encoding: "utf-8" });
  const after = runAfterLook(JSON.stringify({ ...input, hook_event_name: "PostToolUse", tool_response: {} }), root, at + 1000);
  return { before, after, id };
}

const told = (output: string): string => (JSON.parse(output) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } }).hookSpecificOutput.additionalContext;
const kinds = (): string[] => readEvents(root).events.map((event) => `${event.kind} ${event.rule}`);
const notes = (): string[] => {
  try {
    return readdirSync(join(root, AFTER_FOLDER));
  } catch {
    return [];
  }
};

describe("a script that writes into a file the line names", () => {
  it("is told once, with the rule, the sign and the file, and the breach is recorded; the step is not undone", () => {
    const { before, after, id } = shellStep("node write.mjs notes.md 'Billing — orders'");
    expect(before).toBe("");
    expect(JSON.parse(after).hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(told(after)).toContain('the sign — in notes.md, 1 more time than before, breaks the rule "plain-notes": The notes hold no dash of that kind and no stock words. Instead: Use a comma or a period, and a plain word.');
    expect(readFileSync(join(root, "notes.md"), "utf-8")).toBe("Billing — orders");
    expect(kinds()).toEqual(["cannot-judge plain-notes", "broken plain-notes"]);
    expect(runAfterLook(JSON.stringify({ tool_use_id: id }), root, NOW + 2000)).toBe("");
    expect(notes()).toEqual([]);
  });

  it("tells a word as well as a sign, in a subagent the same", () => {
    const { after } = shellStep("node write.mjs notes.md 'We leverage the orders.'", { agent: "agent-7" });
    expect(told(after)).toContain('"leverage" in notes.md');
    expect(readEvents(root).events.find((event) => event.kind === "broken")).toEqual(expect.objectContaining({ rule: "plain-notes", step: "Bash", session: "session-1", agent: "agent-7" }));
  });

  it("is silent for a clean text, and leaves no note behind", () => {
    expect(shellStep("node write.mjs notes.md 'Billing, orders.'").after).toBe("");
    expect(kinds()).toEqual(["cannot-judge plain-notes"]);
    expect(notes()).toEqual([]);
  });

  it("counts a sign that stood there before, and tells only one that was added", () => {
    writeFileSync(join(root, "notes.md"), "Old — line.\n");
    expect(shellStep("node write.mjs notes.md 'Old — line. New line.'").after).toBe("");
    const added = shellStep("node write.mjs notes.md 'Old — line. New — line.'").after;
    expect(told(added)).toContain("1 more time than before");
  });

  it("does not look for a file the line does not name", () => {
    expect(shellStep("node write.mjs --hidden 'Billing — orders'").after).toBe("");
    expect(readFileSync(join(root, "hidden.md"), "utf-8")).toContain("—");
    expect(notes()).toEqual([]);
  });

  it("records a file too large to read in the time a hook has as not judged, and says nothing", () => {
    writeFileSync(join(root, "big.md"), "x".repeat(LOOK_LIMIT_BYTES + 1));
    expect(shellStep("node write.mjs big.md 'Billing — orders'").after).toBe("");
    expect(kinds()).toEqual(["cannot-judge plain-notes", "cannot-judge plain-notes"]);
  });
});

describe("the note of a step", () => {
  const rules = () => loadRules({ rootDir: root, engineDir: join(root, "engine") }).rules;

  it("of a step that never ended is cleared by the next step of the same listener, and one of a step still running is kept", () => {
    const shell = (toolUseId: string, at: number, session = "session-1") => noteBefore({ command: "node write.mjs notes.md x", cwd: root, session, toolUseId }, rules(), { rootDir: root, now: at });
    shell("toolu_never_ended", NOW - 11 * 60 * 1000);
    shell("toolu_other_session", NOW - 11 * 60 * 1000, "session-2");
    shell("toolu_running", NOW - 60 * 1000);
    expect(notes().sort()).toEqual(["toolu_never_ended.json", "toolu_other_session.json", "toolu_running.json"]);
    shell("toolu_next", NOW);
    expect(notes().sort()).toEqual(["toolu_next.json", "toolu_other_session.json", "toolu_running.json"]);
  });

  it("is not written for a step the guard refuses, nor where no text rule is", () => {
    writeFileSync(join(root, "workspaces", "home", "memory", "rules", "no-deploy.md"), RULE.replace("name: plain-notes", "name: no-deploy").replace(/check: .*/, "check: { kind: command, program: deploy }"));
    const input = { session_id: "s", cwd: root, tool_name: "Bash", tool_input: { command: "deploy notes.md" }, tool_use_id: "toolu_refused" };
    expect(JSON.parse(runRulesGuard(JSON.stringify(input), { rootDir: root, engineDir: join(root, "engine"), stateDir })).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(existsSync(join(root, AFTER_FOLDER, "toolu_refused.json"))).toBe(false);
    rmSync(join(root, "workspaces", "home", "memory", "rules", "plain-notes.md"));
    runRulesGuard(JSON.stringify({ ...input, tool_input: { command: "node write.mjs notes.md x" }, tool_use_id: "toolu_no_rule" }), { rootDir: root, engineDir: join(root, "engine"), stateDir });
    expect(notes()).toEqual([]);
  });

  it("is not written for a rule on the conversation alone", () => {
    writeFileSync(join(root, "workspaces", "home", "memory", "rules", "plain-notes.md"), RULE.replace('files: ["*.md"]', "conversation: true"));
    expect(shellStep("node write.mjs notes.md 'It works — mostly.'")).toMatchObject({ before: "", after: "" });
    expect(readEvents(root).events).toEqual([]);
  });

  it("is silent on input it cannot read after the step", () => {
    for (const input of ["", "not json", "null", JSON.stringify({ tool_use_id: 7 }), JSON.stringify({ tool_use_id: "toolu_unknown" })]) expect(runAfterLook(input, root)).toBe("");
  });
});

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AFTER_FOLDER } from "../rules/after";
import { readEvents } from "../rules/events";
import { hasBuild, installEngineFolder, installHooks } from "./helpers/hook-fixture";

/** The look after a shell step, started as the host starts it: bash on the adapter, the step on standard input. */

const mcpRoot = join(__dirname, "..", "..");
const RULE = [
  "---",
  "name: plain-notes",
  "rule: The notes hold no dash of that kind.",
  "level: checked",
  'check: { kind: text, files: ["*.md"], signs: ["—"] }',
  "acts: refuse",
  "instead: Use a comma or a period.",
  "given-by: operator",
  "given-on: 2026-12-16",
  "---",
  "",
  "Why.",
  "",
].join("\n");

let root: string;
let hooks: string;
let temporary: string;
let step = 0;

function makeRoot(): void {
  root = mkdtempSync(join(tmpdir(), "rules-after-hook-"));
  temporary = mkdtempSync(join(tmpdir(), "rules-after-hook-state-"));
  hooks = installEngineFolder(root);
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
  writeFileSync(join(root, "workspaces", "home", "memory", "rules", "plain-notes.md"), RULE);
  writeFileSync(join(root, "write.mjs"), 'import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], process.argv[3] ?? "");\n');
}

function runScript(script: string, input: unknown, environment: NodeJS.ProcessEnv = {}) {
  return spawnSync("bash", [script], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root, TMPDIR: temporary, ...environment } });
}

/** The guard before, the line run, then the look after, each as the host starts it. */
function shellStep(command: string) {
  const id = `toolu_${++step}`;
  const input = { session_id: "session-1", cwd: root, tool_name: "Bash", tool_input: { command }, tool_use_id: id };
  runScript(join(hooks, "rules-guard.sh"), { ...input, hook_event_name: "PreToolUse" });
  spawnSync("bash", ["-c", command], { cwd: root });
  return runScript(join(hooks, "rules-after.sh"), { ...input, hook_event_name: "PostToolUse", tool_response: {} });
}

const notes = (): string[] => (existsSync(join(root, AFTER_FOLDER)) ? readdirSync(join(root, AFTER_FOLDER)) : []);

(hasBuild ? describe : describe.skip)("the look after a step, started as the host starts it", () => {
  beforeEach(makeRoot);
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(temporary, { recursive: true, force: true });
  });

  it("tells the agent of a forbidden sign a script wrote into a file the line names", () => {
    const ran = shellStep("node write.mjs notes.md 'Billing — orders'");
    expect(ran.status).toBe(0);
    const told = JSON.parse(ran.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
    expect(told.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(told.hookSpecificOutput.additionalContext).toContain('the sign — in notes.md, 1 more time than before, breaks the rule "plain-notes"');
    expect(readEvents(root).events.filter((event) => event.rule === "plain-notes").map((event) => event.kind)).toEqual(["broken"]);
    expect(notes()).toEqual([]);
  });

  it("is silent for a clean text", () => {
    expect({ ...shellStep("node write.mjs notes.md 'Billing, orders.'") }).toMatchObject({ status: 0, stdout: "" });
    expect(notes()).toEqual([]);
  });

  it("ends at once without a note: no folder of notes, or a note of another step", () => {
    const after = (id: string) => runScript(join(hooks, "rules-after.sh"), { session_id: "s", cwd: root, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: id });
    expect({ ...after("toolu_none") }).toMatchObject({ status: 0, stdout: "" });
    mkdirSync(join(root, AFTER_FOLDER), { recursive: true });
    writeFileSync(join(root, AFTER_FOLDER, "toolu_other.json"), JSON.stringify({ at: new Date().toISOString(), listener: "s", session: "s", looks: [] }));
    expect({ ...after("toolu_none") }).toMatchObject({ status: 0, stdout: "" });
    expect(notes()).toEqual(["toolu_other.json"]);
  });

  it("prints nothing and stops nothing on input it cannot read, or a note it cannot read", () => {
    mkdirSync(join(root, AFTER_FOLDER), { recursive: true });
    writeFileSync(join(root, AFTER_FOLDER, "toolu_broken.json"), "not json");
    for (const input of ["", "not json", "null", "[]", JSON.stringify({ tool_use_id: 7 }), JSON.stringify({ tool_use_id: "toolu_broken" })]) {
      const ran = runScript(join(hooks, "rules-after.sh"), input);
      expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
    }
  });

  it("prints nothing and stops nothing without node", () => {
    mkdirSync(join(root, AFTER_FOLDER), { recursive: true });
    writeFileSync(join(root, AFTER_FOLDER, "toolu_1.json"), "{}");
    const bin = mkdtempSync(join(tmpdir(), "rules-after-no-node-"));
    symlinkSync(spawnSync("bash", ["-c", "command -v dirname"], { encoding: "utf-8" }).stdout.trim(), join(bin, "dirname"));
    const ran = spawnSync("/bin/bash", [join(hooks, "rules-after.sh")], { input: JSON.stringify({ tool_use_id: "toolu_1" }), encoding: "utf-8", env: { PATH: bin, CLAUDE_PROJECT_DIR: root } });
    expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
    rmSync(bin, { recursive: true, force: true });
  });
});

describe("the look where something is missing", () => {
  let folder: string;
  beforeEach(() => (folder = mkdtempSync(join(tmpdir(), "rules-after-missing-"))));
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const withNote = (): void => {
    mkdirSync(join(folder, AFTER_FOLDER), { recursive: true });
    writeFileSync(join(folder, AFTER_FOLDER, "toolu_1.json"), JSON.stringify({ at: new Date().toISOString(), listener: "s", session: "s", looks: [] }));
  };

  it("prints nothing and stops nothing when the build is missing", () => {
    withNote();
    const entry = join(folder, "mcp-server", "dist-hooks", "rules-after.mjs");
    mkdirSync(join(folder, "mcp-server", "dist-hooks"), { recursive: true });
    copyFileSync(join(mcpRoot, "dist-hooks", "rules-after.mjs"), entry);
    const ran = spawnSync("node", [entry], { input: JSON.stringify({ tool_use_id: "toolu_1" }), encoding: "utf-8", env: { ...process.env, NODE_OPTIONS: "", CLAUDE_PROJECT_DIR: folder } });
    expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
  });

  it("prints nothing and stops nothing when the entry itself is missing", () => {
    withNote();
    const scripts = installHooks(folder);
    const ran = spawnSync("bash", [join(scripts, "rules-after.sh")], { input: JSON.stringify({ tool_use_id: "toolu_1" }), encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: folder } });
    expect({ status: ran.status, stdout: ran.stdout }).toEqual({ status: 0, stdout: "" });
  });
});

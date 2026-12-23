import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { decideScratchpadGuard, runScratchpadGuard } from "../scratchpad/guard";
import { withoutHookVariables } from "../tests-for/run";
import { hasBuild, installEngineFolder } from "./helpers/hook-fixture";

const SCRATCH = "/repo/.ai/scratch";
const ROOTS = ["/tmp"];
const PAD = "/tmp/claude-1000/-home-op-proj-repo/0b1c2d3e-session/scratchpad";

const decide = (toolName: string, args: { path?: string; command?: string }) =>
  decideScratchpadGuard({ toolName, ...args, scratchDir: SCRATCH, tempRoots: ROOTS });

describe("a write tool", () => {
  it.each(["Write", "Edit", "NotebookEdit"])("%s inside the session scratchpad is denied with .ai/scratch/ in the reason", (tool) => {
    const decision = decide(tool, { path: `${PAD}/x.json` });
    expect(decision.decision).toBe("deny");
    if (decision.decision !== "deny") return;
    expect(decision.reason).toContain(".ai/scratch/");
    expect(decision.reason).toContain("reboot");
    expect(decision.reason).toContain(`Write to ${SCRATCH}/x.json instead.`);
  });

  it("is denied in a nested folder of the scratchpad, and keeps the nesting in the suggestion", () => {
    const decision = decide("Write", { path: `${PAD}/runs/a/out.txt` });
    expect(decision.decision === "deny" && decision.reason).toContain(`Write to ${SCRATCH}/runs/a/out.txt instead.`);
  });

  it("is denied when the path reaches the scratchpad through ..", () => {
    expect(decide("Write", { path: `${PAD}/../scratchpad/x.json` }).decision).toBe("deny");
  });

  it.each([
    ["the durable scratch folder", "/repo/.ai/scratch/x.json"],
    ["a project file", "/repo/domains/it/projects/p/state/notes/m.md"],
    ["another folder of the Claude temp folder", "/tmp/claude-1000/-home-op-proj-repo/0b1c2d3e-session/tasks/a.output"],
    ["a folder whose name only starts with scratchpad", "/tmp/claude-1000/p/s/scratchpad-old/x.json"],
    ["a scratchpad folder outside the Claude temp folder", "/home/op/scratchpad/x.json"],
    ["a temp file of another program", "/tmp/build/scratchpad/x.json"],
  ])("passes for %s", (_label, path) => {
    expect(decide("Write", { path })).toEqual({ decision: "allow" });
  });
});

describe("the shell tool", () => {
  it.each([
    [`echo '{}' > ${PAD}/x.json`],
    [`cat <<'EOF' > "${PAD}/notes.md"\nhello\nEOF`],
    [`mkdir -p ${PAD}/runs && cp out.json ${PAD}/runs/`],
    [`node script.js --out=${PAD}`],
  ])("denies a command that names the scratchpad: %s", (command) => {
    const decision = decide("Bash", { command });
    expect(decision.decision).toBe("deny");
    if (decision.decision !== "deny") return;
    expect(decision.reason).toContain(".ai/scratch/");
    expect(decision.reason).not.toContain("Write to");
  });

  it.each([
    ["git status"],
    ["mkdir -p .ai/scratch && echo '{}' > .ai/scratch/x.json"],
    ["ls /tmp/claude-1000/p/s/tasks"],
    ["grep -rn scratchpad src/"],
  ])("passes an ordinary command: %s", (command) => {
    expect(decide("Bash", { command })).toEqual({ decision: "allow" });
  });
});

describe("other tools", () => {
  it("passes a Read of a scratchpad file", () => {
    expect(decide("Read", { path: `${PAD}/x.json` })).toEqual({ decision: "allow" });
  });
});

describe("the hook input", () => {
  const input = (tool: string, toolInput: Record<string, unknown>) =>
    JSON.stringify({ tool_name: tool, tool_input: toolInput, cwd: "/repo", hook_event_name: "PreToolUse" });

  it("denies in the PreToolUse decision shape", () => {
    const output = JSON.parse(runScratchpadGuard(input("Write", { file_path: `${PAD}/x.json`, content: "{}" }), SCRATCH, ROOTS)) as {
      hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(output.hookSpecificOutput.permissionDecisionReason).toContain(".ai/scratch/");
  });

  it("reads the notebook path of NotebookEdit and the command of Bash", () => {
    expect(runScratchpadGuard(input("NotebookEdit", { notebook_path: `${PAD}/n.ipynb` }), SCRATCH, ROOTS)).not.toBe("");
    expect(runScratchpadGuard(input("Bash", { command: `touch ${PAD}/x` }), SCRATCH, ROOTS)).not.toBe("");
  });

  it("prints nothing to allow, for reads, other paths and input it cannot read", () => {
    expect(runScratchpadGuard(input("Read", { file_path: `${PAD}/x.json` }), SCRATCH, ROOTS)).toBe("");
    expect(runScratchpadGuard(input("Write", { file_path: "/repo/.ai/scratch/x.json" }), SCRATCH, ROOTS)).toBe("");
    expect(runScratchpadGuard(input("Write", { file_path: 42 }), SCRATCH, ROOTS)).toBe("");
    expect(runScratchpadGuard(JSON.stringify({ tool_name: "Write" }), SCRATCH, ROOTS)).toBe("");
    expect(runScratchpadGuard("null", SCRATCH, ROOTS)).toBe("");
    expect(runScratchpadGuard("not json", SCRATCH, ROOTS)).toBe("");
    expect(runScratchpadGuard("", SCRATCH, ROOTS)).toBe("");
  });
});

/**
 * The entry, driven the way the harness drives it, in a scratch install whose dist/ holds a shim onto
 * the TypeScript module under the tsx loader; an install without the shim is the unbuilt clone.
 */
describe("the hook entry", () => {
  const mcpRoot = join(__dirname, "..", "..");
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "scratchpad-guard-hook-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function install(built: boolean): string {
    const hooks = join(root, "mcp-server", "dist-hooks");
    mkdirSync(hooks, { recursive: true });
    const entry = join(hooks, "scratchpad-guard.mjs");
    copyFileSync(join(mcpRoot, "dist-hooks", "scratchpad-guard.mjs"), entry);
    if (built) {
      mkdirSync(join(root, "mcp-server", "dist", "scratchpad"), { recursive: true });
      writeFileSync(
        join(root, "mcp-server", "dist", "scratchpad", "guard.js"),
        `export * from ${JSON.stringify(join(mcpRoot, "src", "scratchpad", "guard.ts"))};\n`,
      );
    }
    return entry;
  }

  const run = (entry: string, input: string): string =>
    execFileSync("node", ["--import", tsxLoader, entry], { input, encoding: "utf-8", cwd: tmpdir(), env: { ...withoutHookVariables(process.env), NODE_OPTIONS: "" } });

  const writeInput = (path: string) => JSON.stringify({ tool_name: "Write", tool_input: { file_path: path, content: "x" }, cwd: "/nowhere" });

  it("denies a scratchpad Write, naming its own install's .ai/scratch/", () => {
    const output = run(install(true), writeInput(`${PAD}/x.json`));
    const reason = (JSON.parse(output) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput
      .permissionDecisionReason;
    expect(reason).toContain(`${join(root, ".ai", "scratch")}/`);
    expect(reason).toContain(`Write to ${join(root, ".ai", "scratch", "x.json")} instead.`);
  });

  it("allows a Write into .ai/scratch/", () => {
    expect(run(install(true), writeInput(join(root, ".ai", "scratch", "x.json")))).toBe("");
  });

  it("allows everything when the dist is missing", () => {
    expect(run(install(false), writeInput(`${PAD}/x.json`))).toBe("");
  });
});

describe("the hook script of an install", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "scratchpad-guard-install-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  (hasBuild ? it : it.skip)("names the root's .ai/scratch/ from the engine folder, not the engine's", () => {
    const output = execFileSync("bash", [join(installEngineFolder(root), "scratchpad-guard.sh")], {
      input: JSON.stringify({ tool_name: "Write", tool_input: { file_path: `${PAD}/x.json`, content: "x" }, cwd: "/nowhere" }),
      encoding: "utf-8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
    });
    const reason = (JSON.parse(output) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain(`Write to ${join(root, ".ai", "scratch", "x.json")} instead.`);
    expect(reason).not.toContain("engine/1.0.0");
  });
});

describe("the registration", () => {
  it("runs the adapter before every Write, Edit, NotebookEdit and Bash call, beside heavy-guard", () => {
    const settings = JSON.parse(readFileSync(join(__dirname, "..", "..", "..", ".claude", "settings.json"), "utf-8")) as {
      hooks: Record<string, { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] }[]>;
    };
    expect(settings.hooks.PreToolUse).toContainEqual({
      matcher: "Write|Edit|NotebookEdit|Bash|PowerShell",
      hooks: [{ type: "command", command: 'BASH_ENV= bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scratchpad-guard.sh"', timeout: 5 }],
    });
  });
});

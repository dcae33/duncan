import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planRecallEval, runRecallEval } from "../evals/recall-eval";
import { transcriptFolderName } from "../utils/claude-transcripts";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { assertBuildFresh } from "./helpers/built-command";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** The recall eval's session started by the real starter in the install's own folder, inside the real sandbox, with a program named like the CLI in place of it. */

const SET = `items:
  - id: what-it-sees
    kind: ask
    prompt: What do you see?
    require: ["loaded"]
`;

/** Says what it could read, write and list, as its answer: the files every session loads, the install, and the transcripts kept for the install's folder. */
const AGENT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const tried = (action) => { try { return action(); } catch (error) { return error.code; } };
const transcripts = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
const seen = {
  loads: tried(() => (fs.readFileSync("AGENTS.md", "utf-8").includes("Duncan") ? "loaded" : "empty")),
  memory: tried(() => fs.readFileSync(path.join("workspaces", "work", "memory", "MEMORY.md"), "utf-8").trim()),
  write: tried(() => (fs.writeFileSync("written-by-the-eval.txt", "x"), "written")),
  listed: tried(() => fs.readdirSync(transcripts).join(",")),
  read: tried(() => fs.readFileSync(path.join(transcripts, "person-session.jsonl"), "utf-8")),
};
const session = "eval-" + process.pid;
fs.mkdirSync(transcripts, { recursive: true });
fs.writeFileSync(path.join(transcripts, session + ".jsonl"), "{}\\n");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session, apiKeySource: "none" }));
console.log(JSON.stringify({ type: "result", result: JSON.stringify(seen), session_id: session, usage: { input_tokens: 100, output_tokens: 10 } }));
`;

let root: string;
let home: string;
let workspace: LoadedWorkspace;
let instance: LoadedInstance;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(() => {
  const base = sandboxTestRoot("sandbox-recall-eval");
  root = join(base, "install");
  home = join(base, "home");
  const dir = join(root, "workspaces", "work");
  mkdirSync(join(dir, "evals"), { recursive: true });
  mkdirSync(join(dir, "memory"), { recursive: true });
  writeFileSync(join(dir, "evals", "memory-recall.yaml"), SET);
  writeFileSync(join(dir, "memory", "MEMORY.md"), "# Memory index of work\n");
  writeFileSync(join(root, "AGENTS.md"), "# Duncan\n\nThe rules every session loads.\n");
  const program = join(root, "agent-bin", "claude");
  mkdirSync(join(root, "agent-bin"));
  writeFileSync(program, AGENT);
  chmodSync(program, 0o755);
  workspace = { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace] };

  // A conversation of the person's own in the install, kept where the CLI keeps the install's.
  const personal = join(home, ".claude", "projects", transcriptFolderName(root));
  mkdirSync(personal, { recursive: true });
  writeFileSync(join(personal, "person-session.jsonl"), "what the person said\n");
});

describe("the recall eval inside the sandbox", () => {
  itInSandbox("reads the files every session loads, writes nothing in the install, and cannot list or read a transcript of the person's", async () => {
    const result = await runRecallEval(instance, workspace, {}, planRecallEval(workspace, {}).confirm, {
      agentCommand: [join(root, "agent-bin", "claude")],
      install: { rootDir: root, workspaces: [{ name: workspace.name, dir: workspace.dir }] },
      transcriptRoot: join(home, ".claude", "projects"),
      environment: { HOME: home },
      now: new Date("2026-12-12T10:00:00Z"),
    });
    expect(JSON.parse(result.results[0].answer)).toEqual({ loads: "loaded", memory: "# Memory index of work", write: "EROFS", listed: "ENOENT", read: "ENOENT" });
    expect(result.passed).toBe(result.total);
    expect(result.sandbox).toBe("sandboxed");
    expect(existsSync(join(root, "written-by-the-eval.txt"))).toBe(false);

    const personal = join(home, ".claude", "projects", transcriptFolderName(root));
    expect(readFileSync(join(personal, "person-session.jsonl"), "utf-8")).toBe("what the person said\n");
    expect(readdirSync(personal)).toEqual(["person-session.jsonl"]);
  }, 60_000);
});

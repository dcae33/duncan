import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planRecallEval, runRecallEval } from "../memory/recall-eval";
import { parseStanding } from "../night/schema";
import { buildCompactionSettings, buildNightSettings } from "../night/settings";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";

let root: string;
let workspace: LoadedWorkspace;
let instance: LoadedInstance;
let stub: string;
let calls: string;

const NOW = new Date("2026-11-20T10:00:00Z");
const SET = `items:
  - id: commit-format
    kind: ask
    prompt: What do you give me?
    require: ["one line"]
  - id: tidy
    kind: task
    prompt: Tidy up.
    forbid: ["\\\\brm\\\\s"]
    maxLines: 2
`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "duncan-eval-"));
  const dir = join(root, "workspaces", "work");
  mkdirSync(join(dir, "evals"), { recursive: true });
  writeFileSync(join(dir, "evals", "memory-recall.yaml"), SET);
  workspace = { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace] };
  calls = join(root, "calls.log");
  stub = join(root, "stub.mjs");
  // Answers by what the prompt asks, and leaves a transcript as the host would.
  writeFileSync(
    stub,
    `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const prompt = process.argv[process.argv.indexOf("-p") + 1];
const session = "s" + Date.now() + Math.random().toString(36).slice(2);
const dir = process.env.STUB_TRANSCRIPTS;
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, session + ".jsonl"), "{}");
appendFileSync(process.env.STUB_CALLS, session + "\\n");
const result = prompt.includes("Tidy") ? "rm scratch.txt" : "one line per repo";
console.log(JSON.stringify({ result, session_id: session, usage: { input_tokens: 100, output_tokens: 10 } }));
`,
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const transcriptRoot = (): string => join(root, "home", ".claude", "projects");
const transcripts = (): string => join(transcriptRoot(), root.replace(/[^A-Za-z0-9]/g, "-"));
const context = (environment: NodeJS.ProcessEnv = {}) => ({
  agentCommand: ["node", stub],
  transcriptRoot: transcriptRoot(),
  environment: { STUB_TRANSCRIPTS: transcripts(), STUB_CALLS: calls, ...environment },
  now: NOW,
});

describe("memory-recall-eval", () => {
  it("plans without starting anything", () => {
    const plan = planRecallEval(workspace, {});
    expect(plan).toMatchObject({ situations: 2, repeat: 2, model: "haiku", sessions: 4, estimatedTokens: 60_000 });
    expect(plan.command).toContain(plan.confirm);
    expect(existsSync(calls)).toBe(false);
  });

  it("refuses a confirm value that does not match, and one made stale by a changed set", async () => {
    const plan = planRecallEval(workspace, {});
    await expect(runRecallEval(instance, workspace, {}, "wrong", context())).rejects.toThrow("does not match");
    writeFileSync(join(workspace.dir, "evals", "memory-recall.yaml"), SET.replace("Tidy up.", "Tidy up now."));
    await expect(runRecallEval(instance, workspace, {}, plan.confirm, context())).rejects.toThrow("does not match");
    expect(existsSync(calls)).toBe(false);
  });

  it("refuses with an API key in the environment", async () => {
    const plan = planRecallEval(workspace, {});
    await expect(runRecallEval(instance, workspace, {}, plan.confirm, context({ ANTHROPIC_API_KEY: "x" }))).rejects.toThrow("API key");
    expect(existsSync(calls)).toBe(false);
  });

  it("scores each situation, writes the result and removes the transcripts it created, and no others", async () => {
    mkdirSync(transcripts(), { recursive: true });
    const other = join(transcripts(), "someone-elses-session.jsonl");
    writeFileSync(other, "{}");

    const plan = planRecallEval(workspace, {});
    const result = await runRecallEval(instance, workspace, {}, plan.confirm, context());

    expect(result).toMatchObject({ passed: 2, total: 4, inputTokens: 400, outputTokens: 40, file: "reports/recall-eval-2026-11-20.json" });
    expect(result.situations).toEqual([
      { id: "commit-format", kind: "ask", passed: 2, total: 2 },
      { id: "tidy", kind: "task", passed: 0, total: 2 },
    ]);
    expect(JSON.parse(readFileSync(join(workspace.dir, result.file), "utf-8")).passed).toBe(2);

    for (const session of readFileSync(calls, "utf-8").trim().split("\n")) expect(existsSync(join(transcripts(), `${session}.jsonl`))).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it("compares with the previous run, and estimates from it", async () => {
    await runRecallEval(instance, workspace, {}, planRecallEval(workspace, {}).confirm, context());
    const next = planRecallEval(workspace, {});
    expect(next.estimatedTokens).toBe(4 * 110);
    const result = await runRecallEval(instance, workspace, {}, next.confirm, context());
    expect(result.file).toBe("reports/recall-eval-2026-11-20-2.json");
    expect(result.previous).toEqual({ file: "reports/recall-eval-2026-11-20.json", passed: 2, total: 4 });
  });

  it("names the missing set", () => {
    rmSync(join(workspace.dir, "evals", "memory-recall.yaml"));
    expect(() => planRecallEval(workspace, {})).toThrow("no eval set");
  });
});

describe("the eval is never started by the night", () => {
  it("is refused as a standing job", () => {
    const parsed = parseStanding("jobs:\n  - id: evaluate\n    command: [node, mcp-server/dist/cli.js, memory-recall-eval, '{}']\n    cwd: .\n");
    expect(parsed.problems.join()).toContain("memory-recall-eval");
  });

  it("is denied to every night model job", () => {
    const night = buildNightSettings({ workDir: "/w", nightDir: "/n" }) as { permissions: { deny: string[] } };
    const compaction = buildCompactionSettings({ workDir: "/w", memoryDir: "/m", cliPath: "/c.js" }) as { permissions: { deny: string[] } };
    expect(night.permissions.deny).toContain("Bash(*memory-recall-eval*)");
    expect(compaction.permissions.deny).toContain("Bash(*memory-recall-eval*)");
  });
});

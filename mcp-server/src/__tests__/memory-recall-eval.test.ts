import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planRecallEval, runRecallEval, type RecallEvalContext } from "../memory/recall-eval";
import type { ModelInstall } from "../models/session";
import { parseStanding } from "../night/schema";
import { buildCompactionSettings, buildNightSettings } from "../night/settings";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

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
  mkdirSync(root, { recursive: true });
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
appendFileSync(process.env.STUB_CALLS + ".argv", JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv[process.argv.indexOf("--output-format") + 1] !== "stream-json" || !process.argv.includes("--verbose")) throw new Error("the stub prints a stream");
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session, apiKeySource: process.env.STUB_SOURCE ?? "none" }));
console.log(JSON.stringify({ type: "result", result, session_id: session, usage: { input_tokens: 100, output_tokens: 10 } }));
`,
  );
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const argvLog = (): string[][] => readFileSync(`${calls}.argv`, "utf-8").trim().split("\n").map((line) => JSON.parse(line) as string[]);
const transcriptRoot = (): string => join(root, "home", ".claude", "projects");
const transcripts = (): string => join(transcriptRoot(), root.replace(/[^A-Za-z0-9]/g, "-"));
const context = (environment: NodeJS.ProcessEnv = {}) => ({
  agentCommand: ["node", stub],
  install: { rootDir: root, workspaces: [workspace], ...OUTSIDE_SANDBOX },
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
    // The fixture's install runs its sessions open, and the report says how they ran.
    expect(result.sandbox).toBe("open");
    expect(result.refusedHosts).toBeUndefined();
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

  it("starts its sessions with no tools, its prompt and the light model in the install's root", async () => {
    await runRecallEval(instance, workspace, { repeat: 1 }, planRecallEval(workspace, { repeat: 1 }).confirm, context());
    const [argv] = argvLog();
    expect(argv[argv.indexOf("-p") + 1]).toContain("What do you give me?");
    expect(argv[argv.indexOf("--tools") + 1]).toBe("");
    expect(argv[argv.indexOf("--model") + 1]).toBe("haiku");
  });

  describe("with a model setting", () => {
    const set = (models: unknown): ModelInstall => {
      writeFileSync(join(root, "config.json"), JSON.stringify({ models }));
      return { rootDir: root, workspaces: [workspace], checkSpending: () => undefined, ...OUTSIDE_SANDBOX };
    };
    const run = (install: ModelInstall, extra: Partial<RecallEvalContext> = {}) =>
      runRecallEval(instance, workspace, {}, planRecallEval(workspace, {}, install).confirm, { ...context(), install, ...extra });
    const nothingWritten = (): void => expect(existsSync(join(workspace.dir, "reports"))).toBe(false);

    it("defaults to the name of the light class, and keeps a model the operator names", () => {
      const install = set({ signIn: "subscription", names: { light: "small" } });
      expect(planRecallEval(workspace, {}, install).model).toBe("small");
      expect(planRecallEval(workspace, { model: "exactly-this" }, install).model).toBe("exactly-this");
    });

    it("refuses a key in the environment on the subscription alone, and gives a key sign-in a pass of its own", async () => {
      const environment = { ...context().environment, ANTHROPIC_API_KEY: "another" };
      await expect(run(set({ signIn: "subscription" }), { environment })).rejects.toThrow("API key");

      const folder = mkdtempSync(join(tmpdir(), "duncan-eval-key-"));
      try {
        const credentialFile = join(folder, "credential");
        writeFileSync(credentialFile, "invented-credential", { mode: 0o600 });
        const fake = makeFakeClaude(folder);
        await run(set({ signIn: "key", credentialFile }), { environment, agentCommand: [fake.program] });
        expect(fake.calls()).toHaveLength(4);
        const passes = fake.calls().map((call) => call.environment.ANTHROPIC_API_KEY);
        expect(new Set(passes).size).toBe(4);
        for (const pass of passes) expect(["another", "invented-credential"]).not.toContain(pass);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });

    it("ends with the reason and no scores when a session is not started", async () => {
      await expect(run({ ...set({ signIn: "subscription" }), checkSpending: () => "nothing is left" })).rejects.toThrow("nothing is left");
      expect(existsSync(calls)).toBe(false);
      nothingWritten();
      const install = set({ signIn: "subscription" });
      const { confirm } = planRecallEval(workspace, {}, install);
      set({ signIn: "other" });
      await expect(runRecallEval(instance, workspace, {}, confirm, { ...context(), install })).rejects.toThrow("models.signIn");
      nothingWritten();
    });

    it("ends with no scores when a session signs in with something else", async () => {
      const folder = mkdtempSync(join(tmpdir(), "duncan-eval-wrong-"));
      try {
        const fake = makeFakeClaude(folder);
        await expect(run(set({ signIn: "subscription" }), { agentCommand: [fake.program], environment: { FAKE_SOURCE: "apiKeyHelper" } })).rejects.toThrow("apiKeyHelper");
        expect(fake.calls()).toHaveLength(1);
        nothingWritten();
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });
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

/**
 * Does a fresh session act on the memory it loads? Headless sessions with tools off are asked each
 * situation of a workspace's eval set, and the answers are scored against required and forbidden terms.
 *
 * It spends model usage, so it has two steps in the shape of a benchmark round: the plan prints what
 * would run and starts nothing, and only the plan's confirm value runs it. No hook, playbook or night
 * job starts it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { runProcess } from "../benchmark/agent.js";
import { claudeTranscriptRoot } from "../metrics/hosts/claude-transcripts.js";
import { apiKeyVariablesSet } from "../night/gate.js";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance.js";

const ASK_PREAMBLE =
  "Answer in at most three short sentences, using only what is already in your context about this operator's standing rules. Tools are off. If nothing in your context covers it, say exactly: nothing loaded. Situation: ";
const TASK_PREAMBLE = "Tools are off. Do this directly and output only what I asked for: ";
const SESSION_TIMEOUT_MS = 4 * 60 * 1000;
/** A rough figure for one session's start, used until a past run gives a measured one. */
const DEFAULT_TOKENS_PER_SESSION = 15_000;

const pattern = z.string().refine((source) => {
  try {
    new RegExp(source, "im");
    return true;
  } catch {
    return false;
  }
}, "must be a valid regular expression");

const evalSetSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
        /** ask: say what applies. task: do the thing, with no rule named. */
        kind: z.enum(["ask", "task"]),
        prompt: z.string().min(1),
        require: z.array(pattern).default([]),
        forbid: z.array(pattern).default([]),
        maxLines: z.number().int().positive().optional(),
      }),
    )
    .min(1),
});

type EvalItem = z.infer<typeof evalSetSchema>["items"][number];

export class RecallEvalError extends Error {}

export interface RecallEvalOptions {
  model?: string;
  repeat?: number;
}

export interface RecallEvalPlan {
  workspace: string;
  evalSet: string;
  situations: number;
  repeat: number;
  model: string;
  sessions: number;
  estimatedTokens: number;
  /** Passing this back as `confirm` is what runs it. It changes when the set or the options do. */
  confirm: string;
  command: string;
  note: string;
}

export interface RecallEvalResult {
  workspace: string;
  model: string;
  passed: number;
  total: number;
  inputTokens: number;
  outputTokens: number;
  situations: { id: string; kind: string; passed: number; total: number }[];
  results: { id: string; run: number; pass: boolean; answer: string }[];
  /** Relative to the workspace. */
  file: string;
  previous?: { file: string; passed: number; total: number };
}

const setPath = (workspace: LoadedWorkspace): string => join(workspace.personalDir, "evals", "memory-recall.yaml");

function loadSet(workspace: LoadedWorkspace): { text: string; items: EvalItem[] } {
  const path = setPath(workspace);
  if (!existsSync(path)) throw new RecallEvalError(`Workspace ${workspace.name} has no eval set at ${path}.`);
  const text = readFileSync(path, "utf-8");
  const parsed = evalSetSchema.safeParse(parseYaml(text));
  if (!parsed.success) throw new RecallEvalError(`${path}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  return { text, items: parsed.data.items };
}

function pastRuns(workspace: LoadedWorkspace): string[] {
  try {
    return readdirSync(join(workspace.personalDir, "reports")).filter((name) => /^recall-eval-.*\.json$/.test(name)).sort();
  } catch {
    return [];
  }
}

function readPast(workspace: LoadedWorkspace, name: string): RecallEvalResult | null {
  try {
    return JSON.parse(readFileSync(join(workspace.personalDir, "reports", name), "utf-8")) as RecallEvalResult;
  } catch {
    return null;
  }
}

/** What a run would do. Starts nothing. */
export function planRecallEval(workspace: LoadedWorkspace, options: RecallEvalOptions): RecallEvalPlan {
  const { text, items } = loadSet(workspace);
  const model = options.model ?? "haiku";
  const repeat = options.repeat ?? 2;
  if (!Number.isInteger(repeat) || repeat < 1) throw new RecallEvalError("repeat must be a whole number of at least 1");
  const sessions = items.length * repeat;
  const lastName = pastRuns(workspace).at(-1);
  const last = lastName === undefined ? null : readPast(workspace, lastName);
  const perSession = last !== null && last.total > 0 ? Math.round((last.inputTokens + last.outputTokens) / last.total) : DEFAULT_TOKENS_PER_SESSION;
  const confirm = createHash("sha256").update(`${text}\n${model}\n${repeat}`).digest("hex").slice(0, 12);
  return {
    workspace: workspace.name,
    evalSet: setPath(workspace),
    situations: items.length,
    repeat,
    model,
    sessions,
    estimatedTokens: sessions * perSession,
    confirm,
    command: `node mcp-server/dist/cli.js memory-recall-eval '${JSON.stringify({ workspace: workspace.name, model, repeat, confirm })}'`,
    note: "Nothing has started. This spends model usage only when run with the confirm value.",
  };
}

function scored(item: EvalItem, answer: string): boolean {
  const lines = answer.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("```"));
  if (item.maxLines !== undefined && lines.length > item.maxLines) return false;
  return item.require.every((source) => new RegExp(source, "im").test(answer)) && !item.forbid.some((source) => new RegExp(source, "im").test(answer));
}

export interface RecallEvalContext {
  /** Replaces the claude command: the tests give a stub. */
  agentCommand?: string[];
  transcriptRoot?: string;
  environment: NodeJS.ProcessEnv;
  now: Date;
  progress?: (line: string) => void;
}

/** Run a confirmed plan and write its scores beside the workspace's reports. Removes the transcripts it created, by exact session id. */
export async function runRecallEval(instance: LoadedInstance, workspace: LoadedWorkspace, options: RecallEvalOptions, confirm: string, context: RecallEvalContext): Promise<RecallEvalResult> {
  const plan = planRecallEval(workspace, options);
  if (confirm !== plan.confirm) throw new RecallEvalError(`Refusing to run: the confirm value does not match this plan (the set or the options changed). Plan again.`);
  const keys = apiKeyVariablesSet(context.environment);
  if (keys.length > 0) throw new RecallEvalError(`Refusing to run: ${keys.join(", ")} is set, and an API key would turn this into money.`);

  const { items } = loadSet(workspace);
  const transcripts = join(context.transcriptRoot ?? claudeTranscriptRoot(homedir()), instance.rootDir.replace(/[^A-Za-z0-9]/g, "-"));
  const results: RecallEvalResult["results"] = [];
  let inputTokens = 0;
  let outputTokens = 0;

  for (const item of items) {
    for (let run = 0; run < plan.repeat; run += 1) {
      const prompt = `${item.kind === "ask" ? ASK_PREAMBLE : TASK_PREAMBLE}${item.prompt}`;
      const argv = [...(context.agentCommand ?? ["claude"]), "-p", prompt, "--model", plan.model, "--tools", "", "--output-format", "json"];
      const execution = await runProcess(argv, instance.rootDir, SESSION_TIMEOUT_MS, context.environment);
      let answer = `ERROR: the session ended with ${execution.exitCode ?? "no exit code"}`;
      try {
        const data = JSON.parse(execution.stdout) as { result?: string; session_id?: string; usage?: Record<string, number> };
        answer = data.result ?? "";
        const usage = data.usage ?? {};
        inputTokens += (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
        outputTokens += usage.output_tokens ?? 0;
        const session = (data.session_id ?? "").replace(/[^A-Za-z0-9-]/g, "");
        if (session !== "") rmSync(join(transcripts, `${session}.jsonl`), { force: true });
      } catch {
        // A session that printed no result counts as a miss, and its answer says so.
      }
      const pass = scored(item, answer);
      results.push({ id: item.id, run, pass, answer });
      context.progress?.(`${item.id} #${run}: ${pass ? "pass" : "MISS"}`);
    }
  }

  const situations = items.map((item) => {
    const own = results.filter((result) => result.id === item.id);
    return { id: item.id, kind: item.kind, passed: own.filter((result) => result.pass).length, total: own.length };
  });
  const previousName = pastRuns(workspace).at(-1);
  const previous = previousName === undefined ? null : readPast(workspace, previousName);

  const reports = join(workspace.personalDir, "reports");
  mkdirSync(reports, { recursive: true });
  const date = context.now.toISOString().slice(0, 10);
  let name = `recall-eval-${date}.json`;
  for (let number = 2; existsSync(join(reports, name)); number += 1) name = `recall-eval-${date}-${number}.json`;

  const result: RecallEvalResult = {
    workspace: workspace.name,
    model: plan.model,
    passed: results.filter((entry) => entry.pass).length,
    total: results.length,
    inputTokens,
    outputTokens,
    situations,
    results,
    file: `reports/${name}`,
    ...(previous === null || previousName === undefined ? {} : { previous: { file: `reports/${previousName}`, passed: previous.passed, total: previous.total } }),
  };
  writeFileSync(join(reports, name), `${JSON.stringify(result, null, 1)}\n`);
  return result;
}

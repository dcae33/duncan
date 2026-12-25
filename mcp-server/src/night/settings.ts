import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { absolutePathRule, moneyDenials } from "../benchmark/run-dir.js";
import { secretDenials } from "../secrets/list.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The settings a night model job runs with. The job is fenced by these, not by instructions: it may
 * read anywhere, write only inside its own working directory and the night's record directory, and a
 * list of commands that could change a repository or lose work is denied outright.
 */

/** Bash commands a night job may never run, each denied by its prefix. */
export const DENIED_COMMANDS = [
  "rm",
  "git commit",
  "git push",
  "git reset",
  "git restore",
  "git clean",
  "git checkout",
  "git switch",
  "git stash",
  "git branch -d",
  "git branch -D",
  "git worktree remove",
] as const;

/** A command naming the benchmark runner is denied wherever it appears in the command line. */
const BENCHMARK_RUNNER_RULE = "Bash(*benchmark-run*)";

/** The recall eval spends usage and only the operator starts it. */
const RECALL_EVAL_RULE = "Bash(*memory-recall-eval*)";

export interface NightSettingsRequest {
  /** The job's own working directory, outside every repository. */
  workDir: string;
  /** nights/<date>/ under the records root. */
  nightDir: string;
  /** The install, whose limit and settings file the job may not change. */
  installRoot?: string;
}

export function buildNightSettings(request: NightSettingsRequest): Record<string, unknown> {
  const work = absolutePathRule(request.workDir);
  const night = absolutePathRule(request.nightDir);
  return {
    permissions: {
      defaultMode: "dontAsk",
      allow: ["Read(//**)", `Edit(${work})`, `Write(${work})`, `Edit(${night})`, `Write(${night})`],
      deny: [...DENIED_COMMANDS.map((command) => `Bash(${command}:*)`), BENCHMARK_RUNNER_RULE, RECALL_EVAL_RULE, ...moneyDenials(request.installRoot), ...secretDenials(request.installRoot)],
    },
  };
}

export interface CompactionSettingsRequest {
  workDir: string;
  /** The one workspace's memory folder: the only thing outside its own directory the job can read. */
  memoryDir: string;
  /** The built CLI; the job may run only its plan check. */
  cliPath: string;
  /** The install, whose limit and settings file the job may not change. */
  installRoot?: string;
}

/** A compaction job reads one workspace's memory, writes only its own directory, and applies nothing. */
export function buildCompactionSettings(request: CompactionSettingsRequest): Record<string, unknown> {
  const work = absolutePathRule(request.workDir);
  return {
    permissions: {
      defaultMode: "dontAsk",
      allow: [`Read(${work})`, `Edit(${work})`, `Write(${work})`, `Read(${absolutePathRule(request.memoryDir)})`, `Bash(node ${request.cliPath} memory-compact-check:*)`],
      deny: [...DENIED_COMMANDS.map((command) => `Bash(${command}:*)`), BENCHMARK_RUNNER_RULE, RECALL_EVAL_RULE, "Bash(*memory-compact-apply*)", ...moneyDenials(request.installRoot), ...secretDenials(request.installRoot)],
    },
  };
}

export async function writeNightSettings(path: string, request: NightSettingsRequest): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  writePlain(path, `${JSON.stringify(buildNightSettings(request), null, 2)}\n`);
}

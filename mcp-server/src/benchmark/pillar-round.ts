import { git } from "../utils/run-git.js";
import { PILLAR_IDS, type PillarId, type Pillars } from "./pillars.js";
import type { RunRecord } from "./records.js";
import { globToRegExp } from "./run-dir.js";
import type { Configuration } from "./schema.js";

/**
 * The pillar round: the everything-on configuration against one configuration per pillar with only
 * that pillar off. A pillar's delta needs both halves from the same round, so a round is reused only
 * whole and only while nothing the pillar rests on has changed since.
 */

/** The configuration name that stands for the whole round in a request. */
export const PILLARS_TOKEN = "pillars";

export const FULL_CONFIGURATION = "full";

const OFF_PREFIX = "off-";

/** Harness paths every pillar's behaviour rests on, so a change to any of them re-runs every pillar. */
export const SHARED_PATHS = [
  "CLAUDE.md",
  "AGENTS.md",
  "domains/it/agent-rules.md",
  ".claude/settings.json",
  ".claude/hooks/",
  "mcp-server/src/",
];

export const offConfigurationName = (pillar: PillarId): string => `${OFF_PREFIX}${pillar}`;

/** The pillar a generated configuration name switches off, or null for any other name. */
export function pillarOfConfigurationName(name: string): PillarId | null {
  return PILLAR_IDS.find((pillar) => offConfigurationName(pillar) === name) ?? null;
}

/** The generated configuration for a pillar: the full one's model, effort, guard cap and agent command with that pillar off. */
export function generatePillarConfiguration(full: Configuration, pillar: PillarId): Configuration {
  return {
    name: offConfigurationName(pillar),
    description: `${full.name} with the ${pillar} pillar off`,
    off: [pillar],
    ...(full.model === undefined ? {} : { model: full.model }),
    ...(full.effort === undefined ? {} : { effort: full.effort }),
    guardUsd: full.guardUsd,
    ...(full.agentCommand === undefined ? {} : { agentCommand: full.agentCommand }),
  };
}

export interface ReusedFrom {
  roundId: string;
  harnessCommit: string;
  commitsAgo: number;
}

export interface PillarLine {
  pillar: PillarId;
  status: "run" | "reused";
  /** Why a pillar runs: forced, no usable earlier round, or what changed. */
  reason?: string;
  reusedFrom?: ReusedFrom;
  /** The line as the plan prints it. */
  line: string;
}

export interface PillarRoundRequest {
  /** The pillars the request asks about. */
  pillars: PillarId[];
  definitions: Pillars;
  full: Configuration;
  records: readonly RunRecord[];
  tasks: string[];
  repeats: number;
  harnessDir: string;
  /** The harness commit the new round will be run at. */
  harnessCommit: string;
  force: boolean;
}

const sameConfiguration = (left: Configuration, right: Configuration): boolean =>
  left.model === right.model &&
  left.effort === right.effort &&
  left.guardUsd === right.guardUsd &&
  JSON.stringify(left.agentCommand ?? null) === JSON.stringify(right.agentCommand ?? null);

/** Whether a path in the harness history falls under a pattern: a trailing slash names a directory and everything below it. */
const touches = (file: string, pattern: string): boolean =>
  globToRegExp(pattern.endsWith("/") ? `${pattern}**` : pattern).test(file);

/** What a pillar rests on: its paths, the files its line edits change and the hooks it owns. */
function pillarPaths(definitions: Pillars, pillar: PillarId): string[] {
  const definition = definitions[pillar];
  return [
    ...definition.paths,
    ...definition.stripLines.flatMap((edit) => edit.paths),
    ...definition.hooks.map((hook) => `.claude/hooks/${hook}`),
  ];
}

/** The rounds, newest first, that hold both the full and the off configuration for every task and repeat. */
function candidateRounds(request: PillarRoundRequest, pillar: PillarId): { roundId: string; records: RunRecord[] }[] {
  const byRound = new Map<string, RunRecord[]>();
  for (const record of request.records) byRound.set(record.roundId, [...(byRound.get(record.roundId) ?? []), record]);

  const expected = generatePillarConfiguration(request.full, pillar);
  const rounds = [...byRound.entries()].filter(([, records]) => {
    const has = (configuration: string, task: string, repeat: number): boolean =>
      records.some((record) => record.configuration === configuration && record.task === task && record.repeat === repeat);
    const complete = request.tasks.every((task) =>
      Array.from({ length: request.repeats }, (_, index) => index + 1).every(
        (repeat) => has(FULL_CONFIGURATION, task, repeat) && has(expected.name, task, repeat),
      ),
    );
    // The same model, effort, cap and agent: a delta between rounds run on different footing is not the pillar's.
    const comparable = records
      .filter((record) => record.configuration === FULL_CONFIGURATION || record.configuration === expected.name)
      .every((record) =>
        sameConfiguration(record.configurationResolved, record.configuration === FULL_CONFIGURATION ? request.full : expected),
      );
    return complete && comparable;
  });
  return rounds
    .map(([roundId, records]) => ({ roundId, records }))
    .sort((left, right) => right.roundId.localeCompare(left.roundId));
}

async function changedFiles(harnessDir: string, from: string, to: string): Promise<string[] | null> {
  try {
    return (await git(harnessDir, ["diff", "--name-only", from, to])).split("\n").filter((file) => file !== "");
  } catch {
    return null;
  }
}

async function commitsBetween(harnessDir: string, from: string, to: string): Promise<number> {
  try {
    return Number((await git(harnessDir, ["rev-list", "--count", `${from}..${to}`])).trim());
  } catch {
    return 0;
  }
}

const shortSha = (sha: string): string => sha.slice(0, 7);

async function decidePillar(request: PillarRoundRequest, pillar: PillarId): Promise<PillarLine> {
  const run = (reason: string): PillarLine => ({ pillar, status: "run", reason, line: `${pillar}: run (${reason})` });
  if (request.force) return run("forced");

  const [candidate] = candidateRounds(request, pillar);
  if (candidate === undefined) return run("no earlier round has both configurations for every task and repeat");

  const patterns = [...pillarPaths(request.definitions, pillar), ...SHARED_PATHS];
  const oldCommits = [...new Set(candidate.records.flatMap((record) => record.harnessCommit ?? []))];
  for (const oldCommit of oldCommits) {
    const files = await changedFiles(request.harnessDir, oldCommit, request.harnessCommit);
    if (files === null) return run(`harness commit ${shortSha(oldCommit)} of ${candidate.roundId} is not in the history`);
    const changed = files.find((file) => patterns.some((pattern) => touches(file, pattern)));
    if (changed !== undefined) return run(`${changed} changed since ${candidate.roundId}`);
  }

  const oldest = oldCommits[0];
  const commitsAgo = await commitsBetween(request.harnessDir, oldest, request.harnessCommit);
  const reusedFrom: ReusedFrom = { roundId: candidate.roundId, harnessCommit: oldest, commitsAgo };
  return {
    pillar,
    status: "reused",
    reusedFrom,
    line: `${pillar}: reused from ${candidate.roundId} (harness ${shortSha(oldest)}, ${commitsAgo} commit${commitsAgo === 1 ? "" : "s"} ago)`,
  };
}

/** Decide, per requested pillar, whether it runs or its matched pair from an earlier round stands. */
export async function decidePillarRound(request: PillarRoundRequest): Promise<PillarLine[]> {
  const lines: PillarLine[] = [];
  for (const pillar of request.pillars) lines.push(await decidePillar(request, pillar));
  return lines;
}

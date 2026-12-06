import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { PILLAR_IDS } from "../benchmark/pillars";
import { generatePillarConfiguration, offConfigurationName } from "../benchmark/pillar-round";
import { RECORD_SCHEMA_VERSION, writeRecord, type RunRecord } from "../benchmark/records";
import { benchmarkRun, type BenchmarkRunContext, type PlanResult } from "../benchmark/runner";
import type { Configuration } from "../benchmark/schema";
import { FIXTURE_PILLARS, git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";

let fx: BenchmarkFixture;
let benchmarksDir: string;
let seeded: string;

const FULL: Configuration = { name: "full", description: "everything on", off: [], model: "model-a", effort: "high", guardUsd: 3, agentCommand: ["agent", "{instruction}"] };

async function seed(): Promise<void> {
  const files: Record<string, unknown> = {
    "pillars.yaml": { pillars: FIXTURE_PILLARS },
    "configs/full.yaml": FULL,
    "configs/solo.yaml": { name: "solo", description: "another", off: [], agentCommand: ["agent"] },
    "tasks/find-port.yaml": {
      id: "find-port",
      kind: "question",
      description: "Finds the port",
      instruction: "Where is the port set?",
      sources: [{ repo: "harness", commit: "head", at: "." }],
      tags: ["smoke"],
      grader: { properties: [{ kind: "contains", text: "8080" }] },
    },
  };
  for (const [path, value] of Object.entries(files)) {
    await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
    await writeFile(join(benchmarksDir, path), stringify(value));
  }
}

function record(roundId: string, configuration: Configuration, harnessCommit: string, repeat = 1): RunRecord {
  return {
    schemaVersion: RECORD_SCHEMA_VERSION,
    roundId,
    runId: `find-port--${configuration.name}--r${repeat}`,
    planId: roundId,
    task: "find-port",
    configuration: configuration.name,
    configurationResolved: configuration,
    repeat,
    harnessCommit,
    startedAt: "2026-10-01T09:00:00.000Z",
    endedAt: "2026-10-01T09:01:00.000Z",
    outcome: "graded",
    answer: "8080",
    tokens: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 },
    wallMs: 60000,
    runDir: "/nowhere",
    figures: { toolCalls: { basis: "unmeasured" }, failedToolCalls: { basis: "unmeasured" }, redTestRuns: { basis: "unmeasured" }, claimedSuccessOnFail: { basis: "unmeasured" } },
  };
}

/** A round with the full configuration and, for each named pillar, its off configuration, at the given harness commit. */
async function writeRound(roundId: string, harnessCommit: string, pillars: readonly string[] = PILLAR_IDS, full: Configuration = FULL): Promise<void> {
  await writeRecord(benchmarksDir, record(roundId, full, harnessCommit));
  for (const pillar of pillars) {
    await writeRecord(benchmarksDir, record(roundId, generatePillarConfiguration(full, pillar as (typeof PILLAR_IDS)[number]), harnessCommit));
  }
}

async function commitFile(path: string, content = "changed\n"): Promise<string> {
  await mkdir(join(fx.harnessDir, path, ".."), { recursive: true });
  await writeFile(join(fx.harnessDir, path), content);
  git(fx.harnessDir, ["add", "-A"]);
  git(fx.harnessDir, ["commit", "-q", "-m", `change ${path}`]);
  return git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
}

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
  await seed();
  git(fx.harnessDir, ["add", "-A"]);
  git(fx.harnessDir, ["commit", "-q", "-m", "benchmarks"]);
  seeded = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
});
afterEach(async () => {
  await fx.cleanup();
});

const context = (): BenchmarkRunContext => ({
  benchmarksDir,
  harnessDir: fx.harnessDir,
  codebasesDir: fx.codebasesDir,
  runsRoot: fx.runsRoot,
  transcriptRoot: join(fx.base, "projects"),
});

const plan = async (input: Record<string, unknown> = {}): Promise<PlanResult["plan"]> =>
  ((await benchmarkRun({ tasks: ["find-port"], repeats: 1, ...input }, context())) as PlanResult).plan;

const statusOf = (planned: PlanResult["plan"]): Record<string, string> =>
  Object.fromEntries((planned.pillars ?? []).map((line) => [line.pillar, line.status]));

const ranConfigurations = (planned: PlanResult["plan"]): string[] => [...new Set(planned.runs.map((run) => run.configuration))];

describe("the pillar round plan", () => {
  it("is full plus one configuration per pillar, each copying full with that one pillar off, when nothing has run", async () => {
    const planned = await plan();
    expect(planned.configurations).toEqual(["full", ...PILLAR_IDS.map(offConfigurationName)]);
    expect(planned.runs).toHaveLength(7);
    expect(Object.values(statusOf(planned))).toEqual(PILLAR_IDS.map(() => "run"));
    expect(planned.pillars?.[0].line).toContain("no earlier round");

    const generated = generatePillarConfiguration(FULL, "memory");
    expect(generated).toEqual({ name: "off-memory", description: "full with the memory pillar off", off: ["memory"], model: "model-a", effort: "high", guardUsd: 3, agentCommand: ["agent", "{instruction}"] });
  });

  it("answers a request that names the pillars token the same as a bare request", async () => {
    expect((await plan({ configs: ["pillars"] })).configurations).toEqual((await plan()).configurations);
  });

  it("reuses every pair, naming the round, when the history is unchanged, and runs nothing", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    const planned = await plan();
    expect(Object.values(statusOf(planned))).toEqual(PILLAR_IDS.map(() => "reused"));
    expect(planned.pillars?.[0]).toMatchObject({ reusedFrom: { roundId: "round-20261001T090000-aaaaaa", harnessCommit: seeded, commitsAgo: 0 } });
    expect(planned.pillars?.[0].line).toBe(`${PILLAR_IDS[0]}: reused from round-20261001T090000-aaaaaa (harness ${seeded.slice(0, 7)}, 0 commits ago)`);
    expect(planned.runs).toEqual([]);
  });

  it("re-runs only the pillar whose path changed, plus full, and counts the commits since the reused round", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    await commitFile("assistant/memory/MEMORY.md", "- another fact\n");
    await commitFile("README.md", "new readme\n");

    const planned = await plan();
    expect(statusOf(planned)).toEqual({ ...Object.fromEntries(PILLAR_IDS.map((pillar) => [pillar, "reused"])), memory: "run" });
    expect(planned.pillars?.find((line) => line.pillar === "memory")?.reason).toContain("assistant/memory/MEMORY.md changed");
    expect(planned.pillars?.find((line) => line.pillar === "knowledge")?.reusedFrom?.commitsAgo).toBe(2);
    expect(ranConfigurations(planned)).toEqual(["full", "off-memory"]);
  });

  it("treats a change under a pillar's paths or its line-edit paths as that pillar's", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    await commitFile("domains/it/playbooks/report/SKILL.md", "---\nname: report\n---\nreport again\n");
    const planned = await plan();
    expect(statusOf(planned)).toMatchObject({ playbooks: "run", "model-routing": "run", memory: "reused" });
  });

  it("re-runs every pillar when a shared path changed", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    await commitFile("mcp-server/src/anything.ts", "export {};\n");
    const planned = await plan();
    expect(Object.values(statusOf(planned))).toEqual(PILLAR_IDS.map(() => "run"));
    expect(planned.pillars?.[0].reason).toContain("mcp-server/src/anything.ts changed");
    expect(ranConfigurations(planned)).toEqual(["full", ...PILLAR_IDS.map(offConfigurationName)]);
  });

  it("plans every pillar when forced, whatever the history", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    const planned = await plan({ force: true });
    expect(Object.values(statusOf(planned))).toEqual(PILLAR_IDS.map(() => "run"));
    expect(planned.pillars?.every((line) => line.reason === "forced")).toBe(true);
    await expect(plan({ force: "yes" })).rejects.toThrow(/Invalid force/);
  });

  it("takes both halves of a reused pair from one round, never mixing", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    // A later round with only some pairs: memory's pair there is incomplete, so memory stays with the older, complete round.
    await writeRound("round-20261002T090000-bbbbbb", seeded, ["knowledge"]);
    const planned = await plan();
    const byPillar = Object.fromEntries((planned.pillars ?? []).map((line) => [line.pillar, line.reusedFrom?.roundId]));
    expect(byPillar.knowledge).toBe("round-20261002T090000-bbbbbb");
    expect(byPillar.memory).toBe("round-20261001T090000-aaaaaa");
  });

  it("re-runs a pillar whose earlier pair was run on different footing", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded, PILLAR_IDS, { ...FULL, model: "model-b" });
    const planned = await plan();
    expect(Object.values(statusOf(planned))).toEqual(PILLAR_IDS.map(() => "run"));
  });

  it("re-runs a pillar when an earlier round did not cover every repeat of the request", async () => {
    await writeRound("round-20261001T090000-aaaaaa", seeded);
    const planned = await plan({ repeats: 2 });
    expect(Object.values(statusOf(planned))).toEqual(PILLAR_IDS.map(() => "run"));
  });

  it("narrows to full against the one pillar named, and keeps other configurations in the round", async () => {
    const planned = await plan({ configs: ["off-knowledge", "solo"] });
    expect(planned.configurations).toEqual(["full", "off-knowledge", "solo"]);
    expect(statusOf(planned)).toEqual({ knowledge: "run" });
  });

  it("refuses a pillar round with no full configuration to copy from", async () => {
    await writeFile(join(benchmarksDir, "configs", "full.yaml"), stringify({ ...FULL, name: "everything" }));
    await expect(plan()).rejects.toThrow(/full/);
  });
});

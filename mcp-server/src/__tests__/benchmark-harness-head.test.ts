import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { parseTask } from "../benchmark/schema";
import { readRecords } from "../benchmark/records";
import { benchmarkRun, type BenchmarkRunContext, type PlanResult, type RoundResult } from "../benchmark/runner";
import { FIXTURE_PILLARS, git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { openInstall } from "./helpers/open-sessions";

const STUB = join(__dirname, "fixtures", "benchmark", "stub-agent.mjs");

let fx: BenchmarkFixture;
let benchmarksDir: string;
let transcriptRoot: string;

const taskText = (harnessCommit: string): string =>
  stringify({
    id: "find-port",
    kind: "question",
    description: "Finds the port",
    instruction: "Where is the port set?",
    sources: [
      { repo: "harness", commit: harnessCommit, at: "." },
      { repo: "shop", commit: fx.shopCommit, at: "codebases/shop" },
    ],
    tags: ["smoke"],
    grader: { properties: [{ kind: "contains", text: "8080" }] },
  });

async function seed(harnessCommit: string): Promise<void> {
  const files: Record<string, string> = {
    "pillars.yaml": stringify({ pillars: FIXTURE_PILLARS }),
    "tasks/find-port.yaml": taskText(harnessCommit),
    "configs/stub.yaml": stringify({ name: "stub", description: "stub", off: [], agentCommand: ["node", STUB, "{instruction}"] }),
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(benchmarksDir, path, ".."), { recursive: true });
    await writeFile(join(benchmarksDir, path), text);
  }
}

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  benchmarksDir = join(fx.harnessDir, "domains", "it", "benchmarks");
  transcriptRoot = join(fx.base, "home", ".claude", "projects");
});
afterEach(async () => {
  await fx.cleanup();
});

const context = (): BenchmarkRunContext => ({
  benchmarksDir,
  harnessDir: fx.harnessDir,
  codebasesDir: fx.codebasesDir,
  runsRoot: fx.runsRoot,
  transcriptRoot,
  install: openInstall(join(fx.base, "install")),
  agentEnvironment: { STUB_TRANSCRIPT_ROOT: transcriptRoot },
});

const plan = async (): Promise<PlanResult> =>
  (await benchmarkRun({ tasks: ["find-port"], configs: ["stub"], repeats: 1 }, context())) as PlanResult;

describe("harness at head", () => {
  it("resolves head to the harness HEAD and stores the resolved sources in the plan", async () => {
    await seed("head");
    const { plan: planned } = await plan();
    expect(planned.runs[0].sources).toEqual([
      { repo: "harness", commit: fx.harnessCommit, at: "." },
      { repo: "shop", commit: fx.shopCommit, at: "codebases/shop" },
    ]);
  });

  it("runs exactly the stored sources even if the task file changed after planning", async () => {
    await seed("head");
    const { plan: planned } = await plan();
    await writeFile(join(benchmarksDir, "tasks", "find-port.yaml"), taskText("head").replace(fx.shopCommit, "a".repeat(40)));

    const result = (await benchmarkRun({ planId: planned.planId }, context())) as RoundResult;
    expect(result.runs[0]).toMatchObject({ outcome: "graded", pass: true });
    const [record] = await readRecords(benchmarksDir);
    expect(record.harnessCommit).toBe(fx.harnessCommit);
  });

  it("still refuses a plan once the harness commit has moved", async () => {
    await seed("head");
    const { plan: planned } = await plan();
    await writeFile(join(fx.harnessDir, "moved.txt"), "x");
    git(fx.harnessDir, ["add", "moved.txt"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "move"]);
    await expect(benchmarkRun({ planId: planned.planId }, context())).rejects.toThrow(/harness commit moved/);
  });

  it("refuses head on a codebase source by name", () => {
    const text = taskText("head").replace(fx.shopCommit, "head");
    const { problems } = parseTask(text, "find-port.yaml");
    expect(problems[0]).toContain("sources.1.commit");
    expect(problems[0]).toContain("only a harness source may use commit: head");
  });
});

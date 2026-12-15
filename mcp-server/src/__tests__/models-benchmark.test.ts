import { existsSync, mkdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { readRecords } from "../benchmark/records";
import { planRound, runRound, type BenchmarkRunContext } from "../benchmark/runner";
import type { ModelInstall, SpendingCheck } from "../models/session";
import { FIXTURE_PILLARS, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

const ADDRESS = "https://gateway.example.com";

let fx: BenchmarkFixture;
let fake: FakeClaude;
let root: string;

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
  fake = makeFakeClaude(fx.base);
  root = join(fx.base, "install");
  const credentialFile = join(fx.base, "credential");
  mkdirSync(root, { recursive: true });
  await writeFile(credentialFile, "invented-credential", { mode: 0o600 });
  const models = { signIn: "gateway", credentialFile, credentialKind: "bearer", address: ADDRESS, confirmedAddress: ADDRESS, names: { light: "small", standard: "medium", frontier: "large" } };
  await writeFile(join(root, "config.json"), JSON.stringify({ models }));

  const agentCommand = [fake.program, "-p", "{instruction}", "--model={model}"];
  const files: Record<string, unknown> = {
    "pillars.yaml": { pillars: FIXTURE_PILLARS },
    "tasks/find-port.yaml": {
      id: "find-port",
      kind: "question",
      description: "Finds the port",
      instruction: "Where is the port set?",
      sources: [{ repo: "harness", commit: fx.harnessCommit, at: "." }],
      tags: ["smoke"],
      grader: { properties: [{ kind: "contains", text: "8080" }] },
    },
    "configs/plain.yaml": { name: "plain", description: "names no model", off: [], agentCommand },
    "configs/named.yaml": { name: "named", description: "names its model", off: [], agentCommand, model: "exactly-this" },
  };
  for (const [path, value] of Object.entries(files)) {
    const file = join(benchmarksDir(), path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, stringify(value));
  }
});
afterEach(() => fx.cleanup());

const benchmarksDir = (): string => join(fx.harnessDir, "domains", "it", "benchmarks");

function context(checkSpending?: SpendingCheck): BenchmarkRunContext {
  const install: ModelInstall = { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX, ...(checkSpending === undefined ? {} : { checkSpending }) };
  return { benchmarksDir: benchmarksDir(), harnessDir: fx.harnessDir, codebasesDir: fx.codebasesDir, runsRoot: fx.runsRoot, transcriptRoot: join(fx.base, "transcripts"), install };
}

const plan = async (configs: string[], repeats: number): Promise<string> => (await planRound({ tasks: ["find-port"], configs, repeats }, context())).plan.planId;

describe("a benchmark round on a gateway", () => {
  it("gives each run a keeper of the gateway and its names, and keeps the model a configuration names", async () => {
    const result = await runRound(await plan(["plain", "named"], 1), context());
    expect(result.runs.map((run) => run.outcome)).toEqual(["graded", "graded"]);
    const [plain, named] = fake.calls();
    for (const call of [plain, named]) expect(call.environment).toMatchObject({ ANTHROPIC_BASE_URL: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/), ANTHROPIC_DEFAULT_HAIKU_MODEL: "small", ANTHROPIC_DEFAULT_SONNET_MODEL: "medium" });
    expect(plain.argv).toContain("--model=");
    expect(named.argv).toContain("--model=exactly-this");
  });

  it("refused at its first run leaves nothing behind, and the same plan runs later", async () => {
    const planId = await plan(["plain"], 2);
    const refused = await runRound(planId, context(() => "nothing is left"));
    expect(refused).toMatchObject({ runs: [], stopped: { rule: "model-spending", reason: "nothing is left", notStarted: ["find-port--plain--r1", "find-port--plain--r2"] } });
    expect(fake.calls()).toEqual([]);
    expect(await readRecords(benchmarksDir())).toEqual([]);
    expect(existsSync(join(fx.runsRoot, planId))).toBe(false);

    const later = await runRound(planId, context());
    expect(later.runs).toHaveLength(2);
    expect(later).not.toHaveProperty("stopped");
  });

  it("refused at its second run keeps the first, with the reason and no record of the second", async () => {
    const planId = await plan(["plain"], 3);
    let asked = 0;
    const result = await runRound(planId, context(() => (++asked > 1 ? "nothing is left" : undefined)));
    expect(result).toMatchObject({ runs: [{ repeat: 1, outcome: "graded" }], stopped: { rule: "model-spending", notStarted: ["find-port--plain--r2", "find-port--plain--r3"] } });
    const records = await readRecords(benchmarksDir());
    expect(records.map((record) => record.runId)).toEqual(["find-port--plain--r1"]);
    expect(existsSync(join(fx.runsRoot, planId, "find-port--plain--r1"))).toBe(true);
    expect(existsSync(join(fx.runsRoot, planId, "find-port--plain--r2"))).toBe(false);
    expect(await readFile(join(result.recordsDir, "find-port--plain--r1.json"), "utf-8")).not.toContain("invented-credential");
  });
});

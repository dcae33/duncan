import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { gradingCopyOf, type CodeGrade } from "../benchmark/grade-code";
import { listLiveRuns, stopLiveRuns } from "../benchmark/live-runs";
import { readRecords, type RunRecord } from "../benchmark/records";
import { planRound, runRound } from "../benchmark/runner";
import { parseTask } from "../benchmark/schema";
import { checkTask, hashTaskText } from "../benchmark/task-check";
import { TOTAL_SOURCE, makeCodebase, makeComparisonFixture, totalTask, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";

/** A code task graded in more than one repository, in a copy of the run directory. */

let fixture: ComparisonFixture;
let billing: { baseCommit: string; shippedCommit: string };
let probeLog: string;

/** Notes which hidden tests it sees, then adds the total to the repositories its configuration names. */
const agentFor = (repositories: string[]): string => `const fs = require("node:fs");
const seen = ["codebases/shop/test/total.test.js", "codebases/billing/test/total.test.js"].filter((path) => fs.existsSync(path));
fs.writeFileSync(${JSON.stringify(probeLog)}, JSON.stringify(seen));
for (const name of ${JSON.stringify(repositories)}) fs.writeFileSync("codebases/" + name + "/src/total.js", ${JSON.stringify(TOTAL_SOURCE)});
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", usage: { input_tokens: 5, output_tokens: 5 } }));
`;

const severalTask = (also: Record<string, unknown> = {}): Record<string, unknown> => {
  const task = totalTask(fixture) as { sources: unknown[]; grader: Record<string, unknown> };
  return {
    ...task,
    sources: [...task.sources, { repo: "billing", commit: billing.baseCommit, at: "codebases/billing" }],
    grader: { ...task.grader, also: [{ repo: "billing", shippedCommit: billing.shippedCommit, hiddenTests: ["test/total.test.js"], command: "node test/total.test.js", ...also }] },
  };
};

beforeEach(() => {
  fixture = makeComparisonFixture();
  billing = makeCodebase(join(fixture.root, "codebases", "billing"));
  probeLog = join(fixture.base, "probe.json");
  writeFiles(join(fixture.root, "sides", "plain", "common"), { "notes.md": "x\n" });
  for (const [name, repositories] of Object.entries({ both: ["shop", "billing"], "shop-only": ["shop"] })) {
    const agent = join(fixture.base, `${name}.cjs`);
    writeFileSync(agent, agentFor(repositories));
    fixture.place(`configs/${name}.yaml`, { name, description: name, off: [], start: "sides/plain", agentCommand: ["node", agent] });
  }
  fixture.place("tasks/add-total.yaml", severalTask());
});
afterEach(() => fixture.cleanup());

const check = () => checkTask({ task: "add-total" }, fixture.context());

async function recordOf(configuration: string): Promise<RunRecord> {
  const { plan } = await planRound({ tasks: ["add-total"], configs: [configuration], repeats: 1 }, fixture.context());
  await runRound(plan.planId, fixture.context());
  return (await readRecords(fixture.benchmarksDir)).find((record) => record.roundId === plan.planId)!;
}

describe("a task graded in two repositories", () => {
  it("passes when each does", async () => {
    await check();
    const { grade } = await recordOf("both");
    expect(grade).toMatchObject({ kind: "code", pass: true, exitCode: 0, parts: [{ repo: "shop", pass: true }, { repo: "billing", pass: true }] });
  });

  it("fails when one does, and names it", async () => {
    await check();
    const { grade } = await recordOf("shop-only");
    expect(grade).toMatchObject({ pass: false, exitCode: 1, parts: [{ repo: "shop", pass: true }, { repo: "billing", pass: false, hiddenTests: ["test/total.test.js"] }] });
    expect((grade as CodeGrade).outputTail).toContain("total is not a function");
  });

  it("has no hidden test in the run directory, before or after the grade, nor a copy of it left", async () => {
    await check();
    const record = await recordOf("both");
    expect(JSON.parse(readFileSync(probeLog, "utf-8"))).toEqual([]);
    for (const name of ["shop", "billing"]) expect(existsSync(join(record.runDir, "codebases", name, "test"))).toBe(false);
    const diff = readFileSync(join(record.runDir, "agent.diff"), "utf-8");
    for (const name of ["shop", "billing"]) expect(diff).toContain(`codebases/${name}/src/total.js`);
    expect(diff).not.toContain("total.test.js");
    expect(readdirSync(fixture.runsRoot).filter((name) => name.startsWith(".grading"))).toEqual([]);
  });

  it("links the dependencies each part names, and keeps them linked in the graded copy", async () => {
    for (const name of ["shop", "billing"]) writeFiles(join(fixture.root, "codebases", name), { "node_modules/adder/index.js": "" });
    const command = "test -L node_modules && node -e \"require('adder')\" && node test/total.test.js";
    const task = severalTask({ command, linkDependencies: ["node_modules"] }) as { grader: Record<string, unknown> };
    fixture.place("tasks/add-total.yaml", { ...task, grader: { ...task.grader, command }, linkDependencies: ["node_modules"] });
    expect(await check()).toMatchObject({ verdict: "measures" });
    expect((await recordOf("both")).grade).toMatchObject({ pass: true });
  });
});

describe("a run that is being graded", () => {
  it("is listed as live and can be stopped, though its command works in the copy", async () => {
    await check();
    const { plan } = await planRound({ tasks: ["add-total"], configs: ["both"], repeats: 1 }, fixture.context());
    const held = totalTask(fixture, { grader: { ...(severalTask() as { grader: Record<string, unknown> }).grader, command: "sleep 600", also: [] } });
    fixture.place("tasks/add-total.yaml", held);
    const checkFile = join(fixture.benchmarksDir, "checks", "add-total.json");
    writeFileSync(checkFile, JSON.stringify({ ...JSON.parse(readFileSync(checkFile, "utf-8")), taskHash: hashTaskText(readFileSync(join(fixture.benchmarksDir, "tasks", "add-total.yaml"), "utf-8")) }));

    const round = runRound(plan.planId, fixture.context());
    let live = await listLiveRuns(fixture.runsRoot);
    for (const end = Date.now() + 30_000; !(live.length === 1 && existsSync(gradingCopyOf(join(fixture.runsRoot, live[0].round, live[0].run)))) && Date.now() < end; ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      live = await listLiveRuns(fixture.runsRoot);
    }
    expect(live).toMatchObject([{ run: "add-total--both--r1", verified: true }]);
    expect((await stopLiveRuns(fixture.runsRoot)).stopped).toHaveLength(1);
    expect((await round).runs).toMatchObject([{ outcome: "graded", pass: false }]);
  }, 60_000);
});

describe("the check of a task graded in two repositories", () => {
  it("proves each part at its base and as shipped", async () => {
    expect(await check()).toMatchObject({ verdict: "measures", parts: [{ repo: "shop", base: { exitCode: 1 }, shipped: { exitCode: 0 } }, { repo: "billing", base: { exitCode: 1 }, shipped: { exitCode: 0 } }] });
  });

  it("refuses the task when one part measures nothing, and names it", async () => {
    fixture.place("tasks/add-total.yaml", severalTask({ command: "true" }));
    expect(await check()).toMatchObject({ verdict: "refused", reason: expect.stringMatching(/^in billing, the hidden tests already pass at the base/) });
  });
});

describe("the parts of a grader", () => {
  const problems = (also: Record<string, unknown>): string[] => parseTask(stringify(severalTask(also)), "add-total.yaml").problems;

  it("each name a source at a sha, and each another", () => {
    expect(problems({})).toEqual([]);
    expect(problems({ repo: "orders" })[0]).toContain("must name one of the task's sources");
    expect(problems({ repo: "shop" })[0]).toContain("named once");
  });
});

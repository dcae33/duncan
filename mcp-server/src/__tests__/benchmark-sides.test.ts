import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRecords } from "../benchmark/records";
import { buildRoundReport, renderRoundReportText } from "../benchmark/report";
import { loadPlan, planRound, runRound, type RoundPlan } from "../benchmark/runner";
import { parseConfiguration, parseTask } from "../benchmark/schema";
import { checkTask } from "../benchmark/task-check";
import { git } from "./helpers/benchmark-fixture";
import { TOTAL_SOURCE, makeComparisonFixture, totalTask, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";

/** A round between two prepared folders, on a root that is no repository, with a stand-in for the agent. */

let fixture: ComparisonFixture;
let hooked: string;
let plain: string;

/** Adds the total where there is a codebase, and answers with what its side says. */
const AGENT = `const fs = require("node:fs");
if (fs.existsSync("codebases/shop")) fs.writeFileSync("codebases/shop/src/total.js", ${JSON.stringify(TOTAL_SOURCE)});
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "Orders close at 18:00: " + fs.readFileSync("side.txt", "utf-8"), usage: { input_tokens: 5, output_tokens: 5 } }));
`;

const HOOK = 'bash "$CLAUDE_PROJECT_DIR/.claude/hooks/greet.sh"';

beforeEach(() => {
  fixture = makeComparisonFixture();
  const agent = join(fixture.base, "agent.cjs");
  writeFileSync(agent, AGENT);
  hooked = join(fixture.base, "sides", "hooked");
  plain = join(fixture.root, "sides", "plain");
  writeFiles(join(hooked, "common"), {
    "side.txt": "hooked",
    "notes/orders.md": "Orders close at 17:00.\n",
    ".gitignore": "/codebases/*\n!/codebases/README.md\n",
    ".claude/hooks/greet.sh": "#!/usr/bin/env bash\n",
    ".claude/settings.json": JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: HOOK }] }] },
      permissions: { allow: ["Read(../**)", "Bash(ls:*)"], deny: ["Bash(git commit:*)", "Read(notes/private.md)"] },
    }),
    ".claude/settings.local.json": JSON.stringify({ permissions: { allow: ["Read(//**)"] } }),
    ".claude/skills/benchmark/SKILL.md": "wrapper\n",
    "workspaces/main/benchmarks/tasks/add-total.yaml": "the answers\n",
  });
  writeFiles(join(hooked, "tasks", "find-close"), { "notes/orders.md": "Orders close at 18:00.\n" });
  writeFiles(join(plain, "common"), { "side.txt": "plain", "orders.md": "Orders close at 18:00.\n" });
  fixture.place("configs/hooked.yaml", { name: "hooked", description: "notes with a hook", off: [], start: hooked, agentCommand: ["node", agent] });
  // Named from the root.
  fixture.place("configs/plain.yaml", { name: "plain", description: "a folder of notes", off: [], start: "sides/plain", agentCommand: ["node", agent] });
  fixture.place("configs/bare.yaml", { name: "bare", description: "no start", off: [], agentCommand: ["node", agent] });
  fixture.place("tasks/find-close.yaml", {
    id: "find-close",
    kind: "question",
    description: "Finds when orders close",
    instruction: "When do orders close?",
    grader: { properties: [{ kind: "contains", text: "18:00" }] },
  });
  fixture.place("tasks/add-total.yaml", totalTask(fixture));
});
afterEach(() => fixture.cleanup());

const planned = async (configs: string[] = ["hooked", "plain"], tasks: string[] = ["find-close"]): Promise<RoundPlan> =>
  (await planRound({ tasks, configs, repeats: 1 }, fixture.context())).plan;

const messageOf = (attempt: Promise<unknown>): Promise<string> =>
  attempt.then(
    () => "",
    (error: Error) => error.message,
  );

describe("a round whose configurations have a start", () => {
  it("gives each run its side, the task's own files over it and the exported code, on a root that is no repository", async () => {
    await checkTask({ task: "add-total" }, fixture.context());
    const plan = await planned(["hooked", "plain"], ["find-close", "add-total"]);
    expect(plan).toMatchObject({ engineVersion: "1.2.3", sides: [{ configuration: "hooked", start: hooked }, { configuration: "plain", start: plain }] });
    expect(plan).not.toHaveProperty("harnessCommit");

    const result = await runRound(plan.planId, fixture.context());
    expect(result.runs.map((run) => [run.task, run.configuration, run.pass])).toEqual([
      ["find-close", "hooked", true],
      ["find-close", "plain", true],
      ["add-total", "hooked", true],
      ["add-total", "plain", true],
    ]);
    const records = await readRecords(fixture.benchmarksDir);
    for (const record of records) {
      expect(record.engineVersion).toBe("1.2.3");
      expect(record).not.toHaveProperty("harnessCommit");
    }
    const runDir = (task: string, configuration: string): string => records.find((record) => record.task === task && record.configuration === configuration)!.runDir;

    expect(readFileSync(join(runDir("find-close", "hooked"), "notes", "orders.md"), "utf-8")).toBe("Orders close at 18:00.\n");
    expect(readFileSync(join(runDir("add-total", "hooked"), "notes", "orders.md"), "utf-8")).toBe("Orders close at 17:00.\n");
    expect(existsSync(join(runDir("find-close", "plain"), "notes"))).toBe(false);
    for (const configuration of ["plain", "hooked"]) expect(readFileSync(join(runDir("add-total", configuration), "agent.diff"), "utf-8")).toContain("codebases/shop/src/total.js");
    expect(renderRoundReportText(await buildRoundReport({}, { benchmarksDir: fixture.benchmarksDir, budgetTokens: null }))).toContain("engine 1.2.3");
  }, 60_000);

  it("makes the settings from the side's own: its hooks and command rules, and paths of the run directory alone", async () => {
    const plan = await planned(["hooked"]);
    await runRound(plan.planId, fixture.context());
    const [record] = await readRecords(fixture.benchmarksDir);
    const settings = JSON.parse(readFileSync(join(record.runDir, ".claude", "settings.json"), "utf-8"));
    expect(settings.hooks.SessionStart[0].hooks[0].command).toBe(HOOK);
    expect(settings.permissions.allow).toEqual(expect.arrayContaining(["Bash(ls:*)", `Read(/${record.runDir}/**)`]));
    expect(settings.permissions.allow).not.toContain("Read(../**)");
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Bash(git commit:*)", "Bash(*benchmark-run*)"]));
    expect(settings.permissions.deny).not.toContain("Read(notes/private.md)");
    for (const path of [".claude/settings.local.json", ".claude/skills/benchmark", "workspaces/main/benchmarks"]) expect(existsSync(join(record.runDir, path))).toBe(false);
  }, 60_000);

  it("leaves a repository inside a side out, so that the run directory is one of its own", async () => {
    git(join(plain, "common"), ["init", "-q", "-b", "main"]);
    const plan = await planned(["plain"]);
    await runRound(plan.planId, fixture.context());
    const [record] = await readRecords(fixture.benchmarksDir);
    expect(git(record.runDir, ["log", "--format=%s"])).toBe("baseline\n");
  }, 60_000);
});

describe("what a plan with a start is refused for", () => {
  const refusal = (configs?: string[], tasks?: string[]): Promise<string> => messageOf(planned(configs, tasks));

  it("names a start that is not there, or has no common", async () => {
    const missing = join(fixture.base, "nowhere");
    fixture.place("configs/lost.yaml", { name: "lost", description: "no folder", off: [], start: missing });
    expect(await refusal(["lost"])).toContain(`${missing} is not a folder`);
    mkdirSync(missing);
    expect(await refusal(["lost"])).toContain(`${join(missing, "common")} is not a folder`);
  });

  it.each([
    ["out of the start", "../../elsewhere"],
    ["from what every run gets into a task's files", "../tasks/find-close/orders.md"],
    ["by an absolute path", "/usr"],
  ])("names a link that leads %s", async (_case, target) => {
    const link = join(plain, "common", "link.md");
    symlinkSync(target, link);
    expect(await refusal()).toContain(`${link} is a link that leads out of the start`);
  });

  it("names a file on the list of secrets files", async () => {
    writeFiles(join(plain, "common"), { "shop.key": "a placeholder, not a key\n" });
    expect(await refusal()).toContain(`${join(plain, "common", "shop.key")} is on the list of secrets files`);
  });

  it("names a link whose words stay inside and which leaves by another link", async () => {
    mkdirSync(join(plain, "common", "a", "b"), { recursive: true });
    symlinkSync("..", join(plain, "common", "a", "up"));
    symlinkSync("../../a/up/../outside.md", join(plain, "common", "a", "b", "link.md"));
    writeFileSync(join(plain, "outside.md"), "x");
    expect(await refusal()).toContain("link.md is a link that leads out of the start");
  });

  it("takes a link that stays inside", async () => {
    symlinkSync("orders.md", join(plain, "common", "same.md"));
    expect(await refusal()).toBe("");
  });

  it("refuses a task without a source for a configuration without a start", async () => {
    expect(await refusal(["plain", "bare"])).toContain('Task "find-close" has no sources, so configuration "bare"');
  });

  it("refuses a round with a harness source on a root that is no repository, as before", async () => {
    fixture.place("tasks/find-close.yaml", { id: "find-close", kind: "question", description: "x", instruction: "x", sources: [{ repo: "harness", commit: "head", at: "." }], grader: { properties: [{ kind: "contains", text: "18:00" }] } });
    expect(await refusal(["bare"])).toContain("is not a git repository with a commit");
  });

  it("joins no pillar round and switches no pillar off", async () => {
    expect(parseConfiguration("name: a\ndescription: x\noff: [memory]\nstart: sides/a\n", "a.yaml").problems[0]).toContain("switches no pillar off");
    fixture.place("configs/full.yaml", { name: "full", description: "x", off: [], start: hooked });
    expect(await refusal(["full"])).toContain("joins no pillar round");
    expect(await refusal(["pillars"])).toContain("joins no pillar round");
  });

  it("still refuses an empty list of sources in a task's file", () => {
    expect(parseTask("id: a\nkind: question\ndescription: x\ninstruction: x\nsources: []\ngrader:\n  properties:\n    - { kind: contains, text: x }\n", "a.yaml").problems[0]).toContain("nothing to read");
  });
});

describe("a plan whose footing moved", () => {
  const refused = (plan: RoundPlan, engineVersion = "1.2.3"): Promise<string> => messageOf(loadPlan(plan.planId, fixture.context({ engineVersion })));

  it("is stale after a side changed", async () => {
    const plan = await planned();
    expect(await refused(plan)).toBe("");
    writeFileSync(join(plain, "common", "orders.md"), "Orders close at 19:00.\n");
    expect(await refused(plan)).toContain(`is stale: ${plain}`);
    await expect(runRound(plan.planId, fixture.context())).rejects.toThrow("is stale");
  });

  it("is stale after the engine in use changed", async () => {
    expect(await refused(await planned(), "1.2.4")).toContain("is stale: the engine in use changed from 1.2.3 to 1.2.4");
  });

  it("is stale after a configuration names another start", async () => {
    const plan = await planned(["plain"]);
    fixture.place("configs/plain.yaml", { name: "plain", description: "a folder of notes", off: [], start: hooked });
    await expect(runRound(plan.planId, fixture.context())).rejects.toThrow("is stale");
  });
});

import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRecords, type RunRecord } from "../benchmark/records";
import { buildRoundReport, renderRoundReportText } from "../benchmark/report";
import { buildRunSettings } from "../benchmark/run-dir";
import { planRound, runRound, type PlanResult } from "../benchmark/runner";
import { checkTask } from "../benchmark/task-check";
import { LIMIT_DENIALS } from "../models/limit";
import { secretDenials } from "../secrets/list";
import { TOTAL_SOURCE, commitAll, makeComparisonFixture, totalTask, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";

/** The faults a comparison met in its runner, each of which made it measure the runner and not the sides. */

let fixture: ComparisonFixture;

beforeEach(() => {
  fixture = makeComparisonFixture();
});
afterEach(() => fixture.cleanup());

const messageOf = (attempt: Promise<unknown>): Promise<string> =>
  attempt.then(
    () => "",
    (error: Error) => error.message,
  );

describe("the denial of the runner's own command", () => {
  const RUN_DIR = "/home/person/.cache/duncan/benchmark-runs/round-1/find-close--plain--r1";

  const denialsFor = (runDir: string): string[] => (buildRunSettings({}, runDir, [], {}).permissions as { deny: string[] }).deny;

  /** A rule for commands as the CLI reads it, seen with the real one: a backslash keeps a sign of the rule, then of its pattern, and a star stands for anything. */
  function matcherOf(rule: string): RegExp {
    const pattern = rule.slice("Bash(".length, -1).replace(/\\([\\()])/g, "$1");
    const source = [...pattern.matchAll(/\\[\\*]|[\s\S]/g)].map(([sign]) => (sign === "*" ? "[\\s\\S]*" : sign.slice(-1).replace(/[\\^$.*+?()[\]{}|]/, "\\$&"))).join("");
    return new RegExp(`^${source}$`);
  }

  const isDenied = (command: string, runDir = RUN_DIR): boolean =>
    denialsFor(runDir).some((rule) => rule.startsWith("Bash(") && matcherOf(rule).test(command));

  it.each([
    `ls ${RUN_DIR}`,
    `cat '${RUN_DIR}/notes/orders.md'`,
    `cat "${RUN_DIR}/notes/orders.md" | head -5`,
    `cd ${RUN_DIR} && node codebases/shop/test/total.test.js`,
    "ls ~/.cache/duncan/benchmark-runs/round-1",
  ])("lets a command pass that names a file of the run by its full path: %s", (command) => {
    expect(isDenied(command)).toBe(false);
  });

  it("lets the full path pass in a folder of another name that holds the command's", () => {
    for (const runDir of ["/srv/benchmark-run/round-1/a--b--r1", "/srv/my-benchmark-running/round-1/a--b--r1", "/srv/rounds/round-1/benchmark-run-docs--b--r1"]) {
      expect([runDir, isDenied(`cat ${runDir}/a.md`, runDir)]).toEqual([runDir, false]);
      expect([runDir, isDenied("./duncan benchmark-run '{}'", runDir)]).toEqual([runDir, true]);
    }
  });

  it.each([
    "node mcp-server/dist/cli.js benchmark-run",
    `node mcp-server/dist/cli.js benchmark-run '{"planId":"x"}'`,
    "./duncan benchmark-run\t'{}'",
    `./duncan "benchmark-run" '{}'`,
    "./duncan 'benchmark-run' '{}'",
    `./duncan benchmark-run"" '{}'`,
    "./duncan benchmark-run\\\n '{}'",
    "./duncan benchmark-run\n",
    "./duncan benchmark-run<input.json",
    "./duncan benchmark-run>out.txt",
    "true;./duncan benchmark-run;true",
    "echo $(./duncan benchmark-run)",
    "echo `./duncan benchmark-run`",
    "./duncan benchmark-run&",
    "./duncan benchmark-run|cat",
    "./duncan benchmark-run$NOTHING '{}'",
    "command=benchmark-run; ./duncan $command '{}'",
    "command=benchmark-runs; ./duncan ${command%s} '{}'",
    "command=benchmark-runX; ./duncan ${command%X} '{}'",
    `cat ${RUN_DIR}/a.md; ./duncan benchmark-run '{}'`,
    `cd ${RUN_DIR} && ./duncan benchmark-run`,
  ])("holds for the command however it is written: %j", (command) => {
    expect(isDenied(command)).toBe(true);
  });

  it("holds before every sign but the one that goes on with the folder's name", () => {
    const signs = ["\t", "\n", ...Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index))];
    expect(signs.filter((sign) => !isDenied(`./duncan benchmark-run${sign}x`))).toEqual([]);
    expect(signs.filter((sign) => !isDenied(`./duncan benchmark-runs${sign}x`))).toEqual(["/"]);
  });

  it("leaves every other denial as it was", () => {
    expect(denialsFor(RUN_DIR)).toEqual(expect.arrayContaining(["Bash(git push:*)", ...LIMIT_DENIALS, ...secretDenials()]));
    expect(denialsFor("/srv/rounds/round-1/a--b--r1")).toEqual(["Bash(*benchmark-run*)", "Bash(git push:*)", ...LIMIT_DENIALS, ...secretDenials()]);
  });
});

describe("the check of a code task", () => {
  const TEST_WITH = (file: string): string => `require("node:fs").readFileSync(${JSON.stringify(file)});\nrequire("node:assert").equal(require("../src/total.js").total([1, 2]), 3);\n`;

  /** A codebase whose base holds the files given, and whose shipped change comes with a test that reads one of them. */
  function placeTask(baseFiles: Record<string, string>, readByTest: string, extra: Record<string, unknown> = {}, shippedFiles: Record<string, string> = {}): void {
    writeFiles(fixture.shopDir, { ...baseFiles, "src/total.js": "module.exports = {};\n" });
    const baseCommit = commitAll(fixture.shopDir, "base of the task");
    writeFiles(fixture.shopDir, { ...shippedFiles, "src/total.js": TOTAL_SOURCE, "test/total.test.js": TEST_WITH(readByTest) });
    const shippedCommit = commitAll(fixture.shopDir, "ship the task");
    fixture.place("tasks/add-total.yaml", totalTask({ baseCommit, shippedCommit }, extra));
  }

  const check = () => checkTask({ task: "add-total" }, fixture.context());

  it("refuses a task whose hidden test needs an image no run is given, and takes it when the task keeps the image", async () => {
    placeTask({ "assets/logo.png": "an image" }, "assets/logo.png");
    expect(await check()).toMatchObject({ verdict: "refused", reason: expect.stringContaining("do not pass at the shipped commit") });

    placeTask({ "assets/logo.png": "another image" }, "assets/logo.png", { keepMedia: ["codebases/shop/assets/*.png"] });
    expect(await check()).toMatchObject({ verdict: "measures" });
  });

  it("refuses a task whose hidden test needs a file the task leaves out of its runs", async () => {
    placeTask({ "docs/prices.json": "{}\n" }, "docs/prices.json", { omit: ["codebases/shop/docs/"] });
    expect(await check()).toMatchObject({ verdict: "refused" });
  });

  it("keeps what the shipped change adds where the task leaves files out, since a run can add it too", async () => {
    placeTask({ "docs/old.json": "{}\n" }, "docs/new.json", { omit: ["codebases/shop/docs/*.json"] }, { "docs/new.json": "{}\n" });
    expect(await check()).toMatchObject({ verdict: "measures" });
  });
});

/** Stands in for the CLI and starts a helper agent each turn, recorded as the host does it: in a file of its own, and not in the usage the session reports. */
const HELPED_AGENT = `const fs = require("node:fs");
const path = require("node:path");
const [mode, ...options] = process.argv.slice(2);
const resumed = options.find((text) => text.startsWith("--resume="))?.slice("--resume=".length);
const session = resumed ?? "helped-" + require("node:crypto").randomUUID();
const folder = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME, ".claude"), "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
const file = path.join(folder, session + ".jsonl");
const turn = fs.existsSync(file) ? 2 : 1;
const write = (target, records) => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.appendFileSync(target, records.map((record) => JSON.stringify({ sessionId: session, cwd: process.cwd(), timestamp: new Date().toISOString(), ...record }) + "\\n").join(""));
};
const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const call = "call-" + turn;
if (mode !== "untold") write(file, [
  { type: "user", message: { role: "user", content: "question" } },
  { type: "assistant", message: { id: "main-" + turn, role: "assistant", usage, content: [mode === "alone" ? { type: "text", text: "looking" } : { type: "tool_use", id: call, name: "Agent", input: { description: "look", prompt: "look", subagent_type: "general-purpose" } }] } },
  ...(mode === "alone" ? [] : [{ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: "found", ...(mode === "refused" ? { is_error: true } : {}) }] } }]),
]);
if (mode === "helped") {
  const subagents = path.join(folder, session, "subagents");
  write(path.join(subagents, "agent-h" + turn + ".jsonl"), [
    { type: "user", agentId: "h" + turn, isSidechain: true, message: { role: "user", content: "look" } },
    { type: "assistant", agentId: "h" + turn, isSidechain: true, message: { id: "helper-" + turn, role: "assistant", usage: { ...usage, input_tokens: 1000, output_tokens: 7 }, content: [{ type: "text", text: "found" }] } },
  ]);
  fs.writeFileSync(path.join(subagents, "agent-h" + turn + ".meta.json"), JSON.stringify({ agentType: "general-purpose", toolUseId: call }));
}
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: turn === 2 || options.includes("right") ? "Orders close at 18:00." : "I do not know.", session_id: session, total_cost_usd: 0.1 * turn, usage }));
`;

describe("the tokens of the helper agents a run started", () => {
  async function recordOf(mode: string, isRight = true, task: Record<string, unknown> = {}): Promise<RunRecord> {
    const agent = join(fixture.base, "helped.cjs");
    writeFileSync(agent, HELPED_AGENT);
    writeFiles(join(fixture.base, "sides", "plain", "common"), { "orders.md": "Orders close at 18:00.\n" });
    fixture.place("configs/plain.yaml", {
      name: "plain",
      description: "a folder of notes",
      off: [],
      start: join(fixture.base, "sides", "plain"),
      agentCommand: ["node", agent, mode, ...(isRight ? ["right"] : []), "--resume={conversation}"],
    });
    fixture.place("tasks/find-close.yaml", { id: "find-close", kind: "question", description: "x", instruction: "When do orders close?", grader: { properties: [{ kind: "contains", text: "18:00" }] }, ...task });
    const context = fixture.context({ agentEnvironment: { HOME: join(fixture.base, "home") } });
    const { plan } = await planRound({ tasks: ["find-close"], configs: ["plain"], repeats: 1 }, context);
    await runRound(plan.planId, context);
    return (await readRecords(fixture.benchmarksDir))[0];
  }

  it("are in the run's tokens, with how many there were", async () => {
    const record = await recordOf("helped");
    expect(record.tokens).toEqual({ input: 1010, output: 12, cacheRead: 0, cacheCreation: 0 });
    expect(record).toMatchObject({ helperAgents: { basis: "measured", value: { count: 1, tokens: { input: 1000, output: 7, cacheRead: 0, cacheCreation: 0 } } } });
  }, 60_000);

  it("are counted once when the conversation goes on and starts another", async () => {
    const record = await recordOf("helped", false, { corrections: ["Look again."] });
    expect(record.sessions).toHaveLength(2);
    expect(record.sessions?.map((session) => session.tokens.input)).toEqual([1010, 1010]);
    expect(record).toMatchObject({ tokens: { input: 2020 }, helperAgents: { basis: "measured", value: { count: 2, tokens: { input: 2000, output: 14 } } } });
  }, 60_000);

  it.each([
    ["the helper's own record is missing", "lost"],
    ["the session's record is missing", "untold"],
  ])("are said not to be read when %s, also in the report", async (_case, mode) => {
    const record = await recordOf(mode);
    expect(record).toMatchObject({ outcome: "graded", tokens: { input: 10, output: 5 }, helperAgents: { basis: "unmeasured" } });
    const report = renderRoundReportText(await buildRoundReport({}, { benchmarksDir: fixture.benchmarksDir, budgetTokens: null }));
    expect(report).toContain("In 1 run the tokens of helper agents could not be read, so its count may be too low.");
  }, 60_000);

  it.each(["alone", "refused"])("are none for a run that started none (%s)", async (mode) => {
    expect(await recordOf(mode)).toMatchObject({ tokens: { input: 10, output: 5 }, helperAgents: { basis: "measured", value: { count: 0 } } });
  }, 60_000);
});

const INSTANCE = "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n";

/** An install as a side holds it, with nothing learned in it yet. */
const EMPTY_INSTALL: Record<string, string> = {
  "instance.yaml": INSTANCE,
  "AGENTS.md": "# the start page\n",
  "engine/1.0.0/mcp-server/dist/cli.js": "console.log('from the engine');\n",
  "engine/1.0.0/docs/guides/layers.md": "# a guide of the engine\n",
  "engine/1.0.0/domains/it/personas/reviewer.md": "# a role of the engine\n",
  "workspaces/main/memory/MEMORY.md": "# Memory\n",
  "workspaces/main/memory/CORE.md": "- a core rule\n",
  "workspaces/main/memory/rules/no-guessing.md": "---\nname: no-guessing\nrule: Do not guess.\n---\n",
  "workspaces/main/projects/shop/knowledge/INDEX.md": "# shop\n",
  "workspaces/main/projects/shop/knowledge/_template.md": "# a form\n",
};

describe("a side that is an install of Duncan", () => {
  let install: string;
  let plain: string;

  const question = { id: "find-close", kind: "question", description: "x", instruction: "When do orders close?", grader: { properties: [{ kind: "contains", text: "18:00" }] } };

  beforeEach(() => {
    install = join(fixture.base, "sides", "with-duncan");
    plain = join(fixture.base, "sides", "plain");
    writeFiles(join(install, "common"), EMPTY_INSTALL);
    writeFiles(join(plain, "common"), { "notes.md": "Orders close at 18:00.\n", "more/prices.txt": "Prices are in euro.\n", "CLAUDE.md": "Read the notes.\n", "logo.svg": "<svg/>" });
    fixture.place("tasks/find-close.yaml", question);
    placeConfigurations();
  });

  const placeConfigurations = (extra: Record<string, unknown> = {}, agentCommand?: string[]): void => {
    const agent = agentCommand === undefined ? {} : { agentCommand };
    fixture.place("configs/with-duncan.yaml", { name: "with-duncan", description: "an install", off: [], start: install, ...agent, ...extra });
    fixture.place("configs/plain.yaml", { name: "plain", description: "a folder of notes", off: [], start: plain, ...agent });
  };

  const plan = (): Promise<PlanResult> => planRound({ tasks: ["find-close"], configs: ["with-duncan", "plain"], repeats: 1 }, fixture.context());

  it("is refused when it holds no fact and no knowledge page, whatever else its memory folder holds", async () => {
    const refusal = await messageOf(plan());
    for (const words of [install, "no fact in memory and no knowledge page", "noFacts: true"]) expect(refusal).toContain(words);
  });

  it("is taken without a fact when its configuration says that this is meant", async () => {
    placeConfigurations({ noFacts: true });
    expect((await plan()).plan.sides).toMatchObject([{ configuration: "with-duncan", holds: { facts: 0, pages: 0 } }, { configuration: "plain" }]);
  });

  it.each([
    ["a fact", "common/workspaces/main/memory/orders.md", { facts: 1, pages: 0 }],
    ["a knowledge page", "common/workspaces/main/projects/shop/knowledge/orders.md", { facts: 0, pages: 1 }],
    ["a fact for one task alone", "tasks/find-close/workspaces/main/memory/orders.md", { facts: 1, pages: 0 }],
  ])("is taken with %s", async (_case, path, holds) => {
    writeFiles(install, { [path]: "Orders close at 18:00.\n" });
    expect((await plan()).plan.sides?.[0]).toMatchObject({ holds });
  });

  it("is counted in the plan beside the other side: facts, pages, decisions and other notes", async () => {
    writeFiles(join(install, "common", "workspaces", "main"), {
      "memory/orders.md": "Orders close at 18:00.\n",
      "projects/shop/knowledge/prices.md": "Prices are in euro.\n",
      "projects/shop/decisions/2026-01-05-shop.md": "# Decisions\n\n1. Orders close at 18:00.\n2. Prices are in euro.\n",
      "projects/shop/decisions/2026-01-06-stock.md": "# The stock is counted weekly\n\nOn Mondays.\n",
      "projects/shop/project.md": "# shop\n",
      "projects/shop/state/notes/first.md": "# notes\n",
    });
    const { plan: made } = await plan();
    expect(made.sides).toMatchObject([
      { configuration: "with-duncan", holds: { facts: 1, pages: 1, decisions: 3, notes: 2 } },
      { configuration: "plain", holds: { facts: 0, pages: 0, decisions: 0, notes: 2 } },
    ]);
  });

  it("lets its runs use its launcher and its command line, and gives a side without them no such rule", async () => {
    writeFiles(join(install, "common"), { duncan: "#!/bin/sh\necho from the launcher\n", "workspaces/main/memory/orders.md": "Orders close at 18:00.\n" });
    chmodSync(join(install, "common", "duncan"), 0o755);
    const agent = join(fixture.base, "agent.cjs");
    writeFileSync(agent, `const fs = require("node:fs");
const { allow } = JSON.parse(fs.readFileSync(".claude/settings.json", "utf-8")).permissions;
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(allow), usage: { input_tokens: 5, output_tokens: 5 } }));
`);
    placeConfigurations({}, ["node", agent]);
    const { plan: made } = await plan();
    await runRound(made.planId, fixture.context());
    const records = await readRecords(fixture.benchmarksDir);
    const allowedOn = (configuration: string): string[] => JSON.parse(records.find((record) => record.configuration === configuration)!.answer) as string[];
    const own = ["Bash(./duncan:*)", "Bash(node engine/1.0.0/mcp-server/dist/cli.js:*)"];
    expect(allowedOn("with-duncan")).toEqual(expect.arrayContaining(own));
    for (const rule of own) expect(allowedOn("plain")).not.toContain(rule);
  }, 60_000);
});

describe("the guide for a comparison", () => {
  const readme = readFileSync(join(__dirname, "..", "..", "..", "domains", "it", "benchmarks", "README.md"), "utf-8");
  const guide = readme.slice(readme.indexOf("## A comparison from the start"), readme.indexOf("\n## Pillars"));

  it.each([
    ["how to fill both sides alike", ["### Fill both sides alike", "Put every one of them into both sides"]],
    ["that commands start without a cd in front, in both sides", ["`CLAUDE.md` in `common` of both sides", "without a cd in front"]],
    ["not to grade a wording that no one was told", ["say it in the instruction, or put it into the notes of both sides"]],
    ["to use work over several sessions", ["Work over several sessions", "give some tasks a `then`"]],
  ])("says %s", (_what, words) => {
    for (const word of words) expect(guide).toContain(word);
  });
});

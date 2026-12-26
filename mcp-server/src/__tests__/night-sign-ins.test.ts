import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify } from "yaml";
import { writeHold } from "../models/hold";
import { writeSpendingLimit } from "../models/limit";
import { createSpendingChecker, spendingDir } from "../models/spending";
import type { ModelInstall } from "../models/session";
import { readNightRecords, type JobRecord } from "../night/records";
import { runNight, type NightContext } from "../night/runner";
import { NIGHT_DATE, STUB_AGENT, makeNightFixture, nodeJob, queuePlan, seedBenchmarks, writeUsageSequence, type NightFixture } from "./helpers/night-fixture";
import { execFileSync } from "node:child_process";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { CREDENTIAL_REFUSED, startModelStandIn, type KeyBudget, type ModelStandIn } from "./helpers/model-stand-in";
import { OUTSIDE_SANDBOX, openInstall } from "./helpers/open-sessions";

/** The night under each sign-in, with an agent of the test's own that is named like the CLI and prints what the test says. */

const SECRET = "invented-night-credential";
const AGENT = `#!/usr/bin/env node
const fs = require("node:fs");
const env = process.env;
if (env.AGENT_LOG) fs.appendFileSync(env.AGENT_LOG, JSON.stringify({ argv: process.argv.slice(2), hasKey: Boolean(env.ANTHROPIC_API_KEY) }) + "\\n");
if (env.AGENT_TOUCH) fs.writeFileSync(env.AGENT_TOUCH, "x");
if (env.TEST_PLAN && fs.existsSync(env.TEST_PLAN)) fs.copyFileSync(env.TEST_PLAN, "plan.json");
const say = (event) => console.log(JSON.stringify({ session_id: "agent-" + process.pid, ...event }));
say({ type: "system", subtype: "init", apiKeySource: env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none" });
const finish = () => {
  const failed = Boolean(env.AGENT_ERROR);
  say({ type: "result", subtype: "success", is_error: failed, result: failed ? env.AGENT_ERROR : "The port is 8080, set in src/config.json.", total_cost_usd: Number(env.AGENT_COST ?? 1), num_turns: 1, usage: { input_tokens: 10, output_tokens: 5 } });
  process.exitCode = failed ? 1 : 0;
};
const asked = env.AGENT_ASK ? fetch(env.ANTHROPIC_BASE_URL + "/v1/messages", { method: "POST", headers: { "x-api-key": env.ANTHROPIC_API_KEY }, body: JSON.stringify({ model: "small" }) }).then((answer) => answer.text()) : Promise.resolve();
asked.then(() => setTimeout(finish, env.AGENT_ASK ? 600000 : 0));
`;

let fx: NightFixture;
let base: string;
let claude: string;
let agentLog: string;
let installRoot: string;
let credentialFile: string;
let standIn: ModelStandIn | undefined;

beforeEach(async () => {
  fx = await makeNightFixture();
  await seedBenchmarks(fx);
  base = fx.benchmark.base;
  claude = join(base, "bin", "claude");
  mkdirSync(join(base, "bin"));
  writeFileSync(claude, AGENT);
  chmodSync(claude, 0o755);
  agentLog = join(base, "agent.jsonl");
  installRoot = join(base, "install");
  mkdirSync(installRoot, { recursive: true });
  credentialFile = join(base, "credential");
  writeFileSync(credentialFile, `${SECRET}\n`, { mode: 0o600 });
  // The queued plans run the test's agent, named like the CLI.
  await writeFile(join(fx.benchmarksDir, "configs", "stub.yaml"), stringify({ name: "stub", description: "stub", off: [], agentCommand: [claude, "-p", "{instruction}"] }));
});
afterEach(async () => {
  await standIn?.close();
  standIn = undefined;
  await fx.cleanup();
});

const setModels = (models: Record<string, unknown>): void => writeFileSync(join(installRoot, "config.json"), JSON.stringify({ models }));
const asKey = (): void => setModels({ signIn: "key", credentialFile });
const asGateway = (address: string): void => setModels({ signIn: "gateway", credentialFile, credentialKind: "bearer", address, confirmedAddress: address });
const install = (): ModelInstall => ({ rootDir: installRoot, workspaces: [], ...OUTSIDE_SANDBOX, ...(standIn === undefined ? {} : { vendorAddress: standIn.address }) });
const calls = (): { argv: string[]; hasKey: boolean }[] => (existsSync(agentLog) ? readFileSync(agentLog, "utf-8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const byId = (records: JobRecord[], jobId: string): JobRecord => {
  const found = records.find((record) => record.jobId === jobId);
  if (found === undefined) throw new Error(`no record ${jobId}: ${records.map((record) => record.jobId).join(", ")}`);
  return found;
};
const capOf = (argv: string[]): number => Number(argv[argv.indexOf("--max-budget-usd") + 1]);

async function night(agentEnvironment: NodeJS.ProcessEnv = {}, overrides: Partial<NightContext> = {}, time = "01:00:00", input: Record<string, unknown> = {}) {
  return runNight(
    input,
    fx.context(time, {
      install: install(),
      probeAgentCommand: [claude, "-p", "{instruction}"],
      agentEnvironment: { AGENT_LOG: agentLog, ...agentEnvironment },
      ...overrides,
    }),
  );
}

describe("a night on a key", () => {
  beforeEach(() => {
    asKey();
    writeSpendingLimit(installRoot, { month: 80, day: 8, session: 3, warnShare: 0.75 });
  });

  it("plans and runs no probe, runs the model work with the least cap, counts what the CLI printed, and runs the free jobs", async () => {
    const planId = await queuePlan(fx, ["find-port"], 2);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night({ AGENT_COST: "0.5" });

    expect(result.plan.jobs.map((job) => job.jobId)).toEqual([`benchmark-${planId.toLowerCase()}`, "free-after"]);
    expect(result.plan.signIn).toBe("key");
    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      [`benchmark-${planId.toLowerCase()}`, "completed"],
      ["free-after", "completed"],
    ]);
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ signIn: "key", costBasis: "counted", notionalCostUsd: 1 });
    expect(calls().map((call) => [capOf(call.argv), call.hasKey])).toEqual([[2, true], [2, true]]);
    const [file] = readdirSync(spendingDir(installRoot)).filter((name) => name.endsWith(".jsonl"));
    expect(readFileSync(join(spendingDir(installRoot), file), "utf-8").match(/"kind":"end"/g)).toHaveLength(2);
    const report = readFileSync(result.reportPath ?? "", "utf-8");
    expect(report).toContain("Sign-in: an API key");
    expect(report).toContain("Counted tonight: $1.0000");
    expect(report).toContain("Today: $1.0000 of $8.0000 counted, $7.0000 left.");
  });

  it("is not refused by a key in the environment, which the starter takes from the session", async () => {
    await queuePlan(fx, ["find-port"], 1);
    const result = await night({}, { environment: { ANTHROPIC_API_KEY: "another", ANTHROPIC_AUTH_TOKEN: "another" } });
    expect(result.records[0].outcome).toBe("completed");
    expect(calls()[0].hasKey).toBe(true);
  });

  it("ends the model work by spending-limit when the day is spent after the first job, and the free jobs run", async () => {
    writeSpendingLimit(installRoot, { month: 80, day: 3, session: 3, warnShare: 0.75 });
    const first = await queuePlan(fx, ["find-port"], 1);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night({ AGENT_COST: "2.97" });
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`)).toMatchObject({ outcome: "completed" });
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "spending-limit", skipFigures: { leftUsd: 0.03, boundBy: "day", amountUsd: 3 } });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(calls()).toHaveLength(1);
  });

  it("ends the model work by spending-limit when no amounts are set, and runs no session", async () => {
    await rm(join(installRoot, "spending-limit.yaml"));
    const planId = await queuePlan(fx, ["find-port"], 1);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night();
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "spending-limit", skipFigures: { amounts: "none" } });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(calls()).toEqual([]);
  });

  it("ends the model work by money-refused when the service refuses a session over money, with no retry", async () => {
    const first = await queuePlan(fx, ["find-port"], 3);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night({ AGENT_ERROR: "Credit balance is too low", AGENT_COST: "0" });
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "money-refused", signIn: "key" });
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "money-refused" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(calls()).toHaveLength(1);
  });

  it("does not take a session that reached its own cap for a refusal over money", async () => {
    await queuePlan(fx, ["find-port"], 2);
    const result = await night({ AGENT_ERROR: "Reached maximum budget ($3)", AGENT_COST: "3.01" });
    expect(result.records[0].skipRule).not.toBe("money-refused");
    expect(calls().length).toBeGreaterThan(1);
  });

  it("ends the model work by sign-in when the service refuses the credential", async () => {
    standIn = await startModelStandIn({ credential: "another-credential", refuseMessages: CREDENTIAL_REFUSED });
    const first = await queuePlan(fx, ["find-port"], 2);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    const result = await night({ AGENT_ASK: "1" });
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "sign-in" });
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "sign-in" });
    expect(calls()).toHaveLength(1);
  }, 60_000);

  it("ends the model work by sign-in when a hold is on the install", async () => {
    writeHold(installRoot, { at: "2026-10-26T00:00:00.000Z", expected: "the key", found: "none", run: "somewhere" });
    const planId = await queuePlan(fx, ["find-port"], 1);
    const result = await night();
    expect(byId(result.records, `benchmark-${planId.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "sign-in" });
    expect(calls()).toEqual([]);
  });

  it("does a dry run that plans no probe, would run with the amount left, and sets nothing aside", async () => {
    await queuePlan(fx, ["find-port"], 1);
    const result = await night({}, {}, "09:00:00", { dryRun: true });
    expect(result.dryRun).toBe(true);
    expect(result.plan.jobs).toMatchObject([{ kind: "benchmark", decision: "would-run" }]);
    expect(existsSync(spendingDir(installRoot))).toBe(false);
    expect(calls()).toEqual([]);
  });

  it("does a dry run that would skip by spending-limit with no amounts", async () => {
    await rm(join(installRoot, "spending-limit.yaml"));
    await queuePlan(fx, ["find-port"], 1);
    const result = await night({}, {}, "09:00:00", { dryRun: true });
    expect(result.plan.jobs).toMatchObject([{ decision: "would-skip", skipRule: "spending-limit" }]);
  });
});

describe("a night on a gateway", () => {
  const budget = (): KeyBudget => ({ spend: 0.5, max_budget: 5 });

  beforeEach(async () => {
    standIn = await startModelStandIn({ credential: SECRET, budget });
    asGateway(standIn.address);
  });

  it("runs the model work on the gateway's budget alone, with no probe, and asks it before each job", async () => {
    const first = await queuePlan(fx, ["find-port"], 1);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night();
    // The budget is read again for the second job.
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`)).toMatchObject({ outcome: "completed", signIn: "gateway" });
    expect(result.plan.jobs.some((job) => job.kind === "probe")).toBe(false);
    expect(calls()).toHaveLength(2);
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`).outcome).toBe("completed");
    expect(standIn?.received.filter((request) => request.path === "/key/info").length).toBeGreaterThan(1);
    expect(readFileSync(result.reportPath ?? "", "utf-8")).toContain("The key's budget at the gateway: $0.5000 spent of $5.0000, $4.5000 left.");
  });

  it("skips the second job by gateway-budget when the gateway says the budget is spent after the first", async () => {
    const first = await queuePlan(fx, ["find-port"], 1);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    await fx.writeStanding([nodeJob("after", "0")]);
    await standIn?.close();
    let asked = 0;
    standIn = await startModelStandIn({ credential: SECRET, budget: () => ({ spend: asked++ < 2 ? 0.5 : 5.01, max_budget: 5 }) });
    asGateway(standIn.address);
    const result = await night();
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`).outcome).toBe("completed");
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "gateway-budget", skipFigures: { leftUsd: 0, boundBy: "gateway-budget" } });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
  });

  it("skips all model work at once by no-budget when the gateway tells nothing and no amounts are set", async () => {
    await standIn?.close();
    standIn = await startModelStandIn({ credential: SECRET });
    asGateway(standIn.address);
    const first = await queuePlan(fx, ["find-port"], 1);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night();
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "no-budget" });
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "no-budget" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(calls()).toEqual([]);
  });

  it("runs on the amounts when the gateway tells nothing, and ends by spending-limit when they are spent", async () => {
    await standIn?.close();
    standIn = await startModelStandIn({ credential: SECRET });
    asGateway(standIn.address);
    writeSpendingLimit(installRoot, { month: 80, day: 3, session: 3, warnShare: 0.75 });
    const first = await queuePlan(fx, ["find-port"], 1);
    const second = await queuePlan(fx, ["find-port-again"], 1, 10);
    const result = await night({ AGENT_COST: "2.97" });
    expect(byId(result.records, `benchmark-${first.toLowerCase()}`).outcome).toBe("completed");
    expect(byId(result.records, `benchmark-${second.toLowerCase()}`)).toMatchObject({ outcome: "skipped", skipRule: "spending-limit" });
  });

  it("does a dry run that asks the gateway, plans no probe and sets nothing aside", async () => {
    await queuePlan(fx, ["find-port"], 1);
    const result = await night({}, {}, "09:00:00", { dryRun: true });
    expect(result.plan.jobs).toMatchObject([{ kind: "benchmark", decision: "would-run" }]);
    expect(existsSync(spendingDir(installRoot))).toBe(false);
    expect(standIn?.received.map((request) => request.path)).toEqual(["/key/info"]);
  });
});

describe("a night on the subscription", () => {
  it("is as it was: the probe is planned and run, and a key in the environment refuses the night", async () => {
    await queuePlan(fx, ["find-port"], 1);
    const dry = await night({}, { probeAgentCommand: ["node", STUB_AGENT, "{instruction}"] }, "09:00:00", { dryRun: true });
    expect(dry.plan.jobs.map((job) => job.jobId)).toContain("probe");
    await expect(night({}, { environment: { ANTHROPIC_API_KEY: "x" } })).rejects.toThrow(/Refusing to start: ANTHROPIC_API_KEY is set/);
  });

  it("names the subscription in its records, with a notional cost", async () => {
    await queuePlan(fx, ["find-port"], 1);
    const sequence = await writeUsageSequence(join(base, "usage.json"), [{}, {}]);
    const result = await night({ STUB_USAGE_SEQUENCE: sequence }, { probeAgentCommand: ["node", STUB_AGENT, "{instruction}"], install: openInstall(join(base, "bare")) });
    expect(result.plan.signIn).toBe("subscription");
    expect(result.records.find((record) => record.jobId === "probe")).toMatchObject({ outcome: "completed", signIn: "subscription", costBasis: "notional", notionalCostUsd: 0.0123 });
  });

  it("reads a record written before the sign-in was recorded", async () => {
    const jobs = fx.paths.jobsDir(NIGHT_DATE);
    mkdirSync(jobs, { recursive: true });
    writeFileSync(join(jobs, "probe.json"), JSON.stringify({ jobId: "probe", kind: "probe", source: "probe", startedAt: "2026-10-27T01:00:00.000Z", endedAt: "2026-10-27T01:00:05.000Z", outcome: "completed", notionalCostUsd: 0.01 }));
    const [record] = await readNightRecords(fx.paths, NIGHT_DATE);
    expect(record).toMatchObject({ jobId: "probe", outcome: "completed" });
    expect(record.signIn).toBeUndefined();
  });
});

describe("a night on a model setting that is refused", () => {
  const REFUSAL = "The model setting is refused, so no model session starts: ";
  const report = (path: string | undefined): string => readFileSync(path ?? "", "utf-8");

  it.each([
    ["a key setting", { signIn: "key" }, "key", "an API key", "models.credentialFile: is required for a key"],
    ["a gateway setting", { signIn: "gateway", credentialKind: "bearer" }, "gateway", "a gateway", "models.address: is required for a gateway"],
    ["a sign-in that is no known word", { signIn: "kee" }, "kee", '"kee", which is no known sign-in', "models.signIn: "],
  ])("names the sign-in as written and the true reason: %s", async (_name, models, written, named, reason) => {
    setModels(models.signIn === "gateway" ? { ...models, credentialFile } : models);
    const planId = await queuePlan(fx, ["find-port"], 1);
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night({}, { environment: { ANTHROPIC_API_KEY: "another" } });

    expect(result.plan.signIn).toBe(written);
    expect(result.plan.jobs.map((job) => job.kind)).toEqual(["benchmark", "free"]);
    const job = byId(result.records, `benchmark-${planId.toLowerCase()}`);
    expect(job).toMatchObject({ outcome: "skipped", skipRule: "model-setting", detail: expect.stringContaining(reason) as string });
    expect(job).not.toHaveProperty("signIn");
    expect(job).not.toHaveProperty("costBasis");
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(calls()).toEqual([]);
    const text = report(result.reportPath);
    expect(text).toContain(`Sign-in: ${named}\n${REFUSAL}`);
    expect(text).toContain(reason);
    expect(text).not.toContain("the subscription");
  });

  it("says so in a dry run, which would start no model job", async () => {
    setModels({ signIn: "key" });
    await queuePlan(fx, ["find-port"], 1);
    const result = await night({}, { environment: { ANTHROPIC_API_KEY: "another" } }, "09:00:00", { dryRun: true });
    expect(result.plan.jobs).toMatchObject([{ kind: "benchmark", decision: "would-skip", skipRule: "model-setting" }]);
    expect(report(result.reportPath)).toContain(`${REFUSAL}models.credentialFile: is required for a key`);
  });
});

describe("memory compaction on a key", () => {
  let workspace: LoadedWorkspace;
  let instance: LoadedInstance;
  const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });
  const note = (name: string): string => `---\nname: ${name}\ndescription: The ${name} rule.\nmetadata:\n  type: feedback\n---\n\nBody of ${name}.\n`;

  beforeEach(() => {
    asKey();
    writeSpendingLimit(installRoot, { month: 80, day: 8, session: 3, warnShare: 0.75 });
    const dir = join(base, "instance", "workspaces", "work");
    mkdirSync(join(dir, "memory"), { recursive: true });
    git(base, "init", "-q", dir);
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "user.name", "Test");
    workspace = { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
    instance = { mode: "instance", rootDir: join(base, "instance"), default: "work", workspaces: [workspace] };
    for (const name of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]) writeFileSync(join(dir, "memory", `feedback_${name}.md`), note(name));
    writeFileSync(join(dir, "memory", "MEMORY.md"), "# Memory index\n");
    git(dir, "add", "-A", ".");
    git(dir, "commit", "-q", "-m", "seed");
  });

  const compaction = (): NightContext["compaction"] => ({
    instance,
    cliPath: "/opt/duncan/mcp-server/dist/cli.js",
    playbookPath: join(__dirname, "..", "..", "..", "domains", "it", "playbooks", "compact-memory", "SKILL.md"),
    agentCommand: [claude, "-p", "{instruction}"],
  });

  it("starts no probe, and ends the model work by money-refused when the service refuses the session", async () => {
    const result = await night({ AGENT_ERROR: "Credit balance is too low", AGENT_COST: "0" }, { compaction: compaction() });
    expect(result.records.map((record) => record.jobId)).not.toContain("probe");
    const job = result.records.find((record) => record.kind === "compaction");
    expect(job).toMatchObject({ outcome: "skipped", skipRule: "money-refused", signIn: "key", costBasis: "counted" });
    expect(calls()).toHaveLength(1);
  });

  it("counts the cap of a compaction session as the least of the job's, the session's and what is left", async () => {
    await night({ AGENT_COST: "0.25" }, { compaction: compaction() });
    expect(capOf(calls()[0].argv)).toBe(3);
  });

  it("is skipped by spending-limit when a session still running holds what the day has left, naming the amount", async () => {
    writeSpendingLimit(installRoot, { month: 80, day: 3, session: 3, warnShare: 0.75 });
    // A session started earlier tonight and never ended counts as its whole cap.
    await createSpendingChecker(installRoot, { now: () => new Date(2026, 9, 27, 0, 30) })({ signIn: "key", capUsd: 2.98, purpose: "an earlier session" });
    const result = await night({}, { compaction: compaction() });
    expect(result.records.find((record) => record.kind === "compaction")).toMatchObject({ outcome: "skipped", skipRule: "spending-limit", skipFigures: { leftUsd: 0.02, boundBy: "day" } });
    expect(calls()).toEqual([]);
  });
});

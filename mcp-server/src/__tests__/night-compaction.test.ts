import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprintOf } from "../memory/scan";
import { compactionInstruction } from "../night/compaction";
import { runNight, type NightContext } from "../night/runner";
import type { JobRecord } from "../night/records";
import { buildCompactionSettings } from "../night/settings";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { NIGHT_DATE, STUB_AGENT, makeNightFixture, nodeJob, seedBenchmarks, queuePlan, writeUsageSequence, type NightFixture, type UsageStep } from "./helpers/night-fixture";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

let fx: NightFixture;
let workspace: LoadedWorkspace;
let instance: LoadedInstance;
let agent: string;
let argvLog: string;

const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });
const note = (name: string): string => `---\nname: ${name}\ndescription: The ${name} rule.\nmetadata:\n  type: feedback\n---\n\nBody of ${name}.\n`;
const memory = (): string => join(workspace.personalDir, "memory");

const planFor = (): Record<string, unknown> => ({
  workspace: "work",
  writes: [
    {
      file: "topic_all.md",
      content: `---\nname: topic-all\ndescription: All of them.\nmetadata:\n  type: feedback\n  absorbed: [feedback_a.md]\n  kept-from: [feedback_a.md]\n---\n\n- A. (feedback_a)\n`,
    },
  ],
  absorptions: [{ file: "feedback_a.md", into: "topic_all.md" }],
  flags: [{ kind: "note", detail: "Worth a look.", files: [] }],
});

beforeEach(async () => {
  fx = await makeNightFixture();
  await seedBenchmarks(fx);
  argvLog = join(fx.benchmark.base, "argv.jsonl");

  const dir = join(fx.benchmark.base, "instance", "workspaces", "work");
  mkdirSync(join(dir, "memory"), { recursive: true });
  git(fx.benchmark.base, "init", "-q", dir);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  workspace = { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
  instance = { mode: "instance", rootDir: join(fx.benchmark.base, "instance"), default: "work", workspaces: [workspace] };
  for (const name of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]) writeFileSync(join(memory(), `feedback_${name}.md`), note(name));
  writeFileSync(join(memory(), "MEMORY.md"), "# Memory index\n");
  git(dir, "add", "-A", ".");
  git(dir, "commit", "-q", "-m", "seed");

  // The stub agent, which first leaves the plan the test gave it where the job was told to write one.
  agent = join(fx.benchmark.base, "compaction-agent.mjs");
  writeFileSync(
    agent,
    `import { copyFileSync, existsSync, symlinkSync } from "node:fs";
if (process.env.TEST_PLAN_LINK) symlinkSync(process.env.TEST_PLAN_LINK, "plan.json");
if (process.env.TEST_PLAN && existsSync(process.env.TEST_PLAN)) copyFileSync(process.env.TEST_PLAN, "plan.json");
await import(${JSON.stringify(STUB_AGENT)});
`,
  );
});
afterEach(async () => {
  await fx.cleanup();
});

async function night(steps: UsageStep[], plan: unknown, overrides: Partial<NightContext> = {}, time = "01:00:00") {
  const sequence = await writeUsageSequence(join(fx.benchmark.base, "usage.json"), steps);
  const planPath = join(fx.benchmark.base, "test-plan.json");
  if (plan !== undefined) writeFileSync(planPath, typeof plan === "string" ? plan : JSON.stringify(plan));
  return runNight(
    {},
    fx.context(time, {
      probeAgentCommand: ["node", STUB_AGENT, "{instruction}"],
      agentEnvironment: { STUB_USAGE_SEQUENCE: sequence, STUB_RECORD_ARGV: argvLog, STUB_TRANSCRIPT_ROOT: fx.transcriptRoot, ...(plan === undefined ? {} : { TEST_PLAN: planPath }) },
      compaction: {
        instance,
        cliPath: "/opt/duncan/mcp-server/dist/cli.js",
        playbookPath: join(__dirname, "..", "..", "..", "domains", "it", "playbooks", "compact-memory", "SKILL.md"),
        agentCommand: ["node", agent, "{instruction}"],
      },
      ...overrides,
    }),
  );
}

const byId = (records: JobRecord[], jobId: string): JobRecord => {
  const found = records.find((record) => record.jobId === jobId);
  if (found === undefined) throw new Error(`no record ${jobId}: ${records.map((record) => record.jobId).join(", ")}`);
  return found;
};

const agentCalls = (): { argv: string[] }[] => (existsSync(argvLog) ? readFileSync(argvLog, "utf-8").trim().split("\n").map((line) => JSON.parse(line)) : []);

describe("the playbook the night follows", () => {
  const repo = join(__dirname, "..", "..", "..");
  const playbook = readFileSync(join(repo, "domains", "it", "playbooks", "compact-memory", "SKILL.md"), "utf-8");

  it("proposes the move of a core rule in a flag, names the commands that make it and drops no core line itself", () => {
    const core = playbook.split("\n").find((line) => line.startsWith("**Core rules**")) ?? "";
    for (const phrase of ["propose a move of its level in a flag", "this plan makes no such move and drops no core line", "when the operator asks for it"]) expect(core).toContain(phrase);
    const help = readFileSync(join(repo, "mcp-server", "src", "cli.ts"), "utf-8");
    for (const command of ["rules-move-check", "rules-move-save", "rules-move-back", "keep"]) {
      expect(core).toContain(`\`${command}\``);
      expect(help).toMatch(new RegExp(`^ {2}${command} `, "m"));
    }
  });

  it("says the three old commands are a person's and that an agent saves and keeps", () => {
    expect(playbook).toContain("for a person who runs them, and are refused to an agent, which saves with `proposal-save` and keeps with `keep`");
  });
});

describe("the night's memory compaction", () => {
  it("lists the job in the plan only when due, and a dry run starts nothing", async () => {
    const dry = await runNight({ dryRun: true }, fx.context("01:00:00", { compaction: { instance, cliPath: "/c.js", playbookPath: "/p.md" } }));
    expect(dry.plan.jobs.map((job) => job.jobId)).toEqual(["probe", "compact-work"]);
    expect(dry.plan.jobs[1]).toMatchObject({ kind: "compaction", estimate: "unknown", decision: "would-run" });
    expect(dry.plan.jobs[1].detail).toContain("11 new memories");
    expect(agentCalls()).toEqual([]);
    expect(git(workspace.dir, "status", "--short")).toBe("");
  });

  it("starts no model when nothing is due", async () => {
    mkdirSync(join(memory(), "_archive"));
    const known = readdirSync(memory()).filter((name) => name.startsWith("feedback_"));
    writeFileSync(join(memory(), "_archive", "MAP.json"), JSON.stringify({ runs: [{ date: NIGHT_DATE, absorbed: 0, written: 0, known }] }));
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([], planFor());
    expect(result.records.map((record) => record.jobId)).toEqual(["free-after"]);
    expect(agentCalls()).toEqual([]);
  });

  it("has the model draft inside its fence, then applies the plan in code, and the report says so", async () => {
    const result = await night([{ five: 0.1, seven: 0.05 }, { five: 0.15, seven: 0.06 }], planFor());
    const record = byId(result.records, "compact-work");

    expect(result.records.map((entry) => entry.jobId)).toEqual(["probe", "compact-work"]);
    expect(record.outcome).toBe("completed");
    expect(record.compaction).toMatchObject({ workspace: "work", applied: true, absorbed: 1, written: 1, flags: 1, majors: 0 });
    expect(existsSync(join(memory(), "_archive", "feedback_a.md"))).toBe(true);
    expect(existsSync(join(memory(), "topic_all.md"))).toBe(true);
    expect(git(workspace.dir, "status", "--short")).toBe("");
    expect(git(workspace.dir, "log", "-1", "--format=%s").trim()).toBe("Merge 1 memories into topics");

    const report = readFileSync(result.reportPath as string, "utf-8");
    expect(report.indexOf("## Memory compaction")).toBeLessThan(report.indexOf("## Usage"));
    expect(report).toContain("work: 1 merged, 1 topic files written, 1 flagged");
    expect(report).toContain("reports/2026-10-27-memory-compaction.md");
    expect(result.changes).toEqual([]);
  });

  it("gives the job a fence that reads one memory folder, writes its own directory and applies nothing", () => {
    const { permissions } = buildCompactionSettings({ workDir: "/night/work", memoryDir: "/root/workspaces/work/memory", cliPath: "/root/mcp-server/dist/cli.js" }) as {
      permissions: { allow: string[]; deny: string[]; defaultMode: string };
    };
    expect(permissions.defaultMode).toBe("dontAsk");
    expect(permissions.allow).toEqual([
      "Read(//night/work/**)",
      "Edit(//night/work/**)",
      "Write(//night/work/**)",
      "Read(//root/workspaces/work/memory/**)",
      "Bash(node /root/mcp-server/dist/cli.js memory-compact-check:*)",
    ]);
    expect(permissions.allow.join()).not.toContain("Read(//**)");
    expect(permissions.deny).toEqual(expect.arrayContaining(["Bash(git commit:*)", "Bash(rm:*)", "Bash(*memory-compact-apply*)"]));
  });

  it("tells the job the workspace, the plan path and the check, and never to apply", async () => {
    await night([{ five: 0.1 }, { five: 0.15 }], planFor());
    const settings = readdirSync(join(fx.workRoot, NIGHT_DATE)).filter((name) => name.endsWith(".settings.json"));
    expect(settings).toContain("compact-work.settings.json");
    const parsed = JSON.parse(readFileSync(join(fx.workRoot, NIGHT_DATE, "compact-work.settings.json"), "utf-8"));
    expect(parsed.permissions.allow.join()).toContain("workspaces/work/memory");
    expect(existsSync(join(fx.workRoot, NIGHT_DATE, "compact-work", "scan.json"))).toBe(true);
  });

  // A real Sonnet run gave up on the check after another command was refused, and tried to edit memory directly.
  it("tells the job the one command it can run, that other refusals do not touch it, and that topic changes go in the plan", () => {
    const playbookPath = join(fx.benchmark.base, "compact-playbook.md");
    writeFileSync(playbookPath, "the playbook");
    const due = { workspace: instance.workspaces[0], scan: { dueReasons: ["10 new memories"] } } as Parameters<typeof compactionInstruction>[1];
    const prompt = compactionInstruction({ instance, cliPath: "/cli.js", playbookPath }, due, "/job");
    expect(prompt).toContain(`node /cli.js memory-compact-check '{"workspace":"${instance.workspaces[0].name}","plan":"/job/plan.json"}'`);
    for (const phrase of ["on its own", "a refusal says nothing about this one", "so do not run memory-scan", "You cannot edit memory files", "the whole file", "the playbook"]) expect(prompt).toContain(phrase);
  });

  // A real Sonnet run was due on 21 changed files, read only the scan and the core rules, and merged nothing.
  it("names the changed and new files and requires each to be read before the plan is written", () => {
    const playbookPath = join(fx.benchmark.base, "compact-playbook.md");
    writeFileSync(playbookPath, "the playbook");
    const scan = { dueReasons: ["11 days since the last run, 2 changed"], changedSinceLastRun: ["topic_a.md", "topic_b.md"], newSinceLastRun: ["project_new.md"] };
    const due = { workspace: instance.workspaces[0], scan } as Parameters<typeof compactionInstruction>[1];
    const prompt = compactionInstruction({ instance, cliPath: "/cli.js", playbookPath }, due, "/job");
    expect(prompt).toContain("topic_a.md, topic_b.md, project_new.md");
    expect(prompt).toContain("Read every one of them before you write the plan");

    const quiet = { workspace: instance.workspaces[0], scan: { dueReasons: ["over budget"], changedSinceLastRun: [] as string[], newSinceLastRun: [] as string[] } } as Parameters<typeof compactionInstruction>[1];
    expect(compactionInstruction({ instance, cliPath: "/cli.js", playbookPath }, quiet, "/job")).not.toContain("Read every one of them");
  });

  it("leaves memory as it was when the plan is refused, and backs off for a week", async () => {
    const bad = planFor();
    (bad.absorptions as { into: string }[])[0].into = "topic_missing.md";
    const before = git(workspace.dir, "rev-parse", "HEAD");
    const result = await night([{ five: 0.1 }, { five: 0.15 }], bad);
    const record = byId(result.records, "compact-work");
    expect(record.outcome).toBe("failed");
    expect(record.detail).toContain("memory is unchanged");
    expect(record.detail).toContain("does not exist");
    expect(git(workspace.dir, "rev-parse", "HEAD")).toBe(before);
    expect(git(workspace.dir, "status", "--short")).toBe("");

    const next = await runNight({ dryRun: true }, { ...fx.context("01:00:00"), now: () => new Date(`2026-10-29T01:00:00`), compaction: { instance, cliPath: "/c.js", playbookPath: "/p.md" } });
    const job = next.plan.jobs.find((entry) => entry.jobId === "compact-work");
    expect(job).toMatchObject({ decision: "would-skip", skipRule: "recent-failure" });
    expect(next.plan.jobs.map((entry) => entry.jobId)).not.toContain("probe");
  });

  it("leaves memory as it was when the model wrote no plan or a broken one", async () => {
    const before = git(workspace.dir, "rev-parse", "HEAD");
    const none = await night([{ five: 0.1 }, { five: 0.15 }], undefined);
    expect(byId(none.records, "compact-work").outcome).toBe("failed");
    expect(git(workspace.dir, "rev-parse", "HEAD")).toBe(before);
  });

  it("does not parse a broken plan into a change", async () => {
    const before = git(workspace.dir, "rev-parse", "HEAD");
    const broken = await night([{ five: 0.1 }, { five: 0.15 }], "{ not json");
    expect(byId(broken.records, "compact-work").outcome).toBe("failed");
    expect(git(workspace.dir, "rev-parse", "HEAD")).toBe(before);
  });

  it("does not read a plan that is a link, and puts none of what it leads to in the record", async () => {
    const before = git(workspace.dir, "rev-parse", "HEAD");
    const elsewhere = join(fx.benchmark.base, "private.json");
    writeFileSync(elsewhere, "private words");
    const linked = await night([{ five: 0.1 }, { five: 0.15 }], undefined, { agentEnvironment: { STUB_TRANSCRIPT_ROOT: fx.transcriptRoot, STUB_USAGE_SEQUENCE: join(fx.benchmark.base, "usage.json"), TEST_PLAN_LINK: elsewhere } });
    expect(byId(linked.records, "compact-work")).toMatchObject({ outcome: "failed", detail: expect.stringContaining("is not a plain file of the job's folder") });
    expect(JSON.stringify(linked.records)).not.toContain("private words");
    expect(git(workspace.dir, "rev-parse", "HEAD")).toBe(before);
  });

  it("keeps the night going when the playbook cannot be read, and starts no model for the job", async () => {
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([{ five: 0.1 }], planFor(), {
      compaction: { instance, cliPath: "/c.js", playbookPath: join(fx.benchmark.base, "no-such-playbook.md"), agentCommand: ["node", agent, "{instruction}"] },
    });
    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      ["probe", "completed"],
      ["compact-work", "failed"],
      ["free-after", "completed"],
    ]);
    expect(byId(result.records, "compact-work").detail).toContain("could not build");
    expect(agentCalls()).toHaveLength(1);
  });

  it("is skipped by the gate like any model job", async () => {
    const result = await night([{ five: 0.65, seven: 0.1, fiveResets: `${NIGHT_DATE}T09:00:00` }], planFor());
    const record = byId(result.records, "compact-work");
    expect(record.outcome).toBe("skipped");
    expect(record.skipRule).toBe("morning-free");
    expect(existsSync(join(memory(), "topic_all.md"))).toBe(false);
  });

  it("is applied nothing when the limit cuts the run", async () => {
    const result = await night([{ five: 0.1 }, { stream: "rejected", five: 1 }], planFor());
    const record = byId(result.records, "compact-work");
    expect(record.outcome).toBe("cut");
    expect(existsSync(join(memory(), "topic_all.md"))).toBe(false);
  });

  it("runs after the queued plans, which go stale in a day", async () => {
    await queuePlan(fx, ["find-port"], 1);
    const result = await night([{ five: 0.1 }, { five: 0.12 }, { five: 0.15 }], planFor());
    expect(result.records.map((record) => record.kind)).toEqual(["probe", "benchmark", "compaction"]);
  });
});

describe("the install's model setting", () => {
  const rootDir = (): string => join(fx.benchmark.base, "install");
  const compaction = (): NightContext["compaction"] => ({
    instance,
    cliPath: "/opt/duncan/mcp-server/dist/cli.js",
    playbookPath: join(__dirname, "..", "..", "..", "domains", "it", "playbooks", "compact-memory", "SKILL.md"),
    agentCommand: ["node", agent, "{model}"],
  });
  beforeEach(() => mkdirSync(rootDir(), { recursive: true }));

  it.each<[string, Record<string, string> | undefined, string]>([
    ["today's model", undefined, "sonnet"],
    ["the name set for its class", { light: "small", standard: "medium" }, "medium"],
  ])("gives the compaction %s", async (_name, names, expected) => {
    if (names !== undefined) writeFileSync(join(rootDir(), "config.json"), JSON.stringify({ models: { signIn: "subscription", names } }));
    await night([{ five: 0.1 }, { five: 0.15 }], planFor(), { compaction: compaction(), install: { rootDir: rootDir(), workspaces: [], ...OUTSIDE_SANDBOX } });
    expect(agentCalls().at(-1)).toEqual([expected]);
  });

  it("ends the night's model work when the compaction is refused, and the free jobs go on", async () => {
    await fx.writeStanding([nodeJob("after", "0")]);
    const before = git(workspace.dir, "rev-parse", "HEAD");
    let asked = 0;
    const install = { rootDir: rootDir(), workspaces: [], ...OUTSIDE_SANDBOX, checkSpending: () => (++asked > 1 ? "nothing is left" : undefined) };
    const result = await night([{ five: 0.1 }], planFor(), { install });
    expect(byId(result.records, "probe").outcome).toBe("completed");
    expect(byId(result.records, "compact-work")).toMatchObject({ outcome: "skipped", skipRule: "model-spending", detail: "nothing is left" });
    expect(byId(result.records, "free-after").outcome).toBe("completed");
    expect(agentCalls()).toHaveLength(1);
    expect(git(workspace.dir, "rev-parse", "HEAD")).toBe(before);
  });
});

describe("the night's memory fold", () => {
  const usesLog = (): string => join(instance.rootDir, "assistant", "self-improving", "reminder-uses.jsonl");
  const useLine = (file: string): string => `${JSON.stringify({ date: "2026-10-20", path: `workspaces/work/memory/${file}`, event: "UserPromptSubmit" })}\n`;

  /** A workspace with nothing to compact: a run that knew every file and recorded its fingerprints. */
  function quiet(runDate: string, extra: Record<string, unknown> = {}): void {
    const names = readdirSync(memory()).filter((name) => name.startsWith("feedback_"));
    const fingerprints = Object.fromEntries(names.map((name) => [name, fingerprintOf(readFileSync(join(memory(), name), "utf-8"))]));
    mkdirSync(join(memory(), "_archive"), { recursive: true });
    writeFileSync(join(memory(), "_archive", "MAP.json"), JSON.stringify({ runs: [{ date: runDate, absorbed: 0, written: 0, known: names, fingerprints }], ...extra }));
    git(workspace.dir, "add", "-A", ".");
    git(workspace.dir, "commit", "-q", "-m", "run");
  }

  function waiting(count = 2): void {
    mkdirSync(join(instance.rootDir, "assistant", "self-improving"), { recursive: true });
    writeFileSync(usesLog(), useLine("feedback_a.md").repeat(count));
  }

  const dryPlan = async (): Promise<string[]> =>
    (await runNight({ dryRun: true }, fx.context("01:00:00", { compaction: { instance, cliPath: "/c.js", playbookPath: "/p.md" } }))).plan.jobs.map((job) => job.jobId);

  it("is planned as a free job, with no probe, when uses wait, no compaction is planned and seven days passed", async () => {
    quiet("2026-10-01");
    waiting();
    const dry = await runNight({ dryRun: true }, fx.context("01:00:00", { compaction: { instance, cliPath: "/c.js", playbookPath: "/p.md" } }));
    expect(dry.plan.jobs).toMatchObject([{ jobId: "free-fold-work", kind: "free", source: "fold-work", decision: "would-run" }]);
    expect(dry.plan.jobs[0].detail).toContain("2 waiting rule uses");
    expect(agentCalls()).toEqual([]);
  });

  it("is not planned when any one of the three conditions fails", async () => {
    quiet("2026-10-01");
    expect(await dryPlan()).toEqual([]);

    waiting();
    writeFileSync(join(memory(), "feedback_new.md"), note("new"));
    for (let number = 0; number < 10; number += 1) writeFileSync(join(memory(), `feedback_more${number}.md`), note(`more${number}`));
    expect(await dryPlan()).toEqual(["probe", "compact-work"]);
    rmSync(join(memory(), "feedback_new.md"));
    for (let number = 0; number < 10; number += 1) rmSync(join(memory(), `feedback_more${number}.md`));

    quiet("2026-10-24");
    expect(await dryPlan()).toEqual([]);

    quiet("2026-10-01", { lastFold: "2026-10-24" });
    expect(await dryPlan()).toEqual([]);
  });

  it("counts the uses in the night, starts no model and says so in the report", async () => {
    quiet("2026-10-01");
    waiting();
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([], undefined);

    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      ["free-fold-work", "completed"],
      ["free-after", "completed"],
    ]);
    expect(agentCalls()).toEqual([]);
    expect(readFileSync(join(memory(), "feedback_a.md"), "utf-8")).toContain("use-count: 2");
    expect(git(workspace.dir, "log", "-1", "--format=%s").trim()).toBe("Count rule uses in memory");
    expect(readFileSync(usesLog(), "utf-8")).toBe("");
    expect(readFileSync(result.reportPath as string, "utf-8")).toContain("memory fold: 2 uses counted into 1 file.");
  });

  it("records a failed fold as failed and still runs the rest of the night", async () => {
    quiet("2026-10-01");
    waiting();
    writeFileSync(join(workspace.dir, ".git", "MERGE_HEAD"), git(workspace.dir, "rev-parse", "HEAD"));
    await fx.writeStanding([nodeJob("after", "0")]);
    const result = await night([], undefined);

    expect(result.records.map((record) => [record.jobId, record.outcome])).toEqual([
      ["free-fold-work", "failed"],
      ["free-after", "completed"],
    ]);
    expect(byId(result.records, "free-fold-work").detail).toContain("middle of a merge");
    expect(readFileSync(usesLog(), "utf-8")).toBe(useLine("feedback_a.md").repeat(2));
  });
});

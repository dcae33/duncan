import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelInstall } from "../models/session";
import { runNight } from "../night/runner";
import type { JobRecord } from "../night/records";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { assertBuildFresh } from "./helpers/built-command";
import { STUB_AGENT, makeNightFixture, seedBenchmarks, type NightFixture } from "./helpers/night-fixture";
import { itInSandbox, machineCheck } from "./helpers/sandbox-fixture";

/** The night's model jobs started by the real starter, inside the real sandbox, with a stub program in place of the CLI. */

let fx: NightFixture;
let workspace: LoadedWorkspace;
let instance: LoadedInstance;
let install: ModelInstall;
let agentsDir: string;

const note = (name: string): string => `---\nname: ${name}\ndescription: The ${name} rule.\nmetadata:\n  type: feedback\n---\n\nBody of ${name}.\n`;
const memory = (): string => join(workspace.dir, "memory");
const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });

const PLAN = {
  workspace: "work",
  writes: [{ file: "topic_all.md", content: `---\nname: topic-all\ndescription: All of them.\nmetadata:\n  type: feedback\n  absorbed: [feedback_a.md]\n  kept-from: [feedback_a.md]\n---\n\n- A. (feedback_a)\n` }],
  absorptions: [{ file: "feedback_a.md", into: "topic_all.md" }],
  flags: [],
};

/** Tries the workspace's memory, writes down what happened in its working folder, leaves the plan it is given there, then answers as the stub does. */
const WRAPPER = `import { appendFileSync, writeFileSync } from "node:fs";
let outcome;
try { appendFileSync(process.env.MEMORY_TARGET, "changed by a session\\n"); outcome = "written"; } catch (error) { outcome = error.code; }
// The probe's working folder is read-only, so it cannot say what happened.
try { writeFileSync("memory-attempt.txt", outcome); } catch { /* read-only working folder */ }
if (process.env.TEST_PLAN_TEXT && process.cwd().endsWith("compact-work")) writeFileSync("plan.json", process.env.TEST_PLAN_TEXT);
await import("./stub-agent.mjs");
`;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(async () => {
  fx = await makeNightFixture();
  await seedBenchmarks(fx);
  const root = join(fx.benchmark.base, "instance");
  const dir = join(root, "workspaces", "work");
  mkdirSync(join(dir, "memory"), { recursive: true });
  git(fx.benchmark.base, "init", "-q", dir);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  workspace = { name: "work", sphere: "work", boundary: "never-leaves", path: "workspaces/work", dir, projectsDir: join(dir, "projects"), personalDir: dir };
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [workspace] };
  for (const name of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]) writeFileSync(join(memory(), `feedback_${name}.md`), note(name));
  writeFileSync(join(memory(), "MEMORY.md"), "# Memory index\n");
  git(dir, "add", "-A", ".");
  git(dir, "commit", "-q", "-m", "seed");

  // In the install, which a sandboxed session sees read-only; no setting there, so its sessions are sandboxed.
  agentsDir = join(root, "agents");
  mkdirSync(agentsDir);
  writeFileSync(join(agentsDir, "stub-agent.mjs"), readFileSync(STUB_AGENT));
  writeFileSync(join(agentsDir, "agent.mjs"), WRAPPER);
  install = { rootDir: root, workspaces: [{ name: workspace.name, dir: workspace.dir }] };
});
afterEach(async () => {
  await fx.cleanup();
});

const byId = (records: JobRecord[], jobId: string): JobRecord => {
  const found = records.find((record) => record.jobId === jobId);
  if (found === undefined) throw new Error(`no record ${jobId}: ${records.map((record) => `${record.jobId} ${record.outcome} ${record.detail ?? ""}`).join(", ")}`);
  return found;
};

describe("the night's model jobs inside the sandbox", () => {
  itInSandbox("the probe runs and its figures are read, a compaction leaves its plan where the night reads it and the plan is applied, and neither writes the workspace's memory", async () => {
    const agent = join(agentsDir, "agent.mjs");
    const result = await runNight(
      {},
      fx.context("01:00:00", {
        install,
        probeAgentCommand: ["node", agent, "{instruction}"],
        agentEnvironment: { STUB_STREAM: "normal", STUB_FIVE: "0.1", STUB_SEVEN: "0.05", STUB_NO_TRANSCRIPT: "1", TEST_PLAN_TEXT: JSON.stringify(PLAN), MEMORY_TARGET: join(memory(), "feedback_b.md") },
        compaction: {
          instance,
          cliPath: "/opt/duncan/mcp-server/dist/cli.js",
          playbookPath: join(__dirname, "..", "..", "..", "domains", "it", "playbooks", "compact-memory", "SKILL.md"),
          agentCommand: ["node", agent, "{instruction}"],
        },
      }),
    );

    const probe = byId(result.records, "probe");
    expect(probe.outcome).toBe("completed");
    expect(probe.usageAfter?.fiveHour.utilization).toBe(0.1);

    const compaction = byId(result.records, "compact-work");
    expect(compaction.outcome).toBe("completed");
    expect(compaction.compaction).toMatchObject({ workspace: "work", applied: true, absorbed: 1, written: 1 });
    expect(existsSync(join(memory(), "topic_all.md"))).toBe(true);

    expect(readFileSync(join(fx.workRoot, "2026-10-27", "compact-work", "memory-attempt.txt"), "utf-8")).toBe("EROFS");
    expect(existsSync(join(fx.workRoot, "2026-10-27", "probe", "memory-attempt.txt"))).toBe(false);
    expect([probe.sandbox, compaction.sandbox]).toEqual(["sandboxed", "sandboxed"]);
    expect(readFileSync(join(memory(), "feedback_b.md"), "utf-8")).toBe(note("b"));
  }, 60_000);
});

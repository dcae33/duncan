import { readFile } from "node:fs/promises";
import { join } from "node:path";

// host-files -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { planMigration, summarizePlan } from "../instance-migration/plan";
import { SUITE_REASON, carryHostSettings, carryStandingJobs } from "../instance-migration/host-files";
import { parseStanding } from "../night/schema";
import { HOST_SETTINGS_TEMPLATE, renderHostSettings } from "../self-improving/host-settings";
import { OWN_ENTRIES, makeOldInstance, type OldInstanceFixture } from "./helpers/old-instance-fixture";

const entryText = (name: string): string => `permissions.allow: ${JSON.stringify(name)}`;

describe("the own host settings", () => {
  let fixture: OldInstanceFixture;
  beforeEach(async () => {
    fixture = await makeOldInstance();
  });
  afterEach(() => fixture.cleanup());

  it("joins 16 own entries once each with the two the local file already holds, and no more", async () => {
    const carry = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    const allow = (JSON.parse(carry.localText!) as { permissions: { allow: string[] } }).permissions.allow;
    expect(allow).toEqual(["Bash(already:*)", "Bash(another:*)", ...OWN_ENTRIES]);
    expect(carry.carried).toHaveLength(16);
    expect(carry.conflicts).toEqual([]);
  });

  it("gives the same file when run again over its own result", async () => {
    const first = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    await fixture.put(".claude/settings.local.json", first.localText!);
    const second = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    expect(second.localText).toBe(first.localText);
    expect(second.carried).toEqual([]);
  });

  it("leaves out an entry the operator left and lists it with the reason", async () => {
    const left = [{ entry: entryText(OWN_ENTRIES[3]), reason: "names another machine" }];
    const carry = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir, left);
    expect(carry.localText).not.toContain(OWN_ENTRIES[3]);
    expect(carry.carried).toHaveLength(15);
    expect(carry.left).toEqual(left);
  });

  it("refuses to leave an entry the old file does not hold as its own", async () => {
    await expect(carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir, [{ entry: entryText("Bash(nothing:*)"), reason: "x" }])).rejects.toThrow(/does not hold as its own/);
  });

  it("keeps the local file as it is when there is nothing of its own to carry", async () => {
    await fixture.put(".claude/settings.json", await readFile(join(fixture.engineDir, HOST_SETTINGS_TEMPLATE), "utf-8"));
    const carry = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    expect(carry.localText).toBe(await readFile(join(fixture.oldRoot, ".claude/settings.local.json"), "utf-8"));
    expect(carry.carried).toEqual([]);
  });

  it("generates the template's file with its paths into the engine folder", async () => {
    const carry = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    expect(carry.generated).toBe(renderHostSettings(await readFile(join(fixture.engineDir, HOST_SETTINGS_TEMPLATE), "utf-8"), fixture.newRoot, fixture.engineDir));
    expect(carry.generated).toContain("engine/1.0.0/.claude/hooks/");
    expect(carry.generated).not.toContain("Bash(own00:*)");
  });
});

describe("the night's standing jobs", () => {
  const text = `# Standing jobs.\njobs:\n  # The suite.\n  - id: tests\n    command: [node, mcp-server/dist/cli.js, heavy-run, '{"command":["npm","test"],"cwd":"mcp-server"}']\n    cwd: .\n  # Drift.\n  - id: validate\n    command: [node, mcp-server/dist/cli.js, validate, '{"project":"shop"}']\n    cwd: .\n  - id: report\n    command: [node, dist/cli.js, usage-report, '{}']\n    cwd: mcp-server\n    days: [monday]\n`;

  it("rewrites the engine's command to the launcher, keeps comments and still parses as the night reads it", () => {
    const carried = carryStandingJobs(text);
    expect(carried.rewritten).toEqual(["validate", "report"]);
    expect(carried.text).toContain("# Drift.");
    expect(carried.text).toContain("# Standing jobs.");
    const parsed = parseStanding(carried.text).item!;
    expect(parsed.jobs.map((job) => job.command[0])).toEqual(["./duncan", "../duncan"]);
    expect(parsed.jobs[0].command.slice(1)).toEqual(["validate", '{"project":"shop"}']);
    expect(parsed.jobs[1].days).toEqual(["monday"]);
  });

  it("leaves out a job that runs the engine's own suite and lists it", () => {
    const carried = carryStandingJobs(text);
    expect(carried.leftOut).toEqual([{ id: "tests", reason: SUITE_REASON }]);
    expect(carried.text).not.toContain("id: tests");
  });

  it("takes the comment of the job it leaves out and keeps the file's heading and the comments of the jobs that stay", () => {
    const carried = carryStandingJobs(text);
    expect(carried.text).not.toContain("# The suite.");
    expect(carried.text).toContain("# Standing jobs.\njobs:");
    expect(carried.text).toContain("  # Drift.\n  - id: validate");

    const commented = "# Standing jobs of the install.\njobs:\n  # Checks the plans.\n  - id: validate\n    command: [node, mcp-server/dist/cli.js, validate, '{}']\n    cwd: .\n  # Runs the suite.\n  - id: tests\n    command: [npm, test]\n    cwd: .\n  # Reports usage.\n  - id: report\n    command: [node, mcp-server/dist/cli.js, usage-report, '{}']\n    cwd: .\n";
    const middle = carryStandingJobs(commented);
    expect(middle.leftOut.map((job) => job.id)).toEqual(["tests"]);
    expect(middle.text).not.toContain("Runs the suite");
    for (const kept of ["# Standing jobs of the install.", "# Checks the plans.", "# Reports usage."]) expect(middle.text).toContain(kept);
    expect(parseStanding(middle.text).item!.jobs.map((job) => job.id)).toEqual(["validate", "report"]);
  });

  it("leaves a job that does not start the engine as it is", () => {
    const other = "jobs:\n  - id: disk\n    command: [df, -h]\n    cwd: .\n";
    expect(carryStandingJobs(other)).toEqual({ text: other, rewritten: [], leftOut: [] });
  });
});

describe("an old root's init files and command wrappers", () => {
  const GENERATED = [
    ["CLAUDE.md", "a generated init file, written again in the new install"],
    ["AGENTS.md", "a generated init file, written again in the new install"],
    ["GEMINI.md", "a generated init file, written again in the new install"],
    [".cursorrules", "a generated init file, written again in the new install"],
    [".github/copilot-instructions.md", "a generated init file, written again in the new install"],
    [".claude/skills/catchup/SKILL.md", "a generated command wrapper, written again in the new install"],
    [".gemini/commands/catchup.toml", "a generated command wrapper, written again in the new install"],
    [".cursor/commands/catchup.md", "a generated command wrapper, written again in the new install"],
  ] as const;

  it("are still generated, with their reasons, and counted under the same heading", async () => {
    const fixture = await makeOldInstance();
    try {
      const generatedBefore = (summarizePlan(await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir })).files as Record<string, number>).generated;
      for (const [path] of GENERATED) await fixture.put(path, "generated\n");
      const plan = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir });
      for (const [path, reason] of GENERATED) expect(plan.files.find((file) => file.path === path)).toMatchObject({ answer: "generated", reason });
      const counted = (summarizePlan(plan).files as Record<string, number>).generated;
      // CLAUDE.md is in the fixture already.
      expect(counted - generatedBefore).toBe(GENERATED.length - 1);
    } finally {
      await fixture.cleanup();
    }
  });
});

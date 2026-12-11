import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";

// host-files -> host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { planMigration, summarizePlan } from "../instance-migration/plan";
import { SUITE_REASON, carryHostSettings, carryStandingJobs, ownIgnoreLines } from "../instance-migration/host-files";
import { parseStanding } from "../night/schema";
import { installIgnoreText } from "../workspaces/install-init";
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

  it("carries only the person's own entry from a file that also holds the retired curl and wget rules", async () => {
    const template = JSON.parse(await readFile(join(fixture.engineDir, HOST_SETTINGS_TEMPLATE), "utf-8")) as { permissions: { allow: string[] } };
    template.permissions.allow.push("Bash(curl:*)", "Bash(wget:*)", "Bash(mine:*)");
    await fixture.put(".claude/settings.json", `${JSON.stringify(template, null, 2)}\n`);
    const carry = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    expect(carry.kept).toEqual([entryText("Bash(mine:*)")]);
    expect(carry.carried).toEqual([entryText("Bash(mine:*)")]);
    expect(carry.localText).toContain("Bash(mine:*)");
    expect(carry.localText).not.toContain("curl");
    expect(carry.localText).not.toContain("wget");
  });

  it("generates the template's file with its paths into the engine folder", async () => {
    const carry = await carryHostSettings(fixture.oldRoot, fixture.newRoot, fixture.engineDir);
    expect(carry.generated).toBe(renderHostSettings(await readFile(join(fixture.engineDir, HOST_SETTINGS_TEMPLATE), "utf-8"), fixture.newRoot, fixture.engineDir));
    expect(carry.generated).toContain("engine/1.0.0/.claude/hooks/");
    expect(carry.generated).not.toContain("Bash(own00:*)");
  });
});

describe("what the old ignore file and the kept settings entries say that the install does not", () => {
  let fixture: OldInstanceFixture;
  beforeEach(async () => {
    fixture = await makeOldInstance();
  });
  afterEach(() => fixture.cleanup());
  const plan = (options: { keepName?: boolean; livedAt?: string; homeFolder?: string } = {}) => planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, ...options });
  const withEntries = async (entries: string[]): Promise<void> => {
    const template = JSON.parse(await readFile(join(fixture.engineDir, HOST_SETTINGS_TEMPLATE), "utf-8")) as { permissions: { allow: string[] } };
    template.permissions.allow.push(...entries);
    await fixture.put(".claude/settings.json", `${JSON.stringify(template, null, 2)}\n`);
  };

  it("lists the two lines of its own that an old ignore file holds, and none the install's file holds", async () => {
    await fixture.put(".gitignore", "# mine\n\nnode_modules/\n.env\nsecrets-of-jane.txt\n/engine/\n  \nscratch-billing/\nsecrets-of-jane.txt\n");
    const result = await plan();
    expect(result.ignoreLines).toEqual(["secrets-of-jane.txt", "scratch-billing/"]);
    expect(summarizePlan(result).ignoreLines).toEqual(["secrets-of-jane.txt", "scratch-billing/"]);
  });

  it("lists nothing for a root with no ignore file", async () => {
    await rm(join(fixture.oldRoot, ".gitignore"));
    expect((await plan()).ignoreLines).toEqual([]);
  });

  it("compares with the text the install is given and with nothing else", async () => {
    const text = await installIgnoreText(fixture.engineDir);
    await fixture.put(".gitignore", text);
    expect((await plan()).ignoreLines).toEqual([]);
    expect(ownIgnoreLines("a\n# b\n\nc\n", "c\n")).toEqual(["a"]);
  });

  it("flags a kept entry that names a moved path with the path that resolves now, and carries it unchanged", async () => {
    await withEntries(["Bash(node domains/it/tools/convert.mjs:*)", "Bash(ls codebases/shop:*)", "Bash(own:*)"]);
    const result = await plan();
    expect(result.settingsEntriesFlagged).toEqual([{ entry: 'permissions.allow: "Bash(node domains/it/tools/convert.mjs:*)"', mention: "domains/it/tools/convert.mjs", now: "workspaces/work/tools/convert.mjs" }]);
    expect(summarizePlan(result).settingsEntriesFlagged).toEqual(result.settingsEntriesFlagged);
    const local = JSON.parse(result.writes.find((write) => write.to === ".claude/settings.local.json")!.text) as { permissions: { allow: string[] } };
    expect(local.permissions.allow).toEqual(expect.arrayContaining(["Bash(node domains/it/tools/convert.mjs:*)", "Bash(ls codebases/shop:*)", "Bash(own:*)"]));
  });

  it("flags an entry that names the lived-at folder only with keepName, under the new folder", async () => {
    const livedAt = "/home/jane/instances/billing-home";
    await withEntries([`Bash(ls ${livedAt}/codebases/shop:*)`, "Bash(own:*)"]);
    expect((await plan({ livedAt, homeFolder: "/home/jane" })).settingsEntriesFlagged).toEqual([]);
    const keeping = await plan({ livedAt, homeFolder: "/home/jane", keepName: true });
    expect(keeping.settingsEntriesFlagged).toEqual([{ entry: `permissions.allow: "Bash(ls ${livedAt}/codebases/shop:*)"`, mention: "codebases/shop", now: `${fixture.newRoot}/codebases/shop` }]);
  });

  it("does not flag an entry the operator left, or one that names neither", async () => {
    await withEntries(["Bash(node domains/it/tools/convert.mjs:*)", "Bash(git status:*)"]);
    expect((await plan()).settingsEntriesFlagged).toHaveLength(1);
    const left = [{ settingsEntry: 'permissions.allow: "Bash(node domains/it/tools/convert.mjs:*)"', leave: "names the old tool" }];
    const result = await planMigration({ oldRoot: fixture.oldRoot, engineDir: fixture.engineDir, placements: left });
    expect(result.settingsEntriesFlagged).toEqual([]);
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

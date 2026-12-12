import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRunSettings } from "../benchmark/run-dir";
import { LIMIT_DENIALS } from "../models/limit";
import { SANDBOX_SETTING_DENIALS } from "../sandbox/setting";
import { secretDenials } from "../secrets/list";
import { DENIED_COMMANDS, buildCompactionSettings, buildNightSettings, writeNightSettings } from "../night/settings";

const request = { workDir: "/cache/night-shift/2026-10-27/probe", nightDir: "/repo/assistant/night-shift/nights/2026-10-27" };

type Permissions = { defaultMode: string; allow: string[]; deny: string[] };
const permissions = (): Permissions => buildNightSettings(request).permissions as Permissions;

describe("the night model-job settings", () => {
  it("runs in dontAsk mode, which denies whatever is not allowed", () => {
    expect(permissions().defaultMode).toBe("dontAsk");
  });

  it("allows reads everywhere and edits and writes only under the job's directory and the night's, in the double-slash form", () => {
    const { allow } = permissions();
    expect(allow).toContain("Read(//**)");
    expect(allow.filter((rule) => !rule.startsWith("Read("))).toEqual([
      "Edit(//cache/night-shift/2026-10-27/probe/**)",
      "Write(//cache/night-shift/2026-10-27/probe/**)",
      "Edit(//repo/assistant/night-shift/nights/2026-10-27/**)",
      "Write(//repo/assistant/night-shift/nights/2026-10-27/**)",
    ]);
  });

  it("allows no other Edit, Write or Bash: a write anywhere else is outside every allow rule", () => {
    const { allow } = permissions();
    expect(allow.some((rule) => rule.startsWith("Bash"))).toBe(false);
    const writeRules = allow.filter((rule) => rule.startsWith("Edit(") || rule.startsWith("Write("));
    expect(writeRules.every((rule) => rule.includes("/probe/**") || rule.includes("/nights/2026-10-27/**"))).toBe(true);
  });

  it.each([
    "rm",
    "git commit",
    "git push",
    "git reset",
    "git restore",
    "git clean",
    "git checkout",
    "git switch",
    "git stash",
    "git branch -d",
    "git branch -D",
    "git worktree remove",
  ])("denies %s", (command) => {
    expect(permissions().deny).toContain(`Bash(${command}:*)`);
  });

  it("denies the benchmark runner and the recall eval wherever they appear in a command, and lists nothing else but the limit's, the sandbox setting's and the list of secrets files'", () => {
    expect(permissions().deny).toContain("Bash(*benchmark-run*)");
    expect(permissions().deny).toContain("Bash(*memory-recall-eval*)");
    expect(permissions().deny).toHaveLength(DENIED_COMMANDS.length + 2 + LIMIT_DENIALS.length + SANDBOX_SETTING_DENIALS.length + secretDenials().length);
  });

  it("writes the same rules the benchmark runner would for the same directory", () => {
    const night = buildNightSettings({ workDir: "/abs/run", nightDir: "/abs/night" }).permissions as Permissions;
    const run = buildRunSettings({}, "/abs/run", [], {}).permissions as { allow: string[] };
    expect(run.allow).toContain("Edit(//abs/run/**)");
    expect(night.allow).toContain("Edit(//abs/run/**)");
  });

  it("is written to a file as JSON", async () => {
    const directory = mkdtempSync(join(tmpdir(), "night-settings-"));
    try {
      const path = join(directory, "nested", "probe.settings.json");
      await writeNightSettings(path, request);
      expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual(buildNightSettings(request));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("what no session with nobody watching may change", () => {
  const install = mkdtempSync(join(tmpdir(), "night-settings-install-"));
  afterAll(() => rmSync(install, { recursive: true, force: true }));
  const settingsRules = [`Edit(/${install}/config.json)`, `Write(/${install}/config.json)`, `Edit(/${install}/mcp-server/config.json)`, `Write(/${install}/mcp-server/config.json)`];
  const compaction = { workDir: "/cache/work", memoryDir: "/repo/memory", cliPath: "/repo/cli.js" };

  it("is denied to the night's jobs: the limit's command and file, and the install's settings file by its path", () => {
    const { deny } = buildNightSettings({ ...request, installRoot: install }).permissions as Permissions;
    expect(deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS, ...settingsRules]));
    expect(deny).toEqual(expect.arrayContaining(["Bash(*models-limit*)", "Edit(**/spending-limit.yaml)", "Write(**/spending-limit.yaml)", "Edit(**/assistant/models/**)", "Write(**/assistant/models/**)"]));
  });

  it("is denied to a compaction job", () => {
    const { deny } = buildCompactionSettings({ ...compaction, installRoot: install }).permissions as Permissions;
    expect(deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS, ...settingsRules, "Bash(*memory-compact-apply*)"]));
  });

  it("is denied to a benchmark run, and the limit is denied also where no install is named", () => {
    const { deny } = buildRunSettings({}, "/abs/run", [], {}, [], install).permissions as Permissions;
    expect(deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS, ...settingsRules, "Bash(*benchmark-run*)"]));
    for (const named of [buildRunSettings({}, "/abs/run", [], {}), buildNightSettings(request), buildCompactionSettings(compaction)]) {
      expect((named.permissions as Permissions).deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS]));
    }
  });

  it("does not deny a file named config.json that belongs to something else", () => {
    const { deny } = buildRunSettings({}, "/abs/run", [], {}, [], install).permissions as Permissions;
    expect(deny.filter((rule) => rule.includes("config.json")).every((rule) => rule.includes(install))).toBe(true);
  });

  it("holds one list of the limit's denials for all three and the shipped file", () => {
    expect(LIMIT_DENIALS).toEqual(["Bash(*models-limit*)", "Edit(**/spending-limit.yaml)", "Write(**/spending-limit.yaml)", "Edit(**/assistant/models/**)", "Write(**/assistant/models/**)"]);
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { NightError, assertWorkRootIsolated, nightPaths } from "../night/paths";
import { parseOverride, parseQueueEntry, parseSkip, parseStanding } from "../night/schema";
import { resolveNightShiftDir, resolveNightWorkDir } from "../workspaces/part-settings";

const entry = (overrides: Record<string, unknown> = {}) =>
  stringify({ id: "round-1", kind: "benchmark", planId: "round-20261027-abc", queuedAt: "2026-10-26T20:00:00Z", ...overrides });

describe("the queue entry", () => {
  it("validates a hand-written entry, with and without a note", () => {
    expect(parseQueueEntry(entry(), "round-1.yaml").problems).toEqual([]);
    expect(parseQueueEntry(entry({ note: "calibration" }), "round-1.yaml").item?.note).toBe("calibration");
  });

  it("refuses a misspelt field by name", () => {
    const { problems } = parseQueueEntry(entry({ planid: "x" }), "round-1.yaml");
    expect(problems.join("\n")).toMatch(/round-1\.yaml.*Unrecognized key.*planid/);
  });

  it("refuses a codebase grant and an overnight task by kind", () => {
    for (const kind of ["codebase-grant", "overnight-task"]) {
      const { item, problems } = parseQueueEntry(entry({ kind }), "round-1.yaml");
      expect(item).toBeUndefined();
      expect(problems.join("\n")).toContain(`kind "${kind}" is refused`);
    }
  });

  it("refuses an id that differs from the file name, a missing plan id and a bad time", () => {
    expect(parseQueueEntry(entry({ id: "other" }), "round-1.yaml").problems[0]).toContain('must equal the file name "round-1"');
    expect(parseQueueEntry(stringify({ id: "round-1", kind: "benchmark", queuedAt: "2026-10-26T20:00:00Z" }), "round-1.yaml").problems.join()).toContain("planId");
    expect(parseQueueEntry(entry({ queuedAt: "tonight" }), "round-1.yaml").problems.join()).toContain("queuedAt");
  });
});

describe("standing jobs", () => {
  const standing = (job: Record<string, unknown>) => stringify({ jobs: [{ id: "tests", command: ["npm", "test"], cwd: "mcp-server", ...job }] });

  it("validates a hand-written file and defaults the timeout to 30 minutes", () => {
    const parsed = parseStanding(standing({ days: ["monday", "friday"] }));
    expect(parsed.problems).toEqual([]);
    expect(parsed.item?.jobs[0]).toMatchObject({ timeoutMinutes: 30, days: ["monday", "friday"] });
  });

  it("refuses a misspelt field, a shell string, a timeout over 120 and an unknown weekday", () => {
    expect(parseStanding(standing({ timeout: 5 })).problems.join()).toContain("timeout");
    expect(parseStanding(standing({ command: "npm test" })).problems.join()).toContain("command");
    expect(parseStanding(standing({ timeoutMinutes: 121 })).problems.join()).toContain("timeoutMinutes");
    expect(parseStanding(standing({ days: ["funday"] })).problems.join()).toContain("days");
  });

  it("refuses a command that starts claude or names benchmark-run", () => {
    expect(parseStanding(standing({ command: ["claude", "-p", "hi"] })).problems.join()).toContain('"claude" is refused');
    expect(parseStanding(standing({ command: ["/usr/local/bin/claude"] })).problems.join()).toContain('"claude" is refused');
    expect(parseStanding(standing({ command: ["node", "mcp-server/dist/cli.js", "benchmark-run"] })).problems.join()).toContain('"benchmark-run" is refused');
  });

  it("refuses a cwd outside the config root and duplicate ids", () => {
    expect(parseStanding(standing({ cwd: "/etc" })).problems.join()).toContain("relative to the config root");
    expect(parseStanding(standing({ cwd: "../x" })).problems.join()).toContain("relative to the config root");
    const twice = stringify({ jobs: [{ id: "a", command: ["true"], cwd: "." }, { id: "a", command: ["true"], cwd: "." }] });
    expect(parseStanding(twice).problems.join()).toContain("unique");
  });
});

describe("the skip file and the weekly override", () => {
  it("validate and refuse unknown fields", () => {
    expect(parseSkip(stringify({ date: "2026-10-27", setAt: "2026-10-26T20:00:00Z", reason: "travelling" }), "2026-10-27.yaml").problems).toEqual([]);
    expect(parseSkip(stringify({ date: "2026-10-27", setAt: "2026-10-26T20:00:00Z", why: "x" }), "2026-10-27.yaml").problems.join()).toContain("why");
    expect(parseOverride(stringify({ ceiling: 0.7, setAt: "2026-10-26T20:00:00Z" }), "o.yaml").problems).toEqual([]);
    expect(parseOverride(stringify({ ceiling: 1.5, setAt: "2026-10-26T20:00:00Z" }), "o.yaml").problems.join()).toContain("ceiling");
    expect(parseOverride(stringify({ ceilling: 0.7, setAt: "2026-10-26T20:00:00Z" }), "o.yaml").problems.join()).toContain("ceilling");
  });
});

describe("the night's directories", () => {
  let base: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "night-paths-"));
  });
  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it("resolves the records root from the environment, then the file, then the config root", () => {
    expect(resolveNightShiftDir("/file", "/env", "/root")).toBe("/env");
    expect(resolveNightShiftDir("/file", "  ", "/root")).toBe("/file");
    expect(resolveNightShiftDir(undefined, undefined, "/root")).toBe("/root/assistant/night-shift");
  });

  it("resolves the work root from the environment, then the file, then the cache directory", () => {
    expect(resolveNightWorkDir("/file", "/env", "/cache")).toBe("/env");
    expect(resolveNightWorkDir("/file", undefined, "/cache")).toBe("/file");
    expect(resolveNightWorkDir(undefined, undefined, "/cache")).toBe("/cache/duncan/night-shift");
  });

  it("lays the files out as declared", () => {
    const paths = nightPaths("/n");
    expect(paths.queueDir).toBe("/n/queue");
    expect(paths.skipFile("2026-10-27")).toBe("/n/skip/2026-10-27.yaml");
    expect(paths.overrideFile(1793000000)).toBe("/n/overrides/weekly-1793000000.yaml");
    expect(paths.jobFile("2026-10-27", "probe")).toBe("/n/nights/2026-10-27/jobs/probe.json");
  });

  it.each(["CLAUDE.md", "AGENTS.md", ".ai", ".git"])("refuses a work root under a directory holding %s", (marker) => {
    const repository = join(base, "repository");
    mkdirSync(join(repository, "work"), { recursive: true });
    if (marker === ".ai" || marker === ".git") mkdirSync(join(repository, marker));
    else writeFileSync(join(repository, marker), "x");
    expect(() => assertWorkRootIsolated(join(repository, "work"))).toThrow(NightError);
    expect(() => assertWorkRootIsolated(join(repository, "work"))).toThrow(new RegExp(`holds ${marker.replace(".", "\\.")}`));
  });

  it("accepts a work root with no marker above it", () => {
    expect(() => assertWorkRootIsolated(join(base, "work"))).not.toThrow();
  });
});

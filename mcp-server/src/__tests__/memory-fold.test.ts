import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CompactRefused } from "../memory/compact";
import { foldUses } from "../memory/fold";
import { REMINDER_USE_LOG } from "../memory/reminder";
import { fingerprintOf, scanMemory } from "../memory/scan";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";

const NOW = new Date("2026-11-20T10:00:00Z");
const KNOWN = ["feedback_short_commits.md", "project_alpha.md"];

let root: string;
let instance: LoadedInstance;
let work: LoadedWorkspace;

const memory = (): string => join(work.personalDir, "memory");
const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });
const logPath = (): string => join(root, REMINDER_USE_LOG);
const useLine = (file: string, date: string): string => `${JSON.stringify({ date, path: `workspaces/work/memory/${file}`, event: "UserPromptSubmit" })}\n`;
const note = (name: string, description: string, extra = ""): string => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\nBody.\n`;

function makeWorkspace(name: string, initialize: boolean): LoadedWorkspace {
  const dir = join(root, "workspaces", name);
  mkdirSync(join(dir, "memory"), { recursive: true });
  mkdirSync(join(dir, "projects"), { recursive: true });
  if (initialize) {
    git(root, "init", "-q", dir);
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "user.name", "Test");
  }
  return { name, sphere: name, boundary: "never-leaves", path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
}

function commitAll(directory: string): void {
  git(directory, "add", "-A", ".");
  git(directory, "commit", "-q", "-m", "seed");
}

function tree(directory: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) walk(join(current, entry.name), `${prefix}${entry.name}/`);
      else found[`${prefix}${entry.name}`] = readFileSync(join(current, entry.name), "utf-8");
    }
  };
  walk(directory, "");
  return found;
}

function recordRun(date: string, withFingerprints: boolean): void {
  mkdirSync(join(memory(), "_archive"), { recursive: true });
  const fingerprints = Object.fromEntries(KNOWN.map((name) => [name, fingerprintOf(readFileSync(join(memory(), name), "utf-8"))]));
  writeFileSync(join(memory(), "_archive", "MAP.json"), `${JSON.stringify({ runs: [{ date, absorbed: 0, written: 0, known: KNOWN, ...(withFingerprints ? { fingerprints } : {}) }] }, null, 1)}\n`);
}

function seedLog(text: string): void {
  mkdirSync(join(root, "assistant", "self-improving"), { recursive: true });
  writeFileSync(logPath(), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "duncan-fold-"));
  work = makeWorkspace("work", true);
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [work] };
  writeFileSync(join(memory(), "feedback_short_commits.md"), note("short-commits", "One short line.", "use-count: 2\nlast-used: 2026-10-01\n"));
  writeFileSync(join(memory(), "project_alpha.md"), note("alpha", "Alpha facts."));
  writeFileSync(join(memory(), "MEMORY.md"), "# Memory index\n");
  recordRun("2026-11-01", true);
  commitAll(work.dir);
  const old = new Date("2026-10-20T00:00:00Z");
  for (const name of KNOWN) utimesSync(join(memory(), name), old, old);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("memory-fold", () => {
  it("changes only the two fields, in one commit, and takes the counted lines out of the log", async () => {
    seedLog(useLine("feedback_short_commits.md", "2026-11-10") + useLine("feedback_short_commits.md", "2026-11-12") + useLine("project_alpha.md", "2026-11-11"));
    const commits = git(work.dir, "rev-list", "--count", "HEAD").trim();

    const result = await foldUses(instance, work, NOW);

    expect(result).toMatchObject({ workspace: "work", usesCounted: 3, filesTouched: ["feedback_short_commits.md", "project_alpha.md"], usesDropped: 0 });
    expect(result.commit).toBe(git(work.dir, "rev-parse", "HEAD").trim());
    expect(Number(git(work.dir, "rev-list", "--count", "HEAD").trim())).toBe(Number(commits) + 1);
    expect(git(work.dir, "log", "-1", "--format=%s").trim()).toBe("Count rule uses in memory");
    expect(git(work.dir, "status", "--short")).toBe("");

    expect(readFileSync(join(memory(), "feedback_short_commits.md"), "utf-8")).toBe(note("short-commits", "One short line.", "use-count: 4\nlast-used: 2026-11-12\n"));
    expect(readFileSync(join(memory(), "project_alpha.md"), "utf-8")).toBe(note("alpha", "Alpha facts.", "use-count: 1\nlast-used: 2026-11-11\n"));
    expect(readFileSync(logPath(), "utf-8")).toBe("");

    const map = JSON.parse(readFileSync(join(memory(), "_archive", "MAP.json"), "utf-8"));
    expect(map.runs).toHaveLength(1);
    expect(map.lastFold).toBe("2026-11-20");
  });

  it("keeps a line another process adds after the log was read, and lines for other folders", async () => {
    seedLog(useLine("project_alpha.md", "2026-11-11") + `${JSON.stringify({ date: "2026-11-11", path: "workspaces/life/memory/x.md" })}\n`);
    const hook = join(work.dir, ".git", "hooks", "post-commit");
    mkdirSync(join(work.dir, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ date: "2026-11-19", path: "workspaces/work/memory/project_alpha.md" })}' >> '${logPath()}'\n`);
    chmodSync(hook, 0o755);

    await foldUses(instance, work, NOW);

    const lines = readFileSync(logPath(), "utf-8").split("\n").filter((line) => line !== "");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("workspaces/life/memory/x.md");
    expect(lines[1]).toContain("2026-11-19");
  });

  it("leaves the scan's due answer and changed list as they were, by fingerprint and by modification time", async () => {
    writeFileSync(join(memory(), "project_alpha.md"), note("alpha", "Alpha facts.", "").replace("Body.", "A new rule."));
    commitAll(work.dir);
    seedLog(useLine("feedback_short_commits.md", "2026-11-10") + useLine("project_alpha.md", "2026-11-11"));
    const before = scanMemory(instance, work, NOW);
    expect(before).toMatchObject({ due: true, changedSinceLastRun: ["project_alpha.md"] });

    await foldUses(instance, work, NOW);
    const after = scanMemory(instance, work, NOW);
    expect([after.due, after.changedSinceLastRun, after.newSinceLastRun, after.dueReasons]).toEqual([before.due, before.changedSinceLastRun, before.newSinceLastRun, before.dueReasons]);

    // A quiet workspace stays not due, even with uses counted into it.
    writeFileSync(join(memory(), "project_alpha.md"), note("alpha", "Alpha facts."));
    recordRun("2026-11-01", false);
    commitAll(work.dir);
    const old = new Date("2026-10-20T00:00:00Z");
    for (const name of KNOWN) utimesSync(join(memory(), name), old, old);
    seedLog(useLine("feedback_short_commits.md", "2026-11-10"));
    const mtime = statSync(join(memory(), "feedback_short_commits.md")).mtimeMs;
    await foldUses(instance, work, NOW);
    expect(statSync(join(memory(), "feedback_short_commits.md")).mtimeMs).toBe(mtime);
    expect(scanMemory(instance, work, NOW)).toMatchObject({ due: false, changedSinceLastRun: [] });
  });

  it("commits uncommitted memory changes as a snapshot first", async () => {
    writeFileSync(join(memory(), "project_alpha.md"), note("alpha", "Alpha facts.").replace("Body.", "Edited."));
    seedLog(useLine("feedback_short_commits.md", "2026-11-10"));
    const commits = Number(git(work.dir, "rev-list", "--count", "HEAD").trim());
    await foldUses(instance, work, NOW);
    expect(Number(git(work.dir, "rev-list", "--count", "HEAD").trim())).toBe(commits + 2);
    expect(git(work.dir, "log", "-2", "--format=%s").trim().split("\n")).toEqual(["Count rule uses in memory", "Snapshot memory before counting uses"]);
  });

  it("changes nothing when no uses are waiting, and says so", async () => {
    seedLog(`${JSON.stringify({ date: "2026-11-11", path: "workspaces/life/memory/x.md" })}\n`);
    const before = tree(root);
    const head = git(work.dir, "rev-parse", "HEAD");
    const result = await foldUses(instance, work, NOW);
    expect(result).toEqual({ workspace: "work", usesCounted: 0, filesTouched: [], usesDropped: 0, commit: null, note: "no uses waiting" });
    expect(tree(root)).toEqual(before);
    expect(git(work.dir, "rev-parse", "HEAD")).toBe(head);
  });

  it("drops a use naming a file that no longer exists and counts it", async () => {
    seedLog(useLine("gone.md", "2026-11-10") + useLine("gone.md", "2026-11-11") + useLine("project_alpha.md", "2026-11-11"));
    const result = await foldUses(instance, work, NOW);
    expect(result).toMatchObject({ usesCounted: 1, filesTouched: ["project_alpha.md"], usesDropped: 2 });
    expect(readFileSync(logPath(), "utf-8")).toBe("");
  });

  it("drops uses for missing files a second time on the same day without a commit", async () => {
    seedLog(useLine("gone.md", "2026-11-10"));
    await foldUses(instance, work, NOW);
    const head = git(work.dir, "rev-parse", "HEAD");
    seedLog(useLine("gone.md", "2026-11-12"));
    const result = await foldUses(instance, work, NOW);
    expect(result).toMatchObject({ usesCounted: 0, filesTouched: [], usesDropped: 1, commit: null });
    expect(git(work.dir, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(logPath(), "utf-8")).toBe("");
  });

  describe("refuses and leaves the folder and the log untouched", () => {
    const refused = async (target: LoadedWorkspace, expected: string): Promise<void> => {
      seedLog(useLine("project_alpha.md", "2026-11-11"));
      const before = tree(root);
      await expect(foldUses({ ...instance, workspaces: [target] }, target, NOW)).rejects.toThrow(CompactRefused);
      await expect(foldUses({ ...instance, workspaces: [target] }, target, NOW)).rejects.toThrow(expected);
      expect(tree(root)).toEqual(before);
    };

    it("for a folder that is not in a git repository", async () => {
      const plain = makeWorkspace("plain", false);
      writeFileSync(join(plain.dir, "memory", "project_alpha.md"), note("alpha", "Alpha facts."));
      const log = `${JSON.stringify({ date: "2026-11-11", path: "workspaces/plain/memory/project_alpha.md" })}\n`;
      seedLog(log);
      const before = tree(root);
      await expect(foldUses({ ...instance, workspaces: [plain] }, plain, NOW)).rejects.toThrow("not in a git repository");
      expect(tree(root)).toEqual(before);
    });

    it("for a memory folder that git ignores", async () => {
      writeFileSync(join(work.dir, ".gitignore"), "memory/\n");
      commitAll(work.dir);
      await refused(work, "ignored by git");
    });

    it("for a repository in the middle of a merge", async () => {
      writeFileSync(join(work.dir, ".git", "MERGE_HEAD"), git(work.dir, "rev-parse", "HEAD"));
      await refused(work, "middle of a merge");
    });
  });
});

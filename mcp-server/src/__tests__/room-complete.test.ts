import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { completeCore } from "../commands/core";

/** What a close does with the latest closings: in a project with the page the oldest leave for the history. */

const project = (): string => join(TEST_ROOT, "domains", "it", "projects", "bakery");
const read = (name: string): Promise<string> => readFile(join(project(), name), "utf-8");
const today = new Date().toISOString().slice(0, 10);
const entry = (name: string, day: string, length = 7000): string => `\n---\n\n### ${name}\n\n**Completed**: ${day}\n\n${"b".repeat(length)}\n`;
const OLD = [entry("v1.9-newer-but-older-day", "2026-05-02"), entry("ovens", "2026-03-01"), entry("v0.1-flour", "2026-04-09"), entry("sacks", "2026-06-20")];
const SUMMARY = `# Summary\n${OLD.join("")}`;

async function history(): Promise<string> {
  const folder = join(project(), "history");
  if (!existsSync(folder)) return "";
  const names = (await readdir(folder)).filter((name) => name.endsWith(".md")).sort();
  return (await Promise.all(names.map((name) => read(join("history", name))))).join("");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "room-complete-"));
  await mkdir(join(project(), "state", "milestones"), { recursive: true });
  await writeFile(join(project(), "project.md"), "# bakery\n");
  await writeFile(join(project(), "summary.md"), SUMMARY);
  await writeFile(join(project(), "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n");
  await writeFile(join(project(), "state", "milestones", "m1.yaml"), "milestone: m1\ntasks:\n  P1.1:\n    status: done\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

const close = () => completeCore({ project: "bakery", milestone: "m1", summaryNotes: "Baked.", currentVersion: "2.0.0" });
const written = `\n---\n\n### m1\n\n**Completed**: ${today}\n**Plan**: unknown\n\n**Tasks Completed**:\n- P1.1\n\n**Notes**: Baked.\n`;

describe("a close in a project with the page", () => {
  beforeEach(() => writeFile(join(project(), "now.md"), "# Now\n"));

  it("moves the oldest closings out, whatever version they belong to, until the summary is within its limit", async () => {
    const answer = await close();
    const summary = await read("summary.md");
    expect(summary.length).toBeLessThanOrEqual(20000);
    expect(summary).toContain("### m1");
    expect(summary).toContain("### sacks");
    expect(summary).toContain("### v1.9-newer-but-older-day");
    expect(summary).not.toContain("### ovens");
    expect(summary).not.toContain("### v0.1-flour");
    expect(await history()).toContain("> From summary.md, moved");
    for (const old of [...OLD, written]) {
      const words = old.slice(old.indexOf("###")).replace(/\n\n---\n\n$/, "").trimEnd();
      expect((summary + (await history())).split(words)).toHaveLength(2);
    }
    expect(answer.summaryDecay).toEqual({ moved: 2 });
    expect(existsSync(join(project(), "summary-archive.md"))).toBe(false);
  });

  it("moves again at a second close though the same lines are named", async () => {
    const day = (name: string): string => entry(name, "2026-01-01", 7000);
    await writeFile(join(project(), "summary.md"), `# Summary\n${["a1", "a2", "a3"].map(day).join("")}`);
    await close();
    await writeFile(join(project(), "state", "meta.yaml"), "version: 2\nactiveMilestones: []\nlimits:\n  summary: 8000\n");
    expect((await close()).summaryDecay).toEqual({ moved: 1 });
    expect((await read("summary.md")).length).toBeLessThanOrEqual(8000);
  });

  it("writes an entry that has left for the history no second time", async () => {
    await writeFile(join(project(), "summary.md"), "# Summary\n");
    await close();
    await writeFile(join(project(), "history", "2026-01.md"), (await read("summary.md")).replace("# Summary\n", "# History\n"));
    await writeFile(join(project(), "summary.md"), "# Summary\n");
    await close();
    expect(await read("summary.md")).toBe("# Summary\n");
  });

  it("takes a closing with the headings in its notes, whatever day these name", async () => {
    const may = `${entry("may", "2026-05-02", 10)}\n### What broke on 2026-01-15\n\n### And why\n\n${"q".repeat(7000)}\n`;
    await writeFile(join(project(), "summary.md"), `# Summary\n${may}${entry("june", "2026-06-02", 14000)}`);
    expect((await close()).summaryDecay).toEqual({ moved: 1 });
    expect(await read("history/2026-05.md")).toContain(may.slice(may.indexOf("###")).trimEnd());
    expect(await read("summary.md")).not.toContain("What broke");
    expect(existsSync(join(project(), "history", "2026-01.md"))).toBe(false);
  });

  it("leaves what a person wrote between and after closings, under a heading of the first or second level", async () => {
    const risks = "## Open risks\n\nThe oven leaks.\n";
    const conventions = "# Conventions\n\n### Weighing\n\nAlways twice.\n";
    await writeFile(join(project(), "summary.md"), `# Summary\n${entry("a", "2026-01-02")}\n${risks}${entry("b", "2026-02-02")}\n${conventions}${entry("c", "2026-03-02")}`);
    await writeFile(join(project(), "state", "meta.yaml"), "version: 2\nactiveMilestones: []\nlimits:\n  summary: 1000\n");
    expect((await close()).summaryDecay).toEqual({ moved: 3 });
    const summary = await read("summary.md");
    for (const kept of [risks, conventions]) expect(summary).toContain(kept);
    for (const gone of ["### a", "### b", "### c"]) expect(summary).not.toContain(gone);
    expect(await history()).not.toContain("oven leaks");
    expect(await history()).not.toContain("Always twice");
  });

  it("finishes a close that was stopped, with each closing once, when another plan is closed", async () => {
    const part = (name: string): string => `${entry(name, "2026-02-01", 10)}\n### detail of ${name}\n\n${"c".repeat(7000)}\n`;
    await writeFile(join(project(), "summary.md"), `# Summary\n${["a1", "a2", "a3"].map(part).join("")}`);
    const summary = await read("summary.md");
    const { historyMove } = await import("../room/history");
    const lines = summary.split("\n");
    const at = (name: string): number => lines.indexOf(`### ${name}`);
    await expect(
      historyMove({
        rootDir: TEST_ROOT,
        projectDir: project(),
        project: "bakery",
        file: "summary.md",
        take: [`L${at("a1") + 1}-${at("a2")}`],
        stop: (step) => {
          if (step === "months-written") throw new Error("stopped");
        },
      }),
    ).rejects.toThrow("stopped");
    const answer = await close();
    expect(answer.summaryDecay).toEqual({ moved: 0, finished: expect.stringContaining("summary.md") });
    const all = (await read("summary.md")) + (await history());
    for (const name of ["a1", "a2", "a3", "m1"]) expect(all.split(`### ${name}\n`)).toHaveLength(2);
  });

  it("closes to the end where no history can be made, and says why nothing moved", async () => {
    await symlink("/nonexistent/x", join(project(), "history"));
    const answer = await close();
    expect(await read("summary.md")).toContain("### m1");
    expect(answer.summaryDecay).toEqual({ moved: 0, skipped: expect.any(String) });
    expect(await read("state/history.yaml")).toContain("m1");
  });

  it("closes to the end where the move fails", async () => {
    await mkdir(join(project(), "history"));
    await writeFile(join(project(), "history", ".move.json"), "{broken");
    const answer = await close();
    expect(await read("summary.md")).toContain("### m1");
    expect(answer.summaryDecay).toEqual({ moved: 0, skipped: expect.any(String) });
    expect(await read("state/history.yaml")).toContain("m1");
  });

  it("keeps the entry just written though it alone is over, and says what is over", async () => {
    await writeFile(join(project(), "todos.md"), "c".repeat(12001));
    const answer = await completeCore({ project: "bakery", milestone: "m1", summaryNotes: `### Inner\n\n${"d".repeat(21000)}`, currentVersion: "2.0.0" });
    expect(await read("summary.md")).toContain("### Inner");
    expect(await read("summary.md")).toContain("### m1");
    expect(await read("summary.md")).not.toContain("### sacks");
    expect(answer.over).toEqual([expect.stringContaining("summary.md is"), expect.stringContaining("todos.md is")].reverse());
  });
});

describe("a close in a project without the page", () => {
  it("leaves the summary as it did before, to the byte", async () => {
    const unversioned = SUMMARY.replace(/v1\.9|v0\.1/g, "the");
    await writeFile(join(project(), "summary.md"), unversioned);
    const answer = await close();
    expect(await read("summary.md")).toBe(unversioned + written);
    expect(existsSync(join(project(), "history"))).toBe(false);
    expect(answer.summaryDecay).toEqual({ moved: 0 });
    expect(answer).not.toHaveProperty("over");
  });

  it("still moves by version", async () => {
    const versions = "# S\n\n## v1.0 (2025-01-01)\n\na\n\n## v1.9 (2025-06-01)\n\nb\n";
    await writeFile(join(project(), "summary.md"), versions);
    expect((await close()).summaryDecay).toEqual({ moved: 1 });
    expect(await read("summary-archive.md")).toContain("## v1.0");
  });
});

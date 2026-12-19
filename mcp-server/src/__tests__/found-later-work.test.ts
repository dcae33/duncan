import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { FoundLaterRefusal, foundLaterFigures, readFoundLaterInput, recordFoundLater } from "../metrics/found-later";
import type { SectionContext } from "../metrics/report/index";
import { qualitySection } from "../metrics/report/steps";

/** A fault in work that had no task of its own is recorded against its plan, and the count of tasks found wrong stays true. */

const stateDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "shop", "state");
const file = (): string => join(stateDir(), "found-later.yaml");
const WORK = "the build of the release, which no task of the plan held";
const ask = (fields: Record<string, unknown> = {}) =>
  readFoundLaterInput({ project: "shop", milestone: "prices", work: WORK, by: "release-checks", missed: "the archive left out the hooks folder", ...fields });
const BEFORE = "found:\n  - milestone: prices\n    task: P1.1\n    by: later-task\n    missed: a price of zero was read as no price\n    on: 2026-12-01\n";

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "found-later-work-"));
  await mkdir(join(stateDir(), "milestones"), { recursive: true });
  await writeFile(join(stateDir(), "milestones", "prices.yaml"), "milestone: prices\ntasks:\n  P1.1:\n    status: done\n  P1.2:\n    status: done\n  P1.3:\n    status: in_progress\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

describe("a fault found later in work that had no task", () => {
  it("is written with work in place of a task, with its day", async () => {
    const recorded = await recordFoundLater(stateDir(), ask(), "2026-12-18");
    expect(recorded).toEqual({ milestone: "prices", work: WORK, by: "release-checks", missed: "the archive left out the hooks folder", on: "2026-12-18" });
    expect(parse(await readFile(file(), "utf-8"))).toEqual({ found: [recorded] });
  });

  it("leaves the tasks closed as proven and found wrong as they were, and counts one more without a task", async () => {
    await writeFile(file(), BEFORE);
    const before = await foundLaterFigures(stateDir(), "prices");
    await recordFoundLater(stateDir(), ask(), "2026-12-18");
    const after = await foundLaterFigures(stateDir(), "prices");
    expect(after).toEqual({ closedAsProven: before.closedAsProven, foundWrong: before.foundWrong, withoutTask: before.withoutTask + 1 });
    expect(after).toEqual({ closedAsProven: 2, foundWrong: 1, withoutTask: 1 });
  });

  it("refuses a plan the project does not know, by its state or by the ledger, and takes one known only by the ledger", async () => {
    await expect(recordFoundLater(stateDir(), ask({ milestone: "labels" }), "2026-12-18")).rejects.toThrow(/plan "labels" is not known to the project/);
    await writeFile(join(stateDir(), "history.yaml"), "milestones:\n  - name: labels\n    tasks:\n      P1.1:\n        status: done\n");
    expect(await recordFoundLater(stateDir(), ask({ milestone: "labels" }), "2026-12-18")).toMatchObject({ milestone: "labels", work: WORK });
  });

  it("refuses both a task and work, and neither, saying what to give", () => {
    expect(() => ask({ taskId: "P1.1" })).toThrow(/Give one of taskId, .* or work, .*; not both/);
    expect(() => ask({ work: undefined })).toThrow(/Missing required: taskId, .* or work, /);
    expect(() => ask({ work: undefined })).toThrow(FoundLaterRefusal);
  });

  it("refuses work of two lines and work over 120 characters, saying what to give", () => {
    for (const work of ["the build\nand the archive", "w".repeat(121)]) expect(() => ask({ work })).toThrow("work is one line of at most 120 characters that names the work the fault lay in");
    expect(ask({ work: "w".repeat(120) })).toMatchObject({ work: "w".repeat(120) });
  });

  it("writes the same record given twice once", async () => {
    await recordFoundLater(stateDir(), ask(), "2026-12-18");
    expect(await recordFoundLater(stateDir(), ask(), "2026-12-19")).toBeNull();
    expect(parse(await readFile(file(), "utf-8")).found).toHaveLength(1);
  });

  it("reads a file from before as before, with the same figures, and never rewrites it", async () => {
    await writeFile(file(), BEFORE);
    expect(await foundLaterFigures(stateDir(), "prices")).toEqual({ closedAsProven: 2, foundWrong: 1, withoutTask: 0 });
    expect(await readFile(file(), "utf-8")).toBe(BEFORE);
  });

  it("shows the count without a task in the usage report, with its source", async () => {
    await recordFoundLater(stateDir(), ask(), "2026-12-18");
    const context = {
      events: [],
      window: [],
      shares: { events: { attributed: 1, unattributed: 0 }, tokens: { attributed: 1, unattributed: 0 } },
      filters: { project: "shop", milestone: "prices" },
      rootDir: TEST_ROOT,
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
    } as SectionContext;
    const rows = (await qualitySection(context)).rows.filter((row) => String(row.signal).includes("found wrong later"));
    expect(rows.map((row) => [row.signal, row.count, row.source])).toEqual([
      ["closed as proven, found wrong later", 0, "state/found-later.yaml"],
      ["found wrong later, without a task", 1, "state/found-later.yaml"],
    ]);
  });
});

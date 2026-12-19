import { readFileSync } from "node:fs";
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

import { workflowCallsOf } from "../metrics/agent-event";
import { FoundLaterRefusal, foundLaterFigures, readFoundLaterInput, recordFoundLater } from "../metrics/found-later";
import type { SectionContext } from "../metrics/report/index";
import { qualitySection } from "../metrics/report/steps";

/** A fault found after a close is written down against the task, and the figures of its plan count it. */

const stateDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "shop", "state");
const ask = (fields: Record<string, unknown> = {}) =>
  readFoundLaterInput({ project: "shop", milestone: "prices", taskId: "P1.1", by: "later-task", missed: "a change of the same size in the same second was read as no change", ...fields });

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "found-later-"));
  await mkdir(join(stateDir(), "milestones"), { recursive: true });
  await writeFile(
    join(stateDir(), "milestones", "prices.yaml"),
    "milestone: prices\ntasks:\n  P1.1:\n    status: done\n  P1.2:\n    status: done\n  P1.3:\n    status: in_progress\n  P1.4:\n    status: superseded\n    reason: the question changed\n",
  );
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

describe("the record", () => {
  it("names the task, who found it, what the proof missed and the day, and the plan's figures count it", async () => {
    const recorded = await recordFoundLater(stateDir(), ask(), "2026-12-18");
    expect(recorded).toEqual({ milestone: "prices", task: "P1.1", by: "later-task", missed: "a change of the same size in the same second was read as no change", on: "2026-12-18" });
    expect(parse(await readFile(join(stateDir(), "found-later.yaml"), "utf-8"))).toEqual({ found: [recorded] });
    expect(await foundLaterFigures(stateDir(), "prices")).toEqual({ closedAsProven: 2, foundWrong: 1, withoutTask: 0 });
  });

  it("keeps a second fault of the same task and counts the task once, and the same record only once", async () => {
    await recordFoundLater(stateDir(), ask(), "2026-12-18");
    expect(await recordFoundLater(stateDir(), ask(), "2026-12-19")).toBeNull();
    await recordFoundLater(stateDir(), ask({ by: "person", missed: "the page did not fit a phone" }), "2026-12-19");
    expect(parse(await readFile(join(stateDir(), "found-later.yaml"), "utf-8")).found).toHaveLength(2);
    expect(await foundLaterFigures(stateDir(), "prices")).toEqual({ closedAsProven: 2, foundWrong: 1, withoutTask: 0 });
  });

  it("is refused for a task that never closed as proven: absent, still open or superseded", async () => {
    for (const [taskId, said] of [["P9.9", "was never closed"], ["P1.3", "is in_progress, not closed as proven"], ["P1.4", "is superseded, not closed as proven"]]) {
      await expect(recordFoundLater(stateDir(), ask({ taskId }), "2026-12-18")).rejects.toThrow(said);
    }
  });

  it("reads a closed plan's tasks from the ledger, also when its state is gone", async () => {
    await writeFile(join(stateDir(), "history.yaml"), "project: shop\nmilestones:\n  - name: labels\n    completed: '2026-12-01'\n    tasks:\n      P2.1:\n        status: done\n        name: a\n");
    expect(await recordFoundLater(stateDir(), ask({ milestone: "labels", taskId: "P2.1", by: "release-checks" }), "2026-12-18")).toMatchObject({ milestone: "labels", task: "P2.1" });
  });

  it("refuses who found it outside the four, and what was missed on more than one line or past its length", () => {
    expect(() => ask({ by: "someone" })).toThrow(FoundLaterRefusal);
    expect(() => ask({ by: "someone" })).toThrow("later-task, second-reader, release-checks, person");
    expect(() => ask({ missed: "first\nsecond" })).toThrow("one line");
    expect(() => ask({ missed: "x".repeat(301) })).toThrow("one line");
    expect(() => ask({ taskId: undefined })).toThrow("Missing required: taskId");
  });
});

describe("the figures of a plan in the usage report", () => {
  it("say how many tasks closed as proven and how many of them were found wrong later", async () => {
    await recordFoundLater(stateDir(), ask(), "2026-12-18");
    const context = {
      events: [],
      window: [],
      shares: { events: { attributed: 1, unattributed: 0 }, tokens: { attributed: 1, unattributed: 0 } },
      filters: { project: "shop", milestone: "prices" },
      rootDir: TEST_ROOT,
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
    } as SectionContext;
    const rows = (await qualitySection(context)).rows.filter((row) => String(row.signal).startsWith("closed as proven"));
    expect(rows.map((row) => [row.signal, row.count, row.source])).toEqual([
      ["closed as proven", 2, "milestone state"],
      ["closed as proven, found wrong later", 1, "state/found-later.yaml"],
    ]);
  });
});

describe("the command", () => {
  const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("is in help and in dispatch, and names the four who can find a fault", () => {
    expect(cli).toMatch(/^ {2}found-later .*later-task \| second-reader \| release-checks \| person/m);
    expect(cli).toContain('"found-later": cmdFoundLater,');
  });

  it("is read from the install's launcher as a workflow call, as the node form is, and a folder named duncan is not", () => {
    const call = { command: "found-later", project: "shop", milestone: "prices", task: "P1.1" };
    const argument = `'{"project":"shop","milestone":"prices","taskId":"P1.1","by":"person","missed":"x"}'`;
    expect(workflowCallsOf(`./duncan found-later ${argument}`)).toEqual([call]);
    expect(workflowCallsOf(`cd /work && /work/duncan found-later ${argument} | head`)).toEqual([call]);
    expect(workflowCallsOf(`node mcp-server/dist/cli.js found-later ${argument}`)).toEqual([call]);
    expect(workflowCallsOf("git -C codebases/duncan status")).toEqual([]);
  });
});

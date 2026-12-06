import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent } from "../metrics/agent-event";
import { appendAgentEvents } from "../metrics/agent-event-store";
import { DATA_POINT_REVIEWS_PATH, type DataPointReview, appendDataPointReview } from "../metrics/data-point-reviews";
import { type ReportRow, buildUsageReport } from "../metrics/report/index";

/**
 * The review listing. `cwd` was introduced on 2026-10-13 and is due from 2026-12-12; the sections
 * from 2026-12-13. Four events: two carry a cwd, one of them a usage-report call; one is a message.
 */

let root: string;
let storeDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "usage-report-review-"));
  storeDir = join(root, "store");
  const base = { v: AGENT_EVENT_SCHEMA_VERSION, host: "test", sessionId: "s", ts: "2026-12-10T09:00:00.000Z" };
  const events: AgentEvent[] = [
    { ...base, kind: "tool-call", tool: "Bash", toolUseId: "t1", cwd: "/w", workflow: [{ command: "usage-report" }] },
    { ...base, kind: "tool-call", tool: "Read", toolUseId: "t2", cwd: "/w" },
    { ...base, kind: "tool-call", tool: "Read", toolUseId: "t3" },
    { ...base, kind: "message", messageId: "m1" },
  ];
  await appendAgentEvents(storeDir, events);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const decide = (review: DataPointReview) => appendDataPointReview(join(root, DATA_POINT_REVIEWS_PATH), review);

async function review(today: string, limit = 100) {
  const report = await buildUsageReport({
    rootDir: root,
    projectsDir: join(root, "projects"),
    storeDir,
    noImport: true,
    sources: {},
    sections: ["review"],
    limit,
    today,
  });
  return report.sections.review;
}

const rowOf = (rows: ReportRow[] | undefined, name: string) => rows?.find((row) => row.name === name);

describe("the review section", () => {
  it("lists an entry past its date with its use figure", async () => {
    const section = await review("2026-12-12");
    expect(section?.basis).toBe("measured");
    expect(rowOf(section?.rows, "cwd")).toEqual({
      name: "cwd",
      owner: "capture",
      introduced: "2026-10-13",
      review: "2026-12-12",
      use: 0.5,
      measure: "share of events",
    });
    expect(rowOf(section?.rows, "kind:message")?.use).toBe(0.25);
    // Not due until tomorrow.
    expect(rowOf(section?.rows, "section:cost")).toBeUndefined();
    expect(rowOf(section?.rows, "resultTokens")).toBeUndefined();
  });

  it("counts a section's use in usage-report calls and the usage block's in snapshot-metrics calls", async () => {
    const section = await review("2026-12-14");
    expect(rowOf(section?.rows, "section:cost")).toMatchObject({ owner: "cost", use: 1, measure: "usage-report calls" });
    expect(rowOf(section?.rows, "snapshot:usage")).toMatchObject({ owner: "snapshot-metrics", use: 0, measure: "snapshot-metrics calls" });
  });

  it("drops a kept entry until its new date", async () => {
    await decide({ name: "cwd", decision: "keep", date: "2026-12-12" });
    expect(rowOf((await review("2026-12-13"))?.rows, "cwd")).toBeUndefined();
    expect(rowOf((await review("2027-02-10"))?.rows, "cwd")).toMatchObject({ review: "2027-02-10" });
  });

  it("registers the hours section, offers it for review when its date comes, and leaves a dropped one out of reports", async () => {
    expect(rowOf((await review("2027-01-14"))?.rows, "section:hours")).toBeUndefined();
    expect(rowOf((await review("2027-01-15"))?.rows, "section:hours")).toMatchObject({
      owner: "hours",
      introduced: "2026-11-16",
      review: "2027-01-15",
      measure: "usage-report calls",
    });

    await decide({ name: "section:hours", decision: "drop", date: "2027-01-15" });
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      noImport: true,
      sources: {},
      sections: ["hours"],
      today: "2027-01-16",
    });
    expect(report.sections.hours).toMatchObject({ rows: [], basis: "unmeasured" });
    expect(report.sections.hours?.notes[0]).toContain("dropped on 2027-01-15");
  });

  it("never lists a dropped entry", async () => {
    await decide({ name: "cwd", decision: "drop", date: "2026-12-12" });
    for (const today of ["2026-12-12", "2027-02-10", "2028-01-01"]) {
      expect(rowOf((await review(today))?.rows, "cwd")).toBeUndefined();
    }
  });

  it("lists the least used first, capped by limit", async () => {
    const all = await review("2026-12-14");
    const uses = (all?.rows ?? []).map((row) => row.use as number);
    expect(uses).toEqual([...uses].sort((a, b) => a - b));
    expect(all?.rows[0].use).toBe(0);

    const capped = await review("2026-12-14", 3);
    expect(capped?.rows).toHaveLength(3);
    expect(capped?.cut).toBe((all?.rows.length ?? 0) - 3);
  });

  it("says so in one line when nothing is due", async () => {
    const section = await review("2026-11-01");
    expect(section?.rows).toEqual([]);
    expect(section?.notes).toContain("nothing is due for review on 2026-11-01");
  });
});

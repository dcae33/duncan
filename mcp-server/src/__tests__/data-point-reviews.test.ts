import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type DataPointReview,
  UNDROPPABLE_FIELDS,
  appendDataPointReview,
  checkDataPointReview,
  dataPointStates,
  readDataPointReviews,
  readDroppedDataPoints,
} from "../metrics/data-point-reviews";

/**
 * Review decisions and what they make of each data point on a date. `cwd` was introduced on
 * 2026-10-13, so it comes up for review on 2026-12-12.
 */

const stateOf = (reviews: DataPointReview[], date: string, name = "cwd") =>
  dataPointStates(reviews, date).find((point) => point.name === name);

describe("the state of a data point on a date", () => {
  it("is due on and after its review date, not before", () => {
    expect(stateOf([], "2026-12-11")).toMatchObject({ state: "not-due", nextReview: "2026-12-12" });
    expect(stateOf([], "2026-12-12")).toMatchObject({ state: "due", nextReview: "2026-12-12" });
    expect(stateOf([], "2027-01-01")?.state).toBe("due");
  });

  it("moves its next review sixty days past a keep", () => {
    const keep: DataPointReview = { name: "cwd", decision: "keep", date: "2026-12-13" };
    expect(stateOf([keep], "2026-12-20")).toMatchObject({ state: "not-due", nextReview: "2027-02-11", decision: keep });
    expect(stateOf([keep], "2027-02-11")?.state).toBe("due");
  });

  it("lets a later drop win over an earlier keep, whatever order they were appended in", () => {
    const keep: DataPointReview = { name: "cwd", decision: "keep", date: "2026-12-13" };
    const drop: DataPointReview = { name: "cwd", decision: "drop", date: "2026-12-20", reason: "never read" };
    expect(stateOf([keep, drop], "2026-12-21")).toMatchObject({ state: "dropped", nextReview: null, decision: drop });
    expect(stateOf([drop, keep], "2026-12-21")?.state).toBe("dropped");
    // Before the drop was decided, the keep stands.
    expect(stateOf([keep, drop], "2026-12-15")?.state).toBe("not-due");
    // A keep after the drop brings it back.
    const again: DataPointReview = { name: "cwd", decision: "keep", date: "2027-01-05" };
    expect(stateOf([keep, drop, again], "2027-01-06")).toMatchObject({ state: "not-due", nextReview: "2027-03-06" });
  });

  it("ignores a hand-added drop of a field every event needs", () => {
    expect(stateOf([{ name: "ts", decision: "drop", date: "2026-12-13" }], "2026-12-14", "ts")?.state).toBe("due");
  });

  it("covers sections and the usage block like fields", () => {
    expect(stateOf([], "2026-12-14", "snapshot:usage")).toMatchObject({ state: "due", owner: "snapshot-metrics" });
    expect(stateOf([], "2026-12-12", "section:cost")).toMatchObject({ state: "not-due", nextReview: "2026-12-13" });
  });
});

describe("checking a decision", () => {
  const today = "2026-12-20";

  it("accepts a keep or a drop of a registered name, dated today by default", () => {
    expect(checkDataPointReview({ name: "cwd", decision: "drop", reason: "unused" }, today)).toEqual({
      review: { name: "cwd", decision: "drop", date: today, reason: "unused" },
    });
    expect(checkDataPointReview({ name: "section:images", decision: "keep", date: "2026-12-18" }, today)).toEqual({
      review: { name: "section:images", decision: "keep", date: "2026-12-18" },
    });
  });

  it("refuses a name the registry does not hold", () => {
    expect(checkDataPointReview({ name: "colour", decision: "keep" }, today)).toEqual({
      field: "name",
      reason: '"colour" is not a registered data point',
    });
  });

  it("refuses to drop a field every event needs, naming it, but lets it be kept", () => {
    for (const field of UNDROPPABLE_FIELDS) {
      const checked = checkDataPointReview({ name: field, decision: "drop" }, today);
      expect(checked).toMatchObject({ field: "name" });
      expect("reason" in checked && checked.reason).toContain(`"${field}"`);
    }
    expect(checkDataPointReview({ name: "ts", decision: "keep" }, today)).toHaveProperty("review");
  });

  it.each([
    ["decision", { name: "cwd", decision: "archive" }],
    ["date", { name: "cwd", decision: "keep", date: "next week" }],
    ["reason", { name: "cwd", decision: "keep", reason: 3 }],
    ["names", { names: ["cwd"], decision: "keep" }],
  ])("refuses a bad %s, naming it", (field, data) => {
    expect(checkDataPointReview(data, today)).toMatchObject({ field });
  });
});

describe("the decision store", () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "data-point-reviews-"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("round-trips decisions and skips a malformed line rather than failing", async () => {
    const path = join(home, "reviews.jsonl");
    await writeFile(
      path,
      'not json\n{"name":"cwd","decision":"maybe","date":"2026-12-13"}\n{"name":"cwd","decision":"drop"}\n',
      "utf-8",
    );
    expect(await appendDataPointReview(path, { name: "cwd", decision: "drop", date: "2026-12-13" })).toBe(true);
    expect(await appendDataPointReview(path, { name: "tool", decision: "keep", date: "2026-12-13" })).toBe(true);

    const { reviews, skipped } = await readDataPointReviews(path);
    expect(skipped).toBe(3);
    expect(reviews.map((review) => review.name)).toEqual(["cwd", "tool"]);
    expect([...(await readDroppedDataPoints(path, "2026-12-14"))]).toEqual(["cwd"]);
    expect([...(await readDroppedDataPoints(join(home, "absent.jsonl"), "2026-12-14"))]).toEqual([]);
  });
});

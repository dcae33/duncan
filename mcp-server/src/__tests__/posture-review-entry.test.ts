import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { runReadOnly } from "../commands/read-only";
import { loadRows, rowsHome } from "../evals/rows";
import { defaultSurfaces, runEvals } from "../evals/run";
import { renderPlan, type PlanData, type TaskData } from "../templates/plan";
import { reviewPlan, reviewPlanContent } from "../validation/plan-review";

/** The review's answer carries the posture, where it was declared, the reason and the signs, for the question to the operator. */

const REPO_ROOT = join(__dirname, "..", "..", "..");
const SHIPPED_REVIEW_ROWS = ["review-plan-done-when-clean", "review-plan-done-when-vague", "review-plan-ui-done-unrendered"];
const TODAYS_KEYS = ["advisories", "findings", "plan", "ready"];

const task: TaskData = {
  task: "P1.1",
  name: "Count the parcels",
  files: ["src/parcels/count.ts"],
  owner: "backend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "Count each parcel once.",
  verify: "npm test",
  done: "Each parcel is counted once.",
};
const REASON = "Standard: the Contracts section fixes the one structure, and the spec settles its test.";
const plan = (overrides: Partial<PlanData> = {}): string =>
  renderPlan({ name: "parcels", overview: "Count the parcels.", specRef: "specs/parcels.md", dependencies: [], phases: [{ name: "Build", number: 1, tasks: [task] }], ...overrides });
const REASONED = plan({ posture: "standard", postureReason: REASON, contracts: { structures: [{ name: "Parcel", description: "One parcel as it is counted." }] } });

describe("the posture entry of the review's answer", () => {
  it("gives the level, where it was declared, the reason word for word and the signs for a plan at standard with a reason and a Contracts section", () => {
    const answer = reviewPlanContent("20261219-parcels.md", REASONED, null);
    expect(answer.posture).toEqual({ level: "standard", from: "plan", reason: REASON, signs: [{ kind: "contracts" }] });
    expect(answer.advisories).toEqual([]);
    expect(answer.ready).toBe(true);
  });

  it("gives the level and an empty list of signs, and no reason, for a plan at driver with neither", () => {
    expect(reviewPlanContent("20261219-parcels.md", plan({ posture: "driver" }), null).posture).toEqual({ level: "driver", from: "plan", signs: [] });
  });

  it("is left out for a plan with no Posture line, no reason and no sign, which gives the four keys of today", () => {
    expect(Object.keys(reviewPlanContent("20261219-parcels.md", plan(), null)).sort()).toEqual(TODAYS_KEYS);
  });

  describe("from the read-only form", () => {
    beforeEach(async () => {
      TEST_ROOT = await mkdtemp(join(tmpdir(), "posture-review-entry-"));
      const projectDir = join(TEST_ROOT, "domains", "it", "projects", "parcels");
      await mkdir(join(projectDir, "plans"), { recursive: true });
      await writeFile(join(projectDir, "project.md"), "# parcels\n", "utf-8");
      await writeFile(join(projectDir, "plans", "20261219-parcels.md"), REASONED, "utf-8");
    });
    afterEach(async () => {
      await rm(TEST_ROOT, { recursive: true, force: true });
    });

    it("gives the same entry as the command for the same plan", async () => {
      const repo = { rootDir: TEST_ROOT, projectsDir: join(TEST_ROOT, "domains", "it", "projects") };
      const readOnly = (await runReadOnly("review-plan", repo, { project: "parcels", plan: "20261219-parcels.md" })) as Record<string, unknown>;
      expect(readOnly.posture).toEqual({ level: "standard", from: "plan", reason: REASON, signs: [{ kind: "contracts" }] });
      expect(readOnly).toEqual(await reviewPlan("parcels", "20261219-parcels.md"));
    });
  });

  describe("on the shipped eval corpus", () => {
    it("gives the four keys of today for each fixture a row reviews", async () => {
      for (const fixture of ["done-when-clean", "done-when-vague", "ui-done-unrendered"]) {
        const answer = (await runReadOnly("review-plan", { rootDir: REPO_ROOT }, { fixture: `fixtures/plans/${fixture}.md` })) as Record<string, unknown>;
        expect({ fixture, keys: Object.keys(answer).sort() }).toEqual({ fixture, keys: TODAYS_KEYS });
      }
    });

    it("passes each row that reviews a fixture, with its expected answer as it was", async () => {
      const { rows, errors } = await loadRows(rowsHome(REPO_ROOT));
      expect(errors).toEqual([]);
      const reviewRows = rows.filter((row) => SHIPPED_REVIEW_ROWS.includes(row.id));
      expect(reviewRows.map((row) => row.id).sort()).toEqual(SHIPPED_REVIEW_ROWS);
      const record = await runEvals(reviewRows, defaultSurfaces({ rootDir: REPO_ROOT, projectsDir: join(REPO_ROOT, "domains", "it", "projects") }), { date: "2026-12-19" });
      expect(record.rows.filter((result) => !result.passed).map((result) => result.rowId)).toEqual([]);
      expect(record.totals.errored).toBe(0);
    });
  });
});

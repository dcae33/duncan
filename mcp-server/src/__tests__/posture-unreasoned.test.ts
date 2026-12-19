jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));

import { renderPlan, type PlanData, type TaskData } from "../templates/plan";
import { reviewPlanContent } from "../validation/plan-review";

/** The remark on a plan that touches a shape, a contract or a boundary and stands at standard or autopilot with no reason. */

const task = (overrides: Partial<TaskData> = {}): TaskData => ({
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
  ...overrides,
});

const CONTRACTS = { structures: [{ name: "Parcel", description: "One parcel as it is counted." }] };
const REASON = "Standard: the Contracts section fixes the one structure, and the spec settles its test.";

const plan = (overrides: Partial<PlanData> = {}): string =>
  renderPlan({ name: "parcels", overview: "Count the parcels.", specRef: "specs/parcels.md", dependencies: [], phases: [{ name: "Build", number: 1, tasks: [task()] }], ...overrides });

const review = (content: string, projectMd: string | null = null) => reviewPlanContent("20261219-parcels.md", content, projectMd);
const remarks = (content: string, projectMd: string | null = null) => review(content, projectMd).advisories.filter(({ rule }) => rule === "posture-unreasoned");

describe("the remark posture-unreasoned", () => {
  it("is drawn once on a plan with a Contracts section at standard with no reason, naming the level, the plan and the section, with no finding and ready", () => {
    const result = review(plan({ posture: "standard", contracts: CONTRACTS }));
    const drawn = result.advisories.filter(({ rule }) => rule === "posture-unreasoned");
    expect(drawn).toHaveLength(1);
    expect(drawn[0].message).toContain("posture standard (declared by the plan)");
    expect(drawn[0].message).toContain("its Contracts section");
    expect(drawn[0].message).toContain("add the reason");
    expect(drawn[0].message).toContain("choose review or driver");
    expect(drawn[0].message).toContain("it holds nothing back");
    expect(result.findings).toEqual([]);
    expect(result.ready).toBe(true);
  });

  it("names the default for a plan with no Posture line", () => {
    expect(remarks(plan({ contracts: CONTRACTS }))[0].message).toContain("posture standard (the default, as neither the plan nor the project declares one)");
  });

  it("names the project for a plan with no Posture line under a project.md that says autopilot", () => {
    expect(remarks(plan({ contracts: CONTRACTS }), "# parcels\n\n**Posture**: autopilot\n")[0].message).toContain("posture autopilot (declared by the project in project.md)");
  });

  it("is not drawn on a plan with a Posture reason line", () => {
    expect(remarks(plan({ posture: "standard", postureReason: REASON, contracts: CONTRACTS }))).toEqual([]);
    expect(remarks(plan({ posture: "autopilot", postureReason: "Autopilot.", contracts: CONTRACTS }))).toEqual([]);
  });

  it("is not drawn on a plan at review or at driver", () => {
    expect(remarks(plan({ posture: "review", contracts: CONTRACTS }))).toEqual([]);
    expect(remarks(plan({ posture: "driver", contracts: CONTRACTS }))).toEqual([]);
  });

  it("names the task and the file of a migration", () => {
    const [drawn] = remarks(plan({ posture: "standard", phases: [{ name: "Build", number: 1, tasks: [task({ files: ["src/db/migrations/004-add-column.ts"] })] }] }));
    expect(drawn.message).toContain("P1.1 src/db/migrations/004-add-column.ts");
  });

  it("names three path signs and counts the rest", () => {
    const files = ["src/db/migrations/001.ts", "src/db/migrations/002.ts", "src/auth/session.ts", "src/validation/schemas.ts", "deploy/stage.yml"];
    const [drawn] = remarks(plan({ posture: "standard", phases: [{ name: "Build", number: 1, tasks: [task({ files })] }] }));
    for (const file of files.slice(0, 3)) expect(drawn.message).toContain(`P1.1 ${file}`);
    for (const file of files.slice(3)) expect(drawn.message).not.toContain(file);
    expect(drawn.message).toContain("and 2 more");
  });

  it("is not drawn on a plan with no sign and no reason", () => {
    expect(remarks(plan({ posture: "standard" }))).toEqual([]);
    expect(remarks(plan())).toEqual([]);
  });

  it("leaves the findings and ready of a plan that had a finding as they were", () => {
    const refused = { phases: [{ name: "Build", number: 1, tasks: [task({ verify: "check that it works" })] }], contracts: CONTRACTS, posture: "standard" };
    const withRemark = review(plan(refused));
    const withoutRemark = review(plan({ ...refused, postureReason: REASON }));
    expect(withRemark.advisories.map(({ rule }) => rule)).toContain("posture-unreasoned");
    expect(withRemark.findings).toEqual(withoutRemark.findings);
    expect(withRemark.findings.length).toBeGreaterThan(0);
    expect(withRemark.ready).toBe(false);
  });
});

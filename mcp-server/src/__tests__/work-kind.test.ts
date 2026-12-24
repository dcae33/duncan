jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: "/nonexistent-root", domain: "it", projectsDir: "/nonexistent-root/projects", codebasesDir: "/nonexistent-root/codebases" };
  },
}));

import { resolveBehaviour } from "../tasks/plan-fields";
import { renderPlan, type PlanData } from "../templates/plan";
import { BEHAVIOUR_KINDS, SECOND_READER, validatePlan } from "../validation/schemas";

/** Work that keeps behaviour says so on its task, with what it is for and how that is seen. */

type TaskData = PlanData["phases"][number]["tasks"][number];

const task = (overrides: Partial<TaskData> = {}): TaskData => ({
  task: "P1.1",
  name: "Fold the two readers of an order into one",
  files: ["src/orders/read.ts"],
  owner: "backend",
  parallel: false,
  blockedBy: [],
  implements: ["FR-001"],
  action: "One reader of an order is left.",
  verify: "npm test -- orders",
  done: "One reader.",
  ...overrides,
});
const plan = (tasks: TaskData[]): PlanData => ({ name: "orders", overview: "Orders.", specRef: "specs/orders.md", dependencies: [], phases: [{ name: "One", number: 1, tasks }] });
const errorsOf = (tasks: TaskData[]) => validatePlan({ phases: [{ name: "One", tasks }] }).errors;

const keeps: Partial<TaskData> = { behaviour: "keeps", aim: "the old reader is called nowhere", aimSeen: "! grep -rq readOrderOld src" };

describe("the kind of work a task does", () => {
  it("has four kinds, and a value that is none of them is refused", () => {
    expect(BEHAVIOUR_KINDS).toEqual(["new", "fix", "keeps", "both"]);
    expect(errorsOf([task({ behaviour: "tidy" })]).join(" ")).toMatch(/behaviour must be one of: new, fix, keeps, both/);
  });

  it("asks work that keeps behaviour for its aim and how that is seen, a command or the second reader", () => {
    expect(errorsOf([task(keeps)])).toEqual([]);
    expect(errorsOf([task({ ...keeps, aimSeen: SECOND_READER })])).toEqual([]);
    expect(errorsOf([task({ behaviour: "keeps" })])).toEqual([expect.stringContaining('Task "P1.1" keeps behaviour: name its aim and how it is seen')]);
    expect(errorsOf([task({ behaviour: "both", aim: "one reader" })])).toHaveLength(1);
  });

  it("judges the command that tells old from new as a proof", () => {
    expect(errorsOf([task({ ...keeps, aimSeen: "grep -rc readOrderOld src | head -1" })])).toEqual([expect.stringContaining("aimSeen is refused: the failure of grep is swallowed")]);
  });

  it("is written on the task and read back by one function, for each kind", () => {
    const content = renderPlan(plan([task(keeps), task({ task: "P1.2", behaviour: "both", aim: "the reader is faster", aimSeen: SECOND_READER }), task({ task: "P1.3" })]));
    expect(content).toContain("  behaviour: keeps\n  aim: the old reader is called nowhere\n  aimSeen: ! grep -rq readOrderOld src\n");
    expect(resolveBehaviour(content, "P1.1")).toEqual({ kind: "keeps", declared: true, aim: "the old reader is called nowhere", aimSeen: "! grep -rq readOrderOld src" });
    expect(resolveBehaviour(content, "P1.2")).toEqual({ kind: "both", declared: true, aim: "the reader is faster", aimSeen: SECOND_READER });
    expect(resolveBehaviour(content, "P1.3")).toEqual({ kind: "new", declared: false });
  });

  it("reads a plan made before as new behaviour, and renders it as before", () => {
    const content = renderPlan(plan([task()]));
    expect(content).not.toMatch(/behaviour|aim/);
    expect(resolveBehaviour(content, "P1.1")).toEqual({ kind: "new", declared: false });
    expect(resolveBehaviour(content.replace("  parallel:", "  behaviour: tidy\n  parallel:"), "P1.1")).toEqual({ kind: "new", declared: false });
  });
});

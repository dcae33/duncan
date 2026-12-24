import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/**
 * Two plans as create-plan wrote them before a plan could carry the reason for its posture: one at
 * standard, one with no Posture line at all. Each is read, claimed, closed, checked and reviewed, and
 * every answer keeps the keys it had then, beside what a close now says the knowledge base lacks, while
 * the plan's file keeps its bytes.
 */

const SPEC = "# orders\n\n### FR-001: Taken in\nEach order is counted.\n";

const planFrom = (name: string, postureLine: string): string =>
  [
    `# ${name}`,
    "",
    "**Status**: planned",
    ...(postureLine === "" ? [] : [postureLine]),
    "",
    "## Overview",
    "Count each order as it is taken in.",
    "",
    "## Done When",
    "- An order taken in is counted once",
    "  - command: node --version",
    "",
    "## Spec",
    "specs/orders.md",
    "Spec snapshot: hash=dbfd908d2b1d FRs=[FR-001]",
    "",
    "## Dependencies",
    "- (none)",
    "",
    "---",
    "",
    "## Phase 1: Count",
    "",
    "- task: P1.1",
    "  name: Count an order",
    "  files: [src/orders/count.ts]",
    "  owner: backend",
    "  parallel: false",
    "  blockedBy: []",
    "  implements: [FR-001]",
    "  action: Count each order once as it is taken in.",
    "  verify: node --version",
    "  done: An order is counted once.",
    "",
    "---",
    "",
    "## Summary",
    "",
    "| Phase | Tasks | Outcome |",
    "|-------|-------|---------|",
    "| 1 | 1 | Count |",
    "",
    "**Total Tasks**: 1",
    "",
  ].join("\n");

const PLANS = [
  { milestone: "counted", file: "20261218-counted.md", text: planFrom("counted", "**Posture**: standard") },
  { milestone: "tallied", file: "20261218-tallied.md", text: planFrom("tallied", "") },
];

const keysOf = (answer: Record<string, unknown>): string[] => Object.keys(answer).sort();

describe("a plan written before the reason for its posture", () => {
  let install: InstallFixture;
  const project = (): string => join(install.root, "workspaces", "main", "projects", "orders");

  beforeAll(async () => {
    install = await makeInstallFixture("old-plans-unchanged-");
    for (const folder of ["specs", "plans", "state/milestones"]) mkdirSync(join(project(), folder), { recursive: true });
    writeFileSync(join(project(), "project.md"), "# orders\n");
    writeFileSync(join(project(), "state", "meta.yaml"), "version: 1\n");
    writeFileSync(join(project(), "specs", "orders.md"), SPEC);
    for (const plan of PLANS) writeFileSync(join(project(), "plans", plan.file), plan.text);
  });
  afterAll(async () => {
    await install.cleanup();
  });

  it.each(PLANS)("$file is read, claimed, closed, checked and reviewed as before, and keeps its bytes", ({ milestone, file, text }) => {
    const nextTasks = install.run("next-tasks", { project: "orders", milestone });
    expect(keysOf(nextTasks)).toEqual(["allComplete", "availableTasks", "doneTasks", "hints", "milestone", "project", "success", "totalTasks"]);

    const claimed = install.run("claim-task", { project: "orders", milestone, taskId: "P1.1", plan: file });
    expect(keysOf(claimed)).toEqual(["doneWhen", "milestone", "project", "status", "taskId"]);

    const closedTask = install.runRaw("update-status", { project: "orders", milestone, taskId: "P1.1", status: "done" });
    expect(closedTask.status).toBe(0);
    expect(keysOf(JSON.parse(closedTask.stdout))).toEqual(["checks", "detect", "milestone", "project", "status", "taskId"]);

    const completed = install.runRaw("complete", { project: "orders", milestone });
    expect(completed.status).toBe(0);
    expect(keysOf(JSON.parse(completed.stdout))).toEqual(["checks", "detect", "doneWhen", "knowledge", "ledger", "milestone", "outcome", "project", "proofs", "reader", "summaryDecay", "tasksCompleted"]);

    const validated = install.run("validate", { project: "orders" });
    expect(keysOf(validated)).toEqual(["exempted", "project", "summary", "violations", "workspace"]);

    expect(install.run("review-plan", { project: "orders", plan: file })).toEqual({ plan: file, findings: [], advisories: [], ready: true });

    expect(readFileSync(join(project(), "plans", file), "utf-8")).toBe(text);
  }, 180_000);
});

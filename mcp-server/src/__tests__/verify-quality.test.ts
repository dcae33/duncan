// invariants.ts transitively imports config.ts (which uses import.meta, rejected
// by jest's CommonJS transform), so mock it. checkVerifyQuality takes a model and
// never touches the filesystem, so static dummy paths suffice.
jest.mock("../config.js", () => ({
  config: { rootDir: "/tmp", domain: "it", projectsDir: "/tmp/projects", codebasesDir: "/tmp/codebases" },
}));

import { assessVerify } from "../validation/verify-quality";
import { checkVerifyQuality, type ProjectModel } from "../validation/invariants";
import type { PlanTask } from "../tools/get-next-tasks";

function task(taskId: string, verify: string): PlanTask {
  return {
    task: taskId,
    name: `Task ${taskId}`,
    files: [],
    owner: "backend",
    parallel: false,
    blockedBy: [],
    implements: ["FR-001"],
    action: "Do the thing.",
    verify,
    done: "Done.",
  };
}

function modelWithVerifies(verifies: Array<{ id: string; verify: string }>): ProjectModel {
  return {
    project: "fixture",
    specs: [],
    plans: [{ file: "20260101-plan.md", specRef: "spec.md", tasks: verifies.map((entry) => task(entry.id, entry.verify)), specSnapshot: null }],
    activeMilestones: [],
    milestones: [],
    ledgeredMilestones: new Set(),
    ledgerEntries: [],
    loadErrors: [],
  };
}

describe("verify-quality predicate", () => {
  test("judges prose verifies as not runnable", () => {
    expect(assessVerify("make sure it works").runnable).toBe(false);
    expect(assessVerify("Ensure the endpoint returns 200.").runnable).toBe(false);
    expect(assessVerify("Verify that the report lists every milestone.").runnable).toBe(false);
    expect(assessVerify("").runnable).toBe(false);
  });

  test("judges real commands as runnable", () => {
    expect(assessVerify("npm test -- foo").runnable).toBe(true);
    expect(assessVerify("node mcp-server/dist/cli.js validate '{\"project\":\"x\"}'").runnable).toBe(true);
    expect(assessVerify("cd mcp-server && npm test -- invariants").runnable).toBe(true);
    expect(assessVerify("grep -n 'detect' file.md").runnable).toBe(true);
    expect(assessVerify("! grep -niE 'sqlite' skill.md").runnable).toBe(true);
    expect(assessVerify("test -f path && grep -q x path").runnable).toBe(true);
    expect(assessVerify("./scripts/check.sh").runnable).toBe(true);
  });
});

describe("invariants-verify-quality", () => {
  test("flags a plan task with a prose verify", () => {
    const model = modelWithVerifies([
      { id: "P1.1", verify: "npm test -- ok" },
      { id: "P1.2", verify: "make sure the thing works" },
    ]);
    const violations = checkVerifyQuality(model);
    expect(violations).toHaveLength(1);
    expect(violations[0].rule).toBe("verify-runnable");
    expect(violations[0].identifier).toBe("P1.2");
  });

  test("passes when all verifies are runnable", () => {
    const model = modelWithVerifies([
      { id: "P1.1", verify: "npm test -- a" },
      { id: "P1.2", verify: "node dist/cli.js validate '{}'" },
    ]);
    expect(checkVerifyQuality(model)).toEqual([]);
  });
});

describe("create-plan-verify-gate", () => {
  // The create-plan gate loops assessVerify over every task verify and rejects
  // the plan if any is prose. These assertions exercise that exact predicate.
  test("a prose verify would be rejected by the gate", () => {
    expect(assessVerify("confirm that it is correct").runnable).toBe(false);
  });

  test("the runnable verifies used in real plans pass the gate", () => {
    const realVerifies = [
      "cd mcp-server && npm test -- decomposition-signal",
      "test -f .claude/skills/validate/SKILL.md && grep -q 'argument-hint' .claude/skills/validate/SKILL.md",
      "node mcp-server/dist/cli.js validate '{\"project\":\"ai-integrations\"}'",
    ];
    for (const verify of realVerifies) {
      expect(assessVerify(verify).runnable).toBe(true);
    }
  });
});

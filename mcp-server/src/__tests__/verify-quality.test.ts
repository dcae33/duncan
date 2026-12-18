// invariants.ts transitively imports config.ts (which uses import.meta, rejected
// by jest's CommonJS transform), so mock it. checkVerifyQuality takes a model and
// never touches the filesystem, so static dummy paths suffice.
jest.mock("../config.js", () => ({
  config: { rootDir: "/tmp", domain: "it", projectsDir: "/tmp/projects", codebasesDir: "/tmp/codebases" },
}));

import { assessVerify, assessProof, assessInvariants } from "../validation/verify-quality";
import { reviewPlanContent } from "../validation/plan-review";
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

describe("a proof that cannot fail", () => {
  test.each([
    ["", "it is no command"],
    ["make sure it works", "it is no command"],
    ["check that the page loads && npm test", "it is no command"],
    ["echo all tests pass", "it only prints"],
    ["npm test 2>&1 | tail -5", "swallowed by the pipe into tail"],
    ["curl -i localhost:3000/sign-in | head -1", "swallowed by the pipe into head"],
    ["grep -n needle src/a.ts | wc -l", "swallowed by the pipe into wc"],
    ["npm test || true", "swallowed by the alternative || true"],
    ["npm test || echo failed", "swallowed by the alternative || echo"],
    ["npm test; echo done", "swallowed by what follows it"],
    ["npm test || exit 0", "swallowed by the alternative || exit 0"],
    ["npm test || return 0", "swallowed by the alternative || return 0"],
    ["npm test || { echo failed; }", "swallowed by the alternative || echo"],
    ["npm test; exit 0", "since exit 0 always ends well"],
    ["(npm test || true)", "swallowed by the alternative || true"],
    ["(echo checked) && echo ok", "it only prints"],
    ["echo $(npm test)", "it only prints"],
  ])("%j is refused: %s", (verify, reason) => {
    const proof = assessProof(verify);
    expect(proof.runnable).toBe(false);
    expect(proof.reason).toContain(reason);
  });

  test.each([
    "npm test",
    "npm test -- --silent",
    "set -o pipefail; npm test | tail -5",
    "npm test || (echo failed; exit 1)",
    "npm test && echo done",
    "cat out.log | grep -q PASS",
    "grep -c needle src/a.ts",
    "cd mcp-server && npm test -- invariants",
    "./duncan heavy-run '{\"command\":[\"npx\",\"jest\",\"src/a.test.ts\"],\"cwd\":\"app\"}'",
    "npm test || { echo failed; exit 1; }",
    "grep -q needle src/a.ts || echo missing && exit 1",
    "(cd web && npm test) && echo ok",
    "npm test || exit 1",
    "npm test || exit",
    "npm test || exit 1; echo done",
    "npm test && { echo passed; echo done; }",
  ])("the same written so that it can fail is let through: %j", (verify) => {
    expect(assessProof(verify)).toMatchObject({ runnable: true, reason: "a command that can fail" });
  });

  test("what the reader cannot read is let through and said so", () => {
    const proof = assessProof("$(npm bin)/jest --ci");
    expect(proof.runnable).toBe(true);
    expect(proof.unread).toContain("only known when the line runs");
  });

  test("a proof that only looks for a word or a file is told apart", () => {
    expect(assessProof("grep -q needle src/a.ts").looksOnly).toBe(true);
    expect(assessProof("test -f src/a.ts && grep -q needle src/a.ts").looksOnly).toBe(true);
    expect(assessProof("./duncan heavy-run '{\"command\":[\"grep\",\"-c\",\"x\",\"a.md\"],\"cwd\":\".\"}'").looksOnly).toBe(true);
    expect(assessProof("npm test && grep -q needle src/a.ts").looksOnly).toBe(false);
  });

  test("invariants are held to the same predicate", () => {
    expect(assessInvariants(["npm run build", "npm test | tail -3"])).toEqual([expect.stringContaining("invariants[1]")]);
  });

  test("the check of an existing plan in validate stays as mild as before", () => {
    expect(checkVerifyQuality(modelWithVerifies([{ id: "P1.1", verify: "npm test | tail -5" }, { id: "P1.2", verify: "npm test || true" }]))).toEqual([]);
  });
});

describe("the review of a plan's proofs", () => {
  const plan = (tasks: string) => `# p\n\n**Status**: planned\n\n## Phase 1: One\n\n${tasks}`;
  const block = (id: string, files: string, verify: string) =>
    `- task: ${id}\n  name: T\n  files: [${files}]\n  owner: backend\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Prose.\n  verify: ${verify}\n  done: D.\n\n`;

  test("refuses a swallowed proof, and remarks a proof that only looks on a task that changes code, not on one that writes a document", () => {
    const result = reviewPlanContent(
      "p.md",
      plan(block("P1.1", "src/a.ts", "npm test | tail -5") + block("P1.2", "src/b.ts", "grep -q b src/b.ts") + block("P1.3", "docs/b.md", "grep -q b docs/b.md")),
      null,
    );
    expect(result.ready).toBe(false);
    expect(result.findings.map(({ rule, taskId }) => [rule, taskId])).toEqual([["verify-runnable", "P1.1"]]);
    expect(result.findings[0].message).toContain("drop the pipe");
    expect(result.advisories.filter(({ rule }) => rule.startsWith("verify-")).map(({ rule, taskId }) => [rule, taskId])).toEqual([["verify-looks-only", "P1.2"]]);
  });

  test("refuses an invariant that cannot fail", () => {
    const result = reviewPlanContent("p.md", `# p\n\n## Invariants\n\n- npm test; true\n\n## Phase 1: One\n\n${block("P1.1", "src/a.ts", "npm test")}`, null);
    expect(result.findings.map(({ rule, message }) => [rule, message.includes("invariants[0]")])).toEqual([["verify-runnable", true]]);
  });
});

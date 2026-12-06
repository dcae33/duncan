import { assessTaskSize, suggestSubtasks } from "../validation/decomposition";
import type { PlanTask } from "../tools/get-next-tasks";

function task(overrides: Partial<PlanTask>): PlanTask {
  return {
    task: "P1.1",
    name: "Task",
    files: [],
    owner: "backend",
    parallel: false,
    blockedBy: [],
    implements: ["FR-001"],
    action: "Do the thing in prose.",
    verify: "npm test",
    done: "Done.",
    ...overrides,
  };
}

describe("decomposition-signal", () => {
  test("a tight single-focus task is not oversized", () => {
    const assessment = assessTaskSize(task({ files: ["src/validation/a.ts"], verify: "npm test -- a" }));
    expect(assessment.oversized).toBe(false);
    expect(assessment.signals).toEqual([]);
  });

  test("too many files is a signal", () => {
    const assessment = assessTaskSize(
      task({ files: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"] }),
    );
    expect(assessment.oversized).toBe(true);
    expect(assessment.signals.some((signal) => signal.includes("files"))).toBe(true);
  });

  test("spanning multiple implementation concerns is a signal", () => {
    const assessment = assessTaskSize(
      task({ files: ["src/cli.ts", "src/validation/x.ts", "docs/y.md"] }),
    );
    expect(assessment.oversized).toBe(true);
    expect(assessment.signals.some((signal) => signal.includes("concerns"))).toBe(true);
  });

  test("the impl-file + cli.ts wiring + test spread is NOT oversized (the test doesn't count as a concern)", () => {
    const assessment = assessTaskSize(
      task({ files: ["src/activity/timeline.ts", "src/cli.ts", "src/__tests__/timeline.test.ts"] }),
    );
    expect(assessment.oversized).toBe(false);
    expect(assessment.signals).toEqual([]);
  });

  test("a `.test.ts` sibling doesn't inflate the file count", () => {
    const assessment = assessTaskSize(
      task({ files: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/d.test.ts"] }),
    );
    // 4 implementation files (d.test.ts excluded) is at the limit, not over it.
    expect(assessment.oversized).toBe(false);
  });

  test("genuine multi-module breadth still flags with the test excluded", () => {
    const assessment = assessTaskSize(
      task({ files: ["src/commands/core.ts", "src/cli.ts", "src/dashboard/server.ts", "src/__tests__/x.test.ts"] }),
    );
    expect(assessment.oversized).toBe(true);
    expect(assessment.signals.some((signal) => signal.includes("concerns"))).toBe(true);
  });

  test("a verify with 3+ distinct commands is a signal", () => {
    const assessment = assessTaskSize(task({ files: ["src/a.ts"], verify: "npm run build && npm test && npm run lint" }));
    expect(assessment.oversized).toBe(true);
    expect(assessment.signals.some((signal) => signal.includes("verify"))).toBe(true);
  });

  test("the `cd dir && cmd` idiom is not a multi-command signal", () => {
    const assessment = assessTaskSize(task({ files: ["src/a.ts"], verify: "cd mcp-server && npm test -- a" }));
    expect(assessment.oversized).toBe(false);
  });

  test("a single compound assertion (test && grep) is not oversized", () => {
    const assessment = assessTaskSize(task({ files: ["a.md"], verify: "test -f a.md && grep -q x a.md" }));
    expect(assessment.oversized).toBe(false);
  });
});

describe("decomposition-suggest", () => {
  test("splits an oversized multi-concern task into one subtask per concern", () => {
    const suggestions = suggestSubtasks(
      task({ files: ["src/cli.ts", "src/validation/x.ts", "docs/y.md", "scripts/z.sh"] }),
    );
    expect(suggestions.length).toBeGreaterThanOrEqual(3);
    // each subtask has exactly one verify and no code (action) field
    for (const suggestion of suggestions) {
      expect(typeof suggestion.verify).toBe("string");
      expect(suggestion).not.toHaveProperty("action");
    }
  });

  test("returns nothing for a task that isn't oversized", () => {
    expect(suggestSubtasks(task({ files: ["src/a.ts"], verify: "npm test" }))).toEqual([]);
  });

  test("replaces a multi-command verify with a single-verify placeholder in suggestions", () => {
    const suggestions = suggestSubtasks(
      task({ files: ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"], verify: "build && test && lint" }),
    );
    expect(suggestions.every((suggestion) => !/\s&&\s/.test(suggestion.verify))).toBe(true);
  });
});

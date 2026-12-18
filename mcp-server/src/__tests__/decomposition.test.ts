import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: "/nonexistent-root", domain: "it", projectsDir: "/nonexistent-root/projects", codebasesDir: "/nonexistent-root/codebases" };
  },
}));

import { tasksSharingOneProof } from "../validation/decomposition";
import { reviewPlanContent } from "../validation/plan-review";
import { renderPlan, type PlanData } from "../templates/plan";
import type { PlanTask } from "../tools/get-next-tasks";
import { treeRoot } from "./helpers/install-fixture";

type TaskData = PlanData["phases"][number]["tasks"][number];

function task(overrides: Partial<TaskData>): TaskData {
  return {
    task: "P1.1",
    name: "Task",
    files: ["src/a.ts"],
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

function review(tasks: TaskData[]) {
  const content = renderPlan({ name: "p", overview: "ov", specRef: "specs/s.md", dependencies: [], phases: [{ name: "One", number: 1, tasks }] });
  return reviewPlanContent("20260101-p.md", content, null);
}

describe("the size of a task", () => {
  test("a task over a hundred files in forty folders gives a ready plan with no remark on its size", () => {
    const files = Array.from({ length: 120 }, (_, index) => `src/area-${index % 40}/file-${index}.ts`);
    const result = review([task({ files, verify: "npm test -- area" })]);
    expect(new Set(files.map((file) => file.split("/")[1])).size).toBe(40);
    expect(result.ready).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.advisories).toEqual([]);
  });

  test("a verify of several commands holds nothing back either", () => {
    expect(review([task({ verify: "npm run build && npm test && npm run lint" })]).ready).toBe(true);
  });
});

describe("two tasks with one proof", () => {
  const plain = (overrides: Partial<PlanTask>): PlanTask => task(overrides) as PlanTask;

  test("two tasks in a row with the same verify draw the remark, and the plan stays ready", () => {
    const result = review([task({ task: "P1.1" }), task({ task: "P1.2", blockedBy: ["P1.1"] })]);
    expect(result.ready).toBe(true);
    expect(result.advisories.map(({ rule, taskId }) => [rule, taskId])).toEqual([["one-proof-two-tasks", "P1.2"]]);
    expect(result.advisories[0].message).toContain("P1.1 and P1.2");
  });

  test("no remark when a third task waits for the first", () => {
    const tasks = [plain({ task: "P1.1" }), plain({ task: "P1.2", blockedBy: ["P1.1"] }), plain({ task: "P1.3", blockedBy: ["P1.1"], verify: "npm run lint" })];
    expect(tasksSharingOneProof(tasks)).toEqual([]);
  });

  test("no remark for different proofs, for tasks that do not follow each other, or for an empty verify", () => {
    expect(tasksSharingOneProof([plain({ task: "P1.1" }), plain({ task: "P1.2", verify: "npm test -- b" })])).toEqual([]);
    expect(tasksSharingOneProof([plain({ task: "P1.1" }), plain({ task: "P1.2", verify: "npm run lint" }), plain({ task: "P1.3" })])).toEqual([]);
    expect(tasksSharingOneProof([plain({ task: "P1.1", verify: "" }), plain({ task: "P1.2", verify: "" })])).toEqual([]);
  });
});

/** The texts and the code the product ships, from the checkout's root. */
function shippedAt(path: string): string[] {
  if (!statSync(join(treeRoot, path)).isDirectory()) return [path];
  return readdirSync(join(treeRoot, path))
    .filter((name) => name !== "__tests__" && name !== "node_modules")
    .flatMap((name) => shippedAt(`${path}/${name}`))
    .filter((file) => /\.(md|html|ts|sh)$/.test(file));
}

const FILE_COUNT = /\b(\d+|two|three|four|five|six|seven|eight|nine|ten)\+?\s+(or more\s+)?(implementation\s+)?(files|folders|directories|concerns)\b/i;
const LIMIT_IN_CODE = /\bMAX_(FILES|CONCERNS)\b|(>|more than|over|at most|up to)\s*\d+\s+(implementation\s+)?files/i;

describe("the product's texts", () => {
  test("name no number of files or folders for a task", () => {
    const places = ["README.md", "docs", "mcp-server/TOOLS.md", "domains/it", "mcp-server/src"].flatMap(shippedAt).flatMap((file) =>
      readFileSync(join(treeRoot, file), "utf-8")
        .split(/(?<=[.!?])\s+|\n/)
        .filter((sentence) => LIMIT_IN_CODE.test(sentence) || (FILE_COUNT.test(sentence) && /\b(sub)?tasks?\b/i.test(sentence)))
        .map((sentence) => `${file}: ${sentence.slice(0, 120)}`),
    );
    expect(places).toEqual([]);
  });

  test("the reading above sees a limit where one is written", () => {
    expect(FILE_COUNT.test("A task that touches five files is split.")).toBe(true);
    expect(LIMIT_IN_CODE.test("const MAX_FILES = 4;")).toBe(true);
  });
});

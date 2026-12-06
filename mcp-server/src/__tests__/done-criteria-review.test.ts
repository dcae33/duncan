import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { renderPlan, type DoneWhenEntry } from "../templates/plan";
import { reviewPlan, isVagueDoneWhen, namesRenderedObservation } from "../validation/plan-review";

const PROJECT = "fixture-proj";
const PLAN = "20260101-p.md";

function plansDir(): string {
  return join(TEST_ROOT, "domains", "it", "projects", PROJECT, "plans");
}

async function review(doneWhen: DoneWhenEntry[] | undefined, uiWork?: string) {
  const content = renderPlan({
    name: "p",
    overview: "ov",
    uiWork,
    doneWhen,
    specRef: "specs/s.md",
    dependencies: [],
    phases: [
      {
        name: "Phase One",
        number: 1,
        tasks: [
          {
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
          },
        ],
      },
    ],
  });
  await writeFile(join(plansDir(), PLAN), content, "utf-8");
  return reviewPlan(PROJECT, PLAN);
}

const rules = (result: { advisories: { rule: string }[] }) => result.advisories.map((advisory) => advisory.rule);

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "done-criteria-review-"));
  await mkdir(plansDir(), { recursive: true });
  await writeFile(join(TEST_ROOT, "domains", "it", "projects", PROJECT, "project.md"), "# Fixture\n", "utf-8");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("isVagueDoneWhen", () => {
  test.each([
    "Everything works",
    "The feature is complete and polished",
    "Search is improved",
    "Errors are handled properly",
  ])("flags %p", (outcome) => {
    expect(isVagueDoneWhen(outcome)).toBe(true);
  });

  test.each([
    "`npm test` passes",
    "/reports shows the weekly table",
    "Median claim latency is under 200 ms",
    "summary.md lists the milestone",
    "The dashboard works for the operator",
    "The operator sees each criterion at claim time",
  ])("leaves %p alone", (outcome) => {
    expect(isVagueDoneWhen(outcome)).toBe(false);
  });
});

describe("namesRenderedObservation", () => {
  test.each(["/settings at 390px shows the form", "A screenshot of the card in dark mode", "The page renders the empty state"])(
    "accepts %p",
    (outcome) => expect(namesRenderedObservation(outcome)).toBe(true),
  );
  test.each(["`npm test` passes", "summary.md lists the milestone"])("rejects %p", (outcome) =>
    expect(namesRenderedObservation(outcome)).toBe(false),
  );
});

describe("review-plan Done When advisories", () => {
  test("a vague entry draws done-when-vague, as an advisory that leaves the plan ready", async () => {
    const result = await review([{ outcome: "Everything works", meets: ["SC-001"] }, { outcome: "`npm test` passes" }]);
    expect(rules(result)).toEqual(["done-when-vague"]);
    expect(result.advisories[0].message).toContain('"Everything works"');
    expect(result.findings).toEqual([]);
    expect(result.ready).toBe(true);
  });

  test.each(["ui", "explore"])("a uiWork %p plan with no rendered observation draws ui-done-unrendered", async (uiWork) => {
    const result = await review([{ outcome: "`npm test` passes" }], uiWork);
    expect(rules(result)).toEqual(["ui-done-unrendered"]);
    expect(result.advisories[0].message).toContain("render loop");
    expect(result.ready).toBe(true);
  });

  test("a UI plan naming a rendered observation draws nothing", async () => {
    const result = await review([{ outcome: "/settings at 390px and 1280px shows the new form" }], "ui");
    expect(result.advisories).toEqual([]);
  });

  test.each(["mixed", "none", undefined])("uiWork %p does not ask for a rendered observation", async (uiWork) => {
    const result = await review([{ outcome: "`npm test` passes" }], uiWork);
    expect(result.advisories).toEqual([]);
  });

  test("a clean plan draws nothing", async () => {
    const result = await review([{ outcome: "`npm run report` prints this week's figure", meets: ["SC-001"] }]);
    expect(result.advisories).toEqual([]);
    expect(result.ready).toBe(true);
  });

  test("a legacy UI plan without the section draws neither advisory", async () => {
    const result = await review(undefined, "ui");
    expect(result.advisories).toEqual([]);
  });
});

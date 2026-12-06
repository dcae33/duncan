import { join } from "node:path";

// plan-review reaches config.ts through utils/files. Mock it before importing, as the other suites do.
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: "/nonexistent",
      domain: "it",
      projectsDir: join("/nonexistent", "domains", "it", "projects"),
      codebasesDir: join("/nonexistent", "codebases"),
    };
  },
}));

import { looksLikeUiWork, parsePlanUiWork } from "../validation/plan-review";
import type { PlanTask } from "../tools/get-next-tasks";

const task = (files: string[]): PlanTask =>
  ({
    task: "P1.1",
    name: "n",
    files,
    owner: "frontend",
    parallel: false,
    blockedBy: [],
    implements: [],
    action: "a",
    verify: "v",
    done: "d",
  }) as PlanTask;

describe("detecting UI work from a plan's files", () => {
  it("flags a plan whose files are predominantly stylesheets", () => {
    const result = looksLikeUiWork([task(["card.css", "list.css", "helpers.ts"])]);
    expect(result.looksUi).toBe(true);
    expect(result.uiFiles).toEqual(["card.css", "list.css"]);
  });

  it("flags component templates too, not only stylesheets", () => {
    expect(looksLikeUiWork([task(["card.html", "list.html"])]).looksUi).toBe(true);
  });

  it("does not flag a plan that incidentally touches one stylesheet", () => {
    expect(
      looksLikeUiWork([task(["service.ts", "repo.ts", "model.ts", "theme.css"])]).looksUi,
    ).toBe(false);
  });

  it("does not flag a single UI file even when it is the only file", () => {
    // One file is too thin a basis: a plan fixing one stylesheet bug is not a UI-mode plan.
    expect(looksLikeUiWork([task(["card.css"])]).looksUi).toBe(false);
  });

  it("does not flag a plan with no files at all", () => {
    expect(looksLikeUiWork([task([])]).looksUi).toBe(false);
  });

  it("counts files across every task, not per task", () => {
    const result = looksLikeUiWork([task(["a.css"]), task(["b.css"]), task(["c.ts"])]);
    expect(result.looksUi).toBe(true);
  });

  it("requires a majority, not merely a plurality", () => {
    // Two UI files out of five is not predominantly UI.
    expect(
      looksLikeUiWork([task(["a.css", "b.css", "c.ts", "d.ts", "e.ts"])]).looksUi,
    ).toBe(false);
  });

  it("is case-insensitive about extensions", () => {
    expect(looksLikeUiWork([task(["Card.CSS", "List.Html"])]).looksUi).toBe(true);
  });
});

describe("reading a plan's declaration", () => {
  it("reads the rendered plan-level line", () => {
    expect(parsePlanUiWork("# p\n\n**Status**: planned\n**UI work**: ui\n")).toBe("ui");
  });

  it("returns null when the plan declares nothing", () => {
    expect(parsePlanUiWork("# p\n\n**Status**: planned\n**Posture**: standard\n")).toBeNull();
  });

  it("reads a mixed declaration", () => {
    expect(parsePlanUiWork("**UI work**: mixed\n")).toBe("mixed");
  });
});

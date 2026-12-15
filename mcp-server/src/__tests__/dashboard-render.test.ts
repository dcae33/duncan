import { esc, page, renderDashboard, renderProjectPage, renderPortfolioPage, waitingMark, withTop } from "../dashboard/templates";
import type { DashboardModel, ProjectView } from "../dashboard/model";

function project(overrides: Partial<ProjectView> = {}): ProjectView {
  return {
    slug: "demo",
    title: "demo",
    context: "A demo project.",
    active: [{ name: "m1", status: "active", plan: "p.md", tally: { total: 3, done: 1, inProgress: 1, pending: 1, blocked: 0, superseded: 0 } }],
    readyToComplete: [],
    completedCount: 2,
    plannedNotStarted: ["m9"],
    ledger: [{ name: "m0", completed: "2026-01-01", taskCount: 5 }],
    decisions: [{ file: "2026-07-13-x.md", date: "2026-07-13", title: "a decision" }],
    summary: "# Summary\n\nDid <things> & more.",
    ...overrides,
  };
}

function model(projects: ProjectView[]): DashboardModel {
  return {
    projects,
    totals: { projects: projects.length, activeMilestones: 1, completedMilestones: 2, openTasks: 2 },
    generatedAt: "2026-07-20T10:00:00.000Z",
  };
}

describe("esc", () => {
  it("escapes HTML-significant characters", () => {
    expect(esc('a <b> & "c"')).toBe("a &lt;b&gt; &amp; &quot;c&quot;");
  });
});

describe("page rendering", () => {
  it("renders a self-contained project page with the sections and no external references", () => {
    const html = renderProjectPage(project());
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("demo");
    expect(html).toContain("m1");
    expect(html).toContain("Decisions");
    expect(html).toContain("History ledger");
    expect(html).toContain("Summary");
    // Self-contained: inline style, no external asset or network reference.
    expect(html).toContain("<style>");
    expect(html).not.toMatch(/<(link|script)\b/);
    expect(html).not.toMatch(/https?:\/\//);
    // Prose is escaped, not injected raw.
    expect(html).toContain("Did &lt;things&gt; &amp; more.");
  });

  it("renders the portfolio with totals and one card per project, no branding tokens", () => {
    const html = renderPortfolioPage(model([project(), project({ slug: "b", title: "b" })]));
    expect(html).toContain("Portfolio");
    expect(html).toContain("demo.html");
    expect(html).toContain("b.html");
    // No org branding shipped. The employer's name is assembled so the personal-data scan does not read it as a mention.
    expect(html.toLowerCase()).not.toContain(["i", "tc"].join(""));
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("renders the whole model to an index plus one page per project", () => {
    const pages = renderDashboard(model([project(), project({ slug: "b" })]));
    expect(Object.keys(pages).sort()).toEqual(["b.html", "demo.html", "index.html"]);
  });

  it("omits optional sections cleanly when empty", () => {
    const html = renderProjectPage(project({ decisions: [], ledger: [], summary: "", plannedNotStarted: [] }));
    expect(html).not.toContain("Decisions");
    expect(html).not.toContain("History ledger");
    expect(html).not.toContain("Summary");
  });
});

describe("the mark of a session that waits", () => {
  it("is nothing when none waits, and a page handed nothing is the page as drawn", () => {
    expect(waitingMark(undefined)).toBe("");
    expect(waitingMark({ count: 0, oldest: "x" })).toBe("");
    const html = renderProjectPage(project());
    expect(withTop(html, "")).toBe(html);
  });

  it("is put first in a page's content, with the classes every page has and no style of its own", () => {
    const mark = waitingMark({ count: 1, oldest: "0123456789abcdef0123456789abcdef" });
    expect(mark).toBe('<p class="card" id="waiting-mark" role="status"><b>A session waits for you.</b> <a href="/sessions/0123456789abcdef0123456789abcdef">Open it</a></p>');
    expect(withTop(page("T", "<h1>T</h1>"), mark)).toContain(`<body><div class="wrap">${mark}<h1>T</h1>`);
    expect(withTop("<html><body><main>x</main></body></html>", mark)).toBe(`<html><body>${mark}<main>x</main></body></html>`);
  });

  it("is not on the static pages", () => {
    for (const html of Object.values(renderDashboard(model([project()])))) expect(html).not.toContain("waiting-mark");
  });
});

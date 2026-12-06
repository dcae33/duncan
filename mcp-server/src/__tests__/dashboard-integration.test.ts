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

import { buildDashboardModel } from "../dashboard/model";
import { renderDashboard } from "../dashboard/templates";

function projDir(slug: string): string {
  return join(TEST_ROOT, "domains", "it", "projects", slug);
}

async function writeFixtureProject(slug: string): Promise<void> {
  const dir = projDir(slug);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await mkdir(join(dir, "decisions"), { recursive: true });
  await writeFile(join(dir, "project.md"), `# ${slug}\n\nThe ${slug} project does real work.\n`, "utf-8");
  await writeFile(join(dir, "summary.md"), "# Summary\n\nShipped a milestone.\n", "utf-8");
  await writeFile(join(dir, "decisions", "2026-07-13-a-real-decision.md"), "# decision\n", "utf-8");
  await writeFile(
    join(dir, "plans", "20260101-m1.md"),
    "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n",
    "utf-8",
  );
  await writeFile(
    join(dir, "state", "milestones", "m1.yaml"),
    "milestone: m1\nplan: 20260101-m1.md\ntasks:\n  P1.1:\n    status: in_progress\n",
    "utf-8",
  );
  await writeFile(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones:\n  - m1\n", "utf-8");
  await writeFile(join(dir, "state", "history.yaml"), `project: ${slug}\nmilestones:\n  - name: m0\n    started: 2025-12-01\n    completed: 2025-12-10\n    status: completed\n    plan: 20251201-m0.md\n    tasks:\n      P1.1:\n        status: done\n        name: seed\n`, "utf-8");
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "dashboard-integration-"));
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("the gen-dashboard pipeline end to end", () => {
  it("shapes fixtures into self-contained pages with the expected sections", async () => {
    await writeFixtureProject("alpha");
    await writeFixtureProject("beta");

    const model = await buildDashboardModel();
    const pages = renderDashboard(model);

    // Portfolio + one page per project.
    expect(Object.keys(pages).sort()).toEqual(["alpha.html", "beta.html", "index.html"]);

    const alpha = pages["alpha.html"];
    expect(alpha).toContain("The alpha project does real work.");
    expect(alpha).toContain("m1");
    expect(alpha).toContain("History ledger");
    expect(alpha).toContain("a real decision");
    // Self-contained: no external requests.
    expect(alpha).not.toMatch(/https?:\/\//);
    expect(alpha).not.toMatch(/<(link|script)\b/);

    const index = pages["index.html"];
    expect(index).toContain("alpha.html");
    expect(index).toContain("beta.html");
  });

  it("re-renders identically on a second run (idempotent modulo the timestamp)", async () => {
    await writeFixtureProject("alpha");

    const first = renderDashboard(await buildDashboardModel());
    const second = renderDashboard(await buildDashboardModel());

    // Project pages carry no timestamp → byte-identical across runs.
    expect(second["alpha.html"]).toBe(first["alpha.html"]);
  });
});

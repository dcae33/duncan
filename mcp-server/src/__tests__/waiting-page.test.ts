import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { buildDashboardModel } from "../dashboard/model";
import { renderProjectPage } from "../dashboard/templates";
import { waitingLines, waitingPlans, type WaitingPlan } from "../tasks/waiting";

/** A plan built whose looks wait is shown where the person looks: the console's page of the project, and the lines of a session's start. */

const PLAN = "# prices\n\n## Done When\n- the price list reads well (meets: SC-001)\n  - open: docs/prices.md\n  - see: one line per price\n\n## Phase 1: One\n\n- task: P1.1\n  name: a\n  files: [docs/prices.md]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n";
const BUILT = "built:\n  at: 2026-12-10T09:00:00.000Z\n  looks:\n    - outcome: the price list reads well\n      open: docs/prices.md\n      see: one line per price & <b>no</b> tags\n";

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "shop");

async function milestone(name: string, extra: string): Promise<void> {
  await writeFile(join(projectDir(), "plans", `20261201-${name}.md`), PLAN);
  await writeFile(join(projectDir(), "state", "milestones", `${name}.yaml`), `milestone: ${name}\nplan: 20261201-${name}.md\ntasks:\n  P1.1:\n    status: done\n${extra}`);
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "waiting-page-"));
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# shop\n\nA shop that sells by the piece.\n");
  await writeFile(join(projectDir(), "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: [prices, labels]\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

const pageOf = async (): Promise<string> => renderProjectPage((await buildDashboardModel("shop")).projects[0]);

describe("the console's page of a project", () => {
  it("shows each plan whose looks wait, with what to open and what to see there, and not one the person said yes to", async () => {
    await milestone("prices", BUILT);
    await milestone("labels", `${BUILT}  settledOn: 2026-12-11\n`);
    const html = await pageOf();
    const section = html.slice(html.indexOf("<h2>Waiting for your look</h2>"), html.indexOf("<h2>Milestones"));
    expect(section).toContain("<h3>prices <span class=\"muted\">built 2026-12-10</span></h3>");
    expect(section).toContain("<li>the price list reads well<br><span class=\"muted\">Open</span> <code>docs/prices.md</code> <span class=\"muted\">and see</span> one line per price &amp; &lt;b&gt;no&lt;/b&gt; tags</li>");
    expect(section).not.toContain("labels");
  });

  it("is the page as drawn before when nothing waits", async () => {
    await milestone("prices", "");
    const project = (await buildDashboardModel("shop")).projects[0];
    expect(project.waitingLooks).toBeUndefined();
    expect(renderProjectPage(project)).toBe(renderProjectPage({ ...project, waitingLooks: [] }));
    expect(renderProjectPage(project)).not.toContain("Waiting for your look");
  });
});

describe("the plans that wait, as the start of a session reads them", () => {
  it("are read from every milestone's state, one plan once", async () => {
    await milestone("prices", BUILT);
    await milestone("labels", `${BUILT}  settledOn: 2026-12-11\n`);
    expect(await waitingPlans()).toEqual([{ project: "shop", milestone: "prices", builtAt: "2026-12-10T09:00:00.000Z", looks: [{ outcome: "the price list reads well", open: "docs/prices.md", see: "one line per price & <b>no</b> tags" }] }]);
    expect(await waitingPlans("shop")).toHaveLength(1);
  });

  it("are one line each within the limit, and those past it are counted in a last line", () => {
    const plans: WaitingPlan[] = Array.from({ length: 30 }, (_, number) => ({ project: "shop", milestone: `plan-${number}`, builtAt: "2026-12-10T09:00:00.000Z", looks: [{ outcome: "a", open: "b", see: "c" }] }));
    expect(waitingLines([], 400)).toBe("");
    expect(waitingLines(plans.slice(0, 1), 400).split("\n")).toEqual([
      "Plans built whose looks wait for the person: tell the person. complete on one shows its looks and the yes to give.",
      "- plan-0 (project shop): 1 look, built 2026-12-10",
    ]);
    const text = waitingLines(plans, 400);
    const lines = text.split("\n");
    expect(text.length).toBeLessThanOrEqual(400);
    expect(lines.pop()).toBe(`- and ${30 - (lines.length - 1)} more plans: ./duncan looks '{}' lists them all.`);
  });
});

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, engineDir: mockRoot, domain: "it", projectsDir: join(mockRoot, "domains", "it", "projects"), codebasesDir: join(mockRoot, "codebases") };
  },
}));

import { claimTaskCore, completeCore, type CoreDeps } from "../commands/core";
import { handedIn } from "../handed-in";
import { sandboxStatus } from "../models/status";
import { setupStatus } from "../setup/status";
import type { CloseChecked, CloseChecks } from "../tasks/close-checks";
import { upgrade } from "../upgrade/run";

/** Each place where the core asks a higher layer, with the answer handed in and without it. */

const PROJECT = "shop";
const PLAN = "20261201-orders.md";
const READER = { by: "a second session", found: "nothing" };

const task = (uiWork: string): string =>
  `- task: P1.1\n  name: The card\n  files: [card.css]\n  owner: frontend\n${uiWork === "" ? "" : `  uiWork: ${uiWork}\n`}  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Build it.\n  verify: npm test\n  done: Built.\n`;

const passing: CloseChecked = { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
const checks: CloseChecks = { task: async () => passing, milestone: async () => passing };

const projectDir = (): string => join(mockRoot, "domains", "it", "projects", PROJECT);

async function project(uiWork = "ui", state?: string): Promise<void> {
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# shop\n\nDesign system: acme\n");
  await writeFile(join(projectDir(), "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: [orders]\n");
  await writeFile(join(projectDir(), "plans", PLAN), `# orders\n\n## Phase 1: One\n\n${task(uiWork)}`);
  if (state !== undefined) await writeFile(join(projectDir(), "state", "milestones", "orders.yaml"), `milestone: orders\nplan: ${PLAN}\ntasks:\n  P1.1:\n    status: ${state}\n`);
}

async function designSystem(): Promise<void> {
  const folder = join(mockRoot, "domains", "it", "design-systems", "acme");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "tokens.json"), JSON.stringify({ designSystem: { name: "acme", version: "0.1.0" }, tokens: [{ name: "--primary-50", raw: "red", resolved: "red", scope: "root" }] }));
}

beforeEach(async () => {
  mockRoot = await mkdtemp(join(tmpdir(), "layers-handed-in-"));
});
afterEach(() => rm(mockRoot, { recursive: true, force: true }));

describe("the design system of a claim", () => {
  const claim = (parts?: CoreDeps): Promise<any> => claimTaskCore({ project: PROJECT, milestone: "orders", taskId: "P1.1", plan: PLAN }, parts);

  it("comes with the claim of a UI task when the design systems are there", async () => {
    await project();
    await designSystem();
    expect((await claim(handedIn().core)).designSystem).toMatchObject({ name: "acme", version: "0.1.0", tokenIndex: { primary: ["--primary-50"] } });
  });

  it("is said to be not looked at when they are not, and the task is claimed", async () => {
    await project();
    await designSystem();
    const claimed = await claim();
    expect(claimed.status).toBe("in_progress");
    expect(claimed.designSystem).toEqual({
      status: "not-looked-at",
      message: "The design system of this task was not looked at: this install does not have the design systems, or lacks another part needed for that.",
    });
  });

  it("is named for no other task, with the design systems or without", async () => {
    await project("");
    expect(await claim()).not.toHaveProperty("designSystem");
    expect(await claim(handedIn().core)).not.toHaveProperty("designSystem");
  });
});

describe("the close of a plan", () => {
  const close = (parts: CoreDeps, reader?: typeof READER): Promise<any> => completeCore({ project: PROJECT, milestone: "orders", ...(reader === undefined ? {} : { reader }) }, { checks, ...parts });
  const snapshots = (): Promise<string> => readFile(join(mockRoot, "assistant", "metrics", "snapshots.jsonl"), "utf-8");

  it("compares the reader with the builders and takes the figures when the metrics are there", async () => {
    await project("", "done");
    const closed = await close({ ...handedIn().core, transcriptRoot: join(mockRoot, "records") }, READER);
    expect(closed.readerComparison).toMatchObject({ finding: "not-compared", reason: "there is no record of this host's sessions" });
    expect(JSON.parse(await snapshots())).toMatchObject({ trigger: "complete" });
  });

  it("gives the comparison it is handed, with what it was asked", async () => {
    await project("", "done");
    const asked: unknown[] = [];
    const found = { finding: "other" as const, claimed: 0, tasks: 1, sentence: "The session that names the reader claimed none of the plan's 1 tasks." };
    const closed = await close({ transcriptRoot: "/records", compareReader: async (request) => (asked.push(request), found) }, READER);
    expect(closed.readerComparison).toEqual(found);
    expect(asked).toEqual([{ transcriptRoot: "/records", project: PROJECT, milestone: "orders", tasks: 1 }]);
  });

  it("says that the reader was not compared when they are not there, and closes", async () => {
    await project("", "done");
    const closed = await close({ transcriptRoot: join(mockRoot, "records") }, READER);
    expect(closed.outcome).toBe("completed");
    expect(closed.readerComparison).toEqual({
      finding: "not-compared",
      reason: "this install does not have the metrics, or lacks another part needed for that",
      sentence: "The reader was not compared with the builders: this install does not have the metrics, or lacks another part needed for that.",
    });
    await expect(snapshots()).rejects.toThrow("ENOENT");
  });

  it("closes when a part that is there fails", async () => {
    await project("", "done");
    const failing: CoreDeps = { snapshotMetrics: async () => { throw new Error("no room"); } };
    expect((await close(failing)).outcome).toBe("completed");
  });
});

describe("the status of the sandbox", () => {
  const environment = { PATH: "/nonexistent" };
  const NOT_LOOKED_AT = "not looked at: this install does not have the model sessions, or lacks another part needed for that";

  it("is given in the setup's status and the upgrade when the model sessions are there", async () => {
    const status = sandboxStatus(mockRoot, environment);
    const handed = handedIn().sandboxStatus;
    expect((await setupStatus(mockRoot, environment, handed)).install).toBe(status.install);
    const report = await upgrade({ rootDir: mockRoot, domain: "it", engineVersion: "1.0.0", migrations: [], environment, sandboxStatus: handed });
    expect(report.sandbox).toMatchObject(status);
    expect(report.needsOperator?.join("\n")).toContain("This install is a trial");
  });

  it("is said to be not looked at when they are not, and both go on", async () => {
    expect((await setupStatus(mockRoot, environment)).install).toBe(NOT_LOOKED_AT);
    const report = await upgrade({ rootDir: mockRoot, domain: "it", engineVersion: "1.0.0", migrations: [], environment });
    expect(report.sandbox).toEqual({ install: NOT_LOOKED_AT, machine: NOT_LOOKED_AT, sessions: NOT_LOOKED_AT });
    expect(JSON.stringify(report.needsOperator ?? [])).not.toContain("trial");
  });
});

describe("what is handed in", () => {
  it("is each part's answer only when the engine has the part", () => {
    expect(Object.keys(handedIn().core).sort()).toEqual(["compareReader", "designSystemForClaim", "keepReviewAnswer", "reviewOfPlan", "snapshotMetrics"]);
    expect(Object.keys(handedIn((part) => part !== "metrics").core).sort()).toEqual(["designSystemForClaim", "keepReviewAnswer", "reviewOfPlan"]);
    expect(handedIn().pages.map((page) => page.path)).toEqual(["/benchmarks", "/reviews"]);
    expect(handedIn((part) => part !== "benchmark").pages.map((page) => page.path)).toEqual(["/reviews"]);
    expect(handedIn(() => false)).toEqual({ core: {}, pages: [] });
  });
});

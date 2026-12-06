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

import { claimTaskCore, updateStatusCore } from "../commands/core";
import { checkpointCore } from "../notes/checkpoint";

const task = (id: string, blockedBy: string[] = []): string =>
  `- task: ${id}\n  name: t\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: [${blockedBy.join(", ")}]\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;

const PLAN = [
  "# m1",
  "",
  "## Phase 1: One",
  "",
  task("P1.1"),
  task("P1.2"),
  "---",
  "",
  "## Phase 2: Two",
  "",
  task("P2.1"),
  task("P2.2"),
  "---",
  "",
  "## Phase 3: Three",
  "",
  task("P3.1"),
].join("\n");

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "demo");
const base = { project: "demo", milestone: "m1" };
const setStatus = (taskId: string, status: string, extra: Record<string, string> = {}) =>
  updateStatusCore({ ...base, taskId, status, ...extra });

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "phase-boundary-"));
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "plans", "20260101-m1.md"), PLAN, "utf-8");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("the phase-boundary handoff in update-status", () => {
  it("carries the handoff line when done closes the last open task of a phase with a later one", async () => {
    expect((await setStatus("P1.1", "done")).handoff).toBeUndefined();
    const result = await setStatus("P1.2", "done");
    expect(result.handoff).toBe(
      "Phase 1 is closed: save your notes with `node mcp-server/dist/cli.js checkpoint '" +
        JSON.stringify({ project: "demo", milestone: "m1" }) +
        "'` and carry on with the next phase. Reset only at the soft cap or when told to.",
    );
    expect(result.handoff).not.toContain("\n");
  });

  it("carries it when the phase's last open task is superseded rather than done", async () => {
    await setStatus("P2.1", "done");
    const result = await setStatus("P2.2", "superseded", { reason: "decision 2026-10-01 dropped it" });
    expect(result.handoff).toMatch(/^Phase 2 is closed: /);
  });

  it("adds nothing on the last phase, on other statuses, or while the phase is still open", async () => {
    expect((await setStatus("P3.1", "done")).handoff).toBeUndefined();
    expect((await setStatus("P1.1", "in_progress")).handoff).toBeUndefined();
    expect((await setStatus("P1.2", "blocked", { blocker: "x" })).handoff).toBeUndefined();
    expect((await setStatus("P1.1", "done")).handoff).toBeUndefined();
  });

  it("adds nothing when the task was already closed", async () => {
    await setStatus("P1.1", "done");
    expect((await setStatus("P1.2", "done")).handoff).toBeDefined();
    expect((await setStatus("P1.2", "done")).handoff).toBeUndefined();
  });
});

describe("the notes path on claim-task", () => {
  it("is absent before a checkpoint and present after one", async () => {
    expect((await claimTaskCore({ ...base, taskId: "P1.1" })).notesPath).toBeUndefined();
    await checkpointCore(base);
    expect((await claimTaskCore({ ...base, taskId: "P1.2" })).notesPath).toBe("domains/it/projects/demo/state/notes/m1.md");
  });
});

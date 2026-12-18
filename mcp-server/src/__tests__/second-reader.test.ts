import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { completeCore, NOBODY_READ } from "../commands/core";
import { keep } from "../rules/keep";
import type { CloseChecked, CloseChecks } from "../tasks/close-checks";
import { legacyInstance } from "../workspaces/instance";

/** Before a plan closes, someone who did not build it reads each part of done against its proof; the close names that reader, or says there was none. */

const TASK = `- task: P1.1\n  name: a\n  files: [docs/rates.md]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
const SEEN = "# rates\n\n## Done When\n- the rate is five (meets: SC-001)\n  - command: npm test -- rates\n\n" + `## Phase 1: One\n\n${TASK}`;
const LOOK = "- the rate table reads well (meets: SC-002)\n  - open: docs/rates.md\n  - see: one rate a line, the lowest first\n";
const BEFORE = "# rates\n\n## Done When\n- the rate is five (meets: SC-001)\n\n" + `## Phase 1: One\n\n${TASK}`;
const READER = { by: "the session that ordered the work", found: "the command shows the rate; a rate of zero would still pass, so a test for it was added" };

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "bank");
const summary = (): Promise<string> => readFile(join(projectDir(), "summary.md"), "utf-8");
const state = async (): Promise<any> => parse(await readFile(join(projectDir(), "state", "milestones", "rates.yaml"), "utf-8"));
const passing: CloseChecked = { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
const checks: CloseChecks = { task: async () => passing, milestone: async () => passing };

async function planOf(text: string): Promise<void> {
  await writeFile(join(projectDir(), "plans", "20261201-rates.md"), text);
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "second-reader-"));
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# bank\n");
  await writeFile(join(projectDir(), "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: [rates]\n");
  await writeFile(join(projectDir(), "state", "milestones", "rates.yaml"), "milestone: rates\nplan: 20261201-rates.md\ntasks:\n  P1.1:\n    status: done\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

describe("the close of a plan and its second reader", () => {
  it("names who read the proofs and what they found, in the answer and the summary", async () => {
    await planOf(SEEN);
    const result = await completeCore({ project: "bank", milestone: "rates", reader: READER }, { checks });
    expect(result.outcome).toBe("completed");
    expect(result.reader).toEqual(READER);
    expect(await summary()).toContain(`**Proofs read by**: ${READER.by}. Found: ${READER.found}`);
  });

  it("says that nobody else read the proofs when no reader is given", async () => {
    await planOf(SEEN);
    const result = await completeCore({ project: "bank", milestone: "rates" }, { checks });
    expect(result.reader).toEqual({ nobody: NOBODY_READ });
    expect(await summary()).toContain("**Proofs read by**: nobody but the session that built the plan");
  });

  it("refuses a reader that does not say who read or what was found, and writes nothing", async () => {
    await planOf(SEEN);
    for (const reader of [{ by: "the ordering session" }, { by: " ", found: "nothing" }, { found: "nothing" }, "the ordering session"]) {
      await expect(completeCore({ project: "bank", milestone: "rates", reader }, { checks })).rejects.toThrow('Invalid reader: give "by"');
    }
    expect((await state()).tasks["P1.1"].status).toBe("done");
    await expect(summary()).rejects.toThrow();
    expect(await readFile(join(projectDir(), "state", "meta.yaml"), "utf-8")).toContain("rates");
  });

  it("closes a plan from before as before when nobody is named, and names a reader who is", async () => {
    await planOf(BEFORE);
    const quiet = await completeCore({ project: "bank", milestone: "rates" }, { checks });
    expect(quiet.reader).toBeUndefined();
    expect(await summary()).not.toContain("Proofs read by");
  });

  it("keeps a reader given with a build for the close the person's yes makes, also one given after the build", async () => {
    await planOf(SEEN.replace("\n\n## Phase", `\n${LOOK}\n## Phase`));
    const built = await completeCore({ project: "bank", milestone: "rates" }, { checks });
    expect(built.outcome).toBe("built");
    expect(built.reader).toEqual({ nobody: NOBODY_READ });

    const read = await completeCore({ project: "bank", milestone: "rates", reader: READER }, { checks });
    expect(read).toMatchObject({ outcome: "built", reader: READER, looks: built.looks });
    expect((await state()).built.reader).toEqual(READER);

    const yes = JSON.parse(/'(.*)'$/.exec(built.looks.keep)?.[1] ?? "{}");
    const places = { rootDir: TEST_ROOT, engineDir: TEST_ROOT, instance: legacyInstance(TEST_ROOT, "it", join(TEST_ROOT, "domains", "it", "projects")) };
    const kept: any = await keep(yes, places);
    expect(kept.result).toMatchObject({ outcome: "completed", reader: READER });
    expect(await summary()).toContain(`**Proofs read by**: ${READER.by}.`);
  });
});

describe("the playbooks that close and review a plan", () => {
  const repo = join(__dirname, "..", "..", "..");
  const read = (...parts: string[]): string => readFileSync(join(repo, ...parts), "utf-8");

  it("ask the second reader's two questions before complete, and name the reader to complete", () => {
    const wrapUp = read("domains", "it", "playbooks", "wrap-up", "SKILL.md");
    const step = wrapUp.slice(wrapUp.indexOf("### 3a. Before a Plan Closes: Someone Else Reads the Proofs"), wrapUp.indexOf("### 4. Update Context Files"));
    expect(step).toContain("does this command show this outcome");
    expect(step).toContain("what could be broken while it still passes");
    expect(step).toContain('"reader"');
    expect(step).toContain("nobody else has read the proofs");
    expect(step).toContain("starts no other");
  });

  it("review a plan by its proofs and no longer by its size", () => {
    const review = read("domains", "it", "playbooks", "plan-review", "SKILL.md");
    expect(review).not.toMatch(/oversized/i);
    for (const rule of ["verify-runnable", "verify-unread", "verify-looks-only", "done-when-unseen", "one-proof-two-tasks"]) expect(review).toContain(`\`${rule}\``);
    expect(review).toContain("`behaviour: keeps`");
    expect(review).toContain("`aimSeen`");
    const rules = read("domains", "it", "agent-rules.md");
    expect(rules).toContain("- **Someone who did not build it reads the proofs.**");
  });
});

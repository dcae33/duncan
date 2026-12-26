let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, domain: "it", projectsDir: `${mockRoot}/domains/it/projects`, codebasesDir: `${mockRoot}/codebases`, heavyJobsDir: `${mockRoot}/heavy-jobs` };
  },
}));

import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { completeCore, type CoreDeps } from "../commands/core";
import { handedIn } from "../handed-in";
import { keep } from "../rules/keep";
import { waitingPages } from "../review/waiting";
import { type CloseChecked, type CloseChecks } from "../tasks/close-checks";
import { answered, Install, PLAN_NAME, planText, put } from "./helpers/review-marks-fixture";
import { answerPage, goesBack, places, save, sendBack, yesOf } from "./helpers/review-answer-fixture";

/** A plan that was reviewed with marks closes as done only on the person's approval of the latest round, on the approved files. */

jest.setTimeout(180_000);

const LOOK = "- the list reads well\n  - open: the price list\n  - see: cheapest first\n";

let install: Install;
let ran: number;
let failing: boolean;
const passing: CloseChecked = { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
const checks: CloseChecks = {
  task: async () => passing,
  milestone: async () => {
    ran += 1;
    return failing ? { ...passing, closes: false, message: "The command failed." } : passing;
  },
};
const deps = (): CoreDeps => ({ ...handedIn().core, checks });
const close = (extra: Record<string, unknown> = {}) => completeCore({ project: "demo", milestone: "feat", ...extra }, deps());

const statePath = (): string => join(install.projectDir, "state", "milestones", "feat.yaml");
const state = (): any => parse(readFileSync(statePath(), "utf-8"));
const summary = (): string => (existsSync(join(install.projectDir, "summary.md")) ? readFileSync(join(install.projectDir, "summary.md"), "utf-8") : "");
const today = new Date().toISOString().slice(0, 10);

function withLooks(): void {
  put(join(install.projectDir, "plans", PLAN_NAME), planText().replace("\n## Spec", `${LOOK}\n## Spec`));
}

beforeEach(() => {
  install = new Install("review-answer-close");
  install.make();
  put(join(install.projectDir, "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: [feat]\n");
  mockRoot = install.root;
  ran = 0;
  failing = false;
});
afterEach(() => install.remove());

/** The close is refused with these words and writes nothing. */
async function refused(words: string): Promise<void> {
  const before = readFileSync(statePath(), "utf-8");
  await expect(close()).rejects.toThrow(words);
  expect(readFileSync(statePath(), "utf-8")).toBe(before);
  expect(summary()).toBe("");
  expect(ran).toBe(0);
}

it("closes a plan that was never reviewed with marks as before", async () => {
  expect(await close()).toMatchObject({ outcome: "completed" });
});

it("holds a plan open while its page is unanswered, and closes it after the approval with its checks run", async () => {
  await install.review();
  await refused("has no answer of yours");
  await answerPage(install);
  expect(summary()).toBe("");
  expect(await close()).toMatchObject({ outcome: "completed" });
  expect(ran).toBe(1);
});

it("settles the looks by the approval, only when the checks pass", async () => {
  withLooks();
  await install.review();
  await answerPage(install);
  failing = true;
  await expect(close()).rejects.toThrow("The command failed.");
  expect(state().built).toBeUndefined();
  expect(summary()).toBe("");
  failing = false;
  expect(await close()).toMatchObject({ outcome: "completed", looks: { settledOn: today } });
  expect(summary()).toContain(`**Looks**: seen by the person on ${today}`);
});

it("goes the same way for a plan built before its review, whose looks stay unsettled while a check fails", async () => {
  withLooks();
  const built = await close();
  expect(built.outcome).toBe("built");
  await install.review();
  await expect(close()).rejects.toThrow("has no answer of yours");
  await answerPage(install);
  failing = true;
  await expect(close()).rejects.toThrow("The command failed.");
  expect(state().built.settledOn).toBeUndefined();
  failing = false;
  expect(await close()).toMatchObject({ outcome: "completed", looks: { settledOn: today } });
  expect(state().built.settledOn).toBe(today);
});

it("closes nothing when a look was added or changed after the reviewed page, until a new review is approved", async () => {
  withLooks();
  await install.review();
  await answerPage(install);
  const file = join(install.projectDir, "plans", PLAN_NAME);
  const reviewed = readFileSync(file, "utf-8");
  for (const later of [reviewed.replace("cheapest first", "dearest first"), reviewed.replace("\n## Spec", "- the totals add up\n  - open: the basket\n  - see: one sum\n\n## Spec"), reviewed.replace(LOOK, "")]) {
    put(file, later);
    await refused("the looks of the plan are not those on the page you approved");
  }
  await install.review();
  await answerPage(install);
  expect(await close()).toMatchObject({ outcome: "completed" });
});

it("refuses the yes to the looks alone once a round is open, before anything is written", async () => {
  withLooks();
  const built = await close();
  await install.review();
  const before = readFileSync(statePath(), "utf-8");
  await expect(keep(yesOf(built.looks.keep), places(install), deps())).rejects.toThrow("has no answer of yours");
  expect(readFileSync(statePath(), "utf-8")).toBe(before);
  expect(summary()).toBe("");
});

it("refuses a close straight after a send-back, until a new round is approved", async () => {
  await install.review();
  await answerPage(install, sendBack);
  await refused("you sent it back");
  await install.review();
  await refused("has no answer of yours");
  await answerPage(install);
  expect(await close()).toMatchObject({ outcome: "completed" });
});

it("refuses a close after an approval when a file changed since", async () => {
  await install.review();
  await answerPage(install);
  put(join(install.repository, "src", "a.js"), 'module.exports = "later";\n');
  await refused("changed since your approval: src/a.js");
});

it("refuses the close of a returned plan, and closes it after the person approved it as it is", async () => {
  goesBack(install);
  await install.review();
  await refused("went back to its builder");
  await answerPage(install);
  expect(await close()).toMatchObject({ outcome: "completed" });
});

it("closes an overtaken plan without an approval", async () => {
  await install.review();
  expect(await close({ outcome: "superseded", reason: "no longer wanted" })).toMatchObject({ outcome: "superseded" });
});

it("does not open a plan closed before its review again: the page waits by itself", async () => {
  await close();
  install.answer = (request) => answered(request);
  await install.review();
  expect(state().built).toBeUndefined();
  expect(await waitingPages(install.root)).toHaveLength(1);
});

it("closes as before on an engine without the review", async () => {
  await install.review();
  expect(await completeCore({ project: "demo", milestone: "feat" }, { checks })).toMatchObject({ outcome: "completed" });
});

it("says nothing of an answer that was only saved", async () => {
  await install.review();
  await save(install);
  await refused("has no answer of yours");
});

it("still holds a reviewed milestone open when its plan's file is renamed or taken away", async () => {
  await install.review();
  const plan = join(install.projectDir, "plans", PLAN_NAME);
  renameSync(plan, join(install.projectDir, "plans", "20261209-feat.md"));
  await refused("has no answer of yours");
  renameSync(join(install.projectDir, "plans", "20261209-feat.md"), join(install.projectDir, "moved.md"));
  await refused("its file is not in plans/");
});

it("closes a milestone never reviewed with marks as before when its plan's file is gone", async () => {
  renameSync(join(install.projectDir, "plans", PLAN_NAME), join(install.projectDir, "moved.md"));
  expect(await close()).toMatchObject({ outcome: "completed" });
});

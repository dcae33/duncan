let mockRoot = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: mockRoot, domain: "it", projectsDir: `${mockRoot}/domains/it/projects`, codebasesDir: `${mockRoot}/codebases`, heavyJobsDir: `${mockRoot}/heavy-jobs` };
  },
}));

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countsOf } from "../review/counts";
import { keepReply, saveReviewAnswer } from "../review/reply";
import { type MarksRecord, recordStem, writeReviewRecord } from "../review/record";
import { openProposal } from "../rules/proposals";
import { legacyInstance } from "../workspaces/instance";
import { engineDir, yesOf } from "./helpers/review-answer-fixture";

/** How often the person's answer differed from the review: read from the kept answers each time. */

let root: string;
let number = 0;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "review-counts-")));
  mockRoot = root;
  mkdirSync(join(root, "codebases", "demo"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "work"], { cwd: join(root, "codebases", "demo") });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const part = (mark: string) => [1, 2, 3, 4, 5].map((at) => ({ part: at, given: mark, mark: at === 2 ? mark : "good", evidence: [] }));
const judged = (mark = "good") => ({
  parts: part(mark),
  requirements: [],
  risk: { level: "low", reason: "small", asked: Object.fromEntries(["signInAccess", "keysSecrets", "personalData", "changedDefault", "dataLoss", "irreversible"].map((name) => [name, { yes: false, saw: "no" }])) },
  earlier: [],
  title: "A value changed",
  changed: "It is another one.",
  couldGoWrong: "Little.",
  unsure: "Nothing.",
  tries: [],
});

const SHAPES: Record<string, Record<string, unknown>> = {
  "quick-look": { judged: judged(), outcome: { next: "quick-look", reasons: [] } },
  "full-look": { judged: judged(), outcome: { next: "full-look", reasons: [] } },
  back: { judged: judged("must-close"), outcome: { next: "back", reasons: [] } },
  "stopped with something to close": { judged: judged("must-close"), outcome: { next: "stopped", reasons: [] } },
  "stopped for growth": { judged: judged(), outcome: { next: "stopped", reasons: [] } },
  "a check failed": { status: "check-failed", outcome: { next: "back", reasons: [] } },
  "ended early": { status: "ended-early", outcome: { next: "stopped", reasons: [] } },
};

async function answer(shape: string, given: "approve" | "fault" | "changed-wish", extra: Record<string, unknown> = {}): Promise<void> {
  number += 1;
  const record = {
    format: 2,
    at: new Date(Date.UTC(2026, 11, 26, 10, 0, number % 60, 0) + number * 60_000).toISOString(),
    project: "demo",
    repository: "demo",
    folder: "codebases/demo",
    work: { plan: `plan-${number}.md` },
    round: 1,
    startCommit: "a".repeat(40),
    confirmedStart: "a".repeat(40),
    mainPoint: null,
    currentCommit: "b".repeat(40),
    state: {},
    documents: [],
    model: "sonnet",
    brief: "brief-1",
    size: { files: 1, linesAdded: 1, linesRemoved: 0 },
    disputes: [],
    checks: { passed: [], failed: [], notTried: [] },
    status: "read",
    findings: [],
    ...SHAPES[shape],
    ...extra,
  } as unknown as MarksRecord;
  const { name } = await writeReviewRecord(root, record);
  const places = { rootDir: root, engineDir, instance: legacyInstance(root, "it", join(root, "domains", "it", "projects")) };
  const words = record.judged === undefined && given === "approve" ? { title: "A value", text: "Another one." } : {};
  const saved = await saveReviewAnswer({ project: "demo", review: recordStem(name), ...(given === "approve" ? { answer: "approve", ...words } : { answer: "send-back", for: given, words: "Not so." }) }, places);
  const { name: proposal, mark } = yesOf(saved.keep);
  const { content } = openProposal(root, proposal, mark);
  await keepReply(content.input as never, root);
}

const counts = (model = "sonnet", brief: string | undefined = "brief-1") => countsOf(root, "demo", model, brief);
const NONE = { agreed: 0, letThrough: 0, tooStrict: 0, noVerdict: 0, changedWish: 0 };

it.each([
  ["quick-look", "approve", "agreed"],
  ["quick-look", "fault", "letThrough"],
  ["full-look", "approve", "agreed"],
  ["full-look", "fault", "letThrough"],
  ["back", "approve", "tooStrict"],
  ["back", "fault", "agreed"],
  ["stopped with something to close", "approve", "tooStrict"],
  ["stopped with something to close", "fault", "agreed"],
  ["stopped for growth", "approve", "agreed"],
  ["stopped for growth", "fault", "letThrough"],
  ["a check failed", "approve", "noVerdict"],
  ["a check failed", "fault", "noVerdict"],
  ["ended early", "approve", "noVerdict"],
  ["quick-look", "changed-wish", "changedWish"],
  ["back", "changed-wish", "changedWish"],
] as const)("counts %s answered with %s as %s", async (shape, given, bucket) => {
  await answer(shape, given);
  expect(await counts()).toEqual({ ...NONE, [bucket]: 1 });
});

it("starts at nothing for another model, another brief and another project", async () => {
  await answer("quick-look", "approve");
  await answer("quick-look", "approve");
  expect(await counts()).toEqual({ ...NONE, agreed: 2 });
  expect(await counts("opus")).toEqual(NONE);
  expect(await counts("sonnet", "brief-2")).toEqual(NONE);
  expect(await countsOf(root, "other", "sonnet", "brief-1")).toEqual(NONE);
});

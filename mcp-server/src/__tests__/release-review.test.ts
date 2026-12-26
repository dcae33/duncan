import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handedIn } from "../handed-in";
import { releaseBuild } from "../release/build";
import { type MarksRecord, type ReviewRecord, readLastReviewRecord, writeReviewRecord } from "../review/record";
import { readState } from "../tests-for/change";

let root: string;
let tree: string;

const git = (...args: string[]): string => execFileSync("git", args, { cwd: tree, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "release-review-")));
  tree = join(root, "tree");
  mkdirSync(join(tree, "mcp-server"), { recursive: true });
  writeFileSync(join(tree, "mcp-server", "package.json"), '{"version":"1.0.0"}\n');
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const first = async (at: string): Promise<ReviewRecord> => ({ format: 1, at, project: "demo", repository: "demo", startCommit: "a", currentCommit: "b", state: await readState(tree), documents: [], model: "first-model", session: { refusedHosts: [] }, keptFiles: { folder: "/k", files: [] }, tokens: { input: 1, output: 1 }, durationMs: 1, outcome: "read", findings: [] });

const marks = async (at: string, extra: Partial<MarksRecord> = {}): Promise<MarksRecord> => ({ format: 2, at, project: "demo", repository: "demo", folder: "codebases/demo", work: { plan: "p.md" }, round: 1, startCommit: "a", confirmedStart: "a", mainPoint: null, currentCommit: "b", state: await readState(tree), documents: [], model: "marks-model", size: { files: 1, linesAdded: 1, linesRemoved: 0 }, disputes: [], checks: { passed: [], failed: [], notTried: [] }, status: "read", findings: [], session: { refusedHosts: [] }, keptFiles: { folder: "/k", files: [] }, tokens: { input: 1, output: 1 }, durationMs: 1, ...extra });

const stopped = async (at: string): Promise<MarksRecord> => {
  const { session: _session, keptFiles: _kept, tokens: _tokens, durationMs: _duration, ...record } = await marks(at, { status: "check-failed", model: "no-model" });
  return record;
};

const reviewField = async () => {
  const read = handedIn().lastReview!;
  const report = await releaseBuild({
    tree,
    target: join(root, "target"),
    denyList: [] as never,
    lastReview: async () => {
      const last = await read(root, "demo");
      if (last === null) return null;
      const { record } = last;
      return { at: record.at, model: record.model, outcome: record.outcome, findings: record.findings.length, proven: 0, shown: 0, state: record.state };
    },
  });
  return report.review;
};

describe("a release and the reviews on record", () => {
  it("names the last review that had a session when a later one was stopped by a check", async () => {
    await writeReviewRecord(root, await first("2026-12-01T10:00:00.000Z"));
    await writeReviewRecord(root, await marks("2026-12-02T10:00:00.000Z"));
    await writeReviewRecord(root, await stopped("2026-12-03T10:00:00.000Z"));
    expect(await reviewField()).toMatchObject({ onRecord: true, at: "2026-12-02T10:00:00.000Z", model: "marks-model", outcome: "read", sameFiles: true });
  });

  it("names a findings-only review that came after a review with marks", async () => {
    await writeReviewRecord(root, await marks("2026-12-02T10:00:00.000Z"));
    await writeReviewRecord(root, await first("2026-12-04T10:00:00.000Z"));
    expect(await reviewField()).toMatchObject({ model: "first-model" });
  });

  it("has none on record where only checks stopped", async () => {
    await writeReviewRecord(root, await stopped("2026-12-03T10:00:00.000Z"));
    expect(await reviewField()).toMatchObject({ onRecord: false });
  });

  it("leaves the reading of the first format passing over the second", async () => {
    await writeReviewRecord(root, await first("2026-12-01T10:00:00.000Z"));
    await writeReviewRecord(root, await marks("2026-12-02T10:00:00.000Z"));
    expect((await readLastReviewRecord(root, "demo"))?.record.model).toBe("first-model");
  });
});

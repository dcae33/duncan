import { mkdirSync, mkdtempSync, readdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { printReviewRecord, readAnswer, readLastReviewRecord, readReviewRecord, reviewsFolder, writeReviewRecord, type ReviewRecord } from "../review/record";

let root: string;
let repository: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "review-change-record-")));
  repository = join(root, "repository");
  mkdirSync(join(repository, "src"), { recursive: true });
  writeFileSync(join(repository, "src", "a.ts"), "x\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const finding = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "defect", certainty: "shown", file: "src/a.ts", line: 3, wrong: "it fails", case: "an empty list", ...extra });
const answerOf = (...findings: Record<string, unknown>[]): string => JSON.stringify({ findings });

const recordOf = (extra: Partial<ReviewRecord> = {}): ReviewRecord => ({
  format: 1,
  at: "2026-12-14T10:20:30.456Z",
  project: "demo",
  repository: "demo",
  startCommit: "a".repeat(40),
  currentCommit: "b".repeat(40),
  state: { "src/a.ts": "hash" },
  documents: ["/p/specs/a.md"],
  model: "sonnet",
  session: { sandbox: "sandboxed", signInFound: "proven", refusedHosts: [] },
  keptFiles: { folder: "/kept", files: ["t.test.ts"] },
  tokens: { input: 1000, output: 100 },
  durationMs: 12_000,
  outcome: "read",
  findings: [],
  ...extra,
});

describe("reading an answer", () => {
  it("reads a proven, a shown and a suspected finding, in the order given", () => {
    const read = readAnswer(answerOf(finding({ certainty: "proven", ran: "npx jest t", output: "1 failed" }), finding({ certainty: "shown" }), finding({ certainty: "suspected", kind: "requirement-not-met", requirement: "FR-002" })), repository);
    expect(read.outcome).toBe("read");
    expect(read.findings.map((entry) => entry.certainty)).toEqual(["proven", "shown", "suspected"]);
    expect(read.findings[0]).toMatchObject({ ran: "npx jest t", output: "1 failed", placed: true });
    expect(read.findings[2]).toMatchObject({ kind: "requirement-not-met", requirement: "FR-002" });
  });

  it("sets a proven finding that names no run down to shown", () => {
    expect(readAnswer(answerOf(finding({ certainty: "proven" })), repository).findings[0]?.certainty).toBe("shown");
    expect(readAnswer(answerOf(finding({ certainty: "proven", ran: "  " })), repository).findings[0]?.certainty).toBe("shown");
  });

  it("keeps a finding on a file the repository does not hold, marked as not placed", () => {
    const read = readAnswer(answerOf(finding({ file: "src/gone.ts" }), finding({ file: "./src/a.ts" }), finding({ file: join(repository, "src", "a.ts") }), finding({ file: "../outside.ts" })), repository);
    expect(read.findings.map((entry) => [entry.file, entry.placed])).toEqual([["src/gone.ts", false], ["src/a.ts", true], ["src/a.ts", true], ["../outside.ts", false]]);
  });

  it("reads an answer inside a fence and one with words around it", () => {
    const fenced = `\`\`\`json\n${answerOf(finding())}\n\`\`\``;
    expect(readAnswer(fenced, repository).outcome).toBe("read");
    const spoken = `I found one thing {not json}. ${answerOf(finding({ wrong: "a } in a string" }))} That is all.`;
    const read = readAnswer(spoken, repository);
    expect(read).toMatchObject({ outcome: "read" });
    expect(read.findings[0]?.wrong).toBe("a } in a string");
  });

  it("reads an empty list as an answer with no findings", () => {
    expect(readAnswer('{"findings": []}', repository)).toEqual({ outcome: "read", findings: [] });
  });

  it("keeps an answer it cannot read whole, with no findings", () => {
    for (const answer of ["There are problems.", '{"findings": "none"}', answerOf(finding({ certainty: "certain" })), answerOf(finding(), finding({ line: "3" })), answerOf(finding({ wrong: "" })), "{broken"]) {
      expect(readAnswer(answer, repository)).toEqual({ outcome: "unread", findings: [], answer });
    }
  });
});

describe("the records", () => {
  it("writes one file a review under the project's folder, sorted by when it ran, none overwritten", async () => {
    const first = await writeReviewRecord(root, recordOf());
    const same = await writeReviewRecord(root, recordOf());
    const later = await writeReviewRecord(root, recordOf({ at: "2026-12-14T10:20:31.000Z" }));
    expect(first.file).toBe(join(reviewsFolder(root, "demo"), "2026-12-14T10-20-30Z-01.json"));
    expect(same.name).toBe("2026-12-14T10-20-30Z-02.json");
    expect(later.name).toBe("2026-12-14T10-20-31Z-01.json");
    expect(readdirSync(reviewsFolder(root, "demo")).sort()).toEqual([first.name, same.name, later.name]);
  });

  it("holds each outcome", async () => {
    const read = await writeReviewRecord(root, recordOf({ findings: readAnswer(answerOf(finding()), repository).findings }));
    const unread = await writeReviewRecord(root, recordOf({ at: "2026-12-14T10:21:00.000Z", outcome: "unread", answer: "free words" }));
    const early = await writeReviewRecord(root, recordOf({ at: "2026-12-14T10:22:00.000Z", outcome: "ended-early", reason: "the time limit was reached", session: { refusedHosts: ["example.com"] } }));
    expect(await readReviewRecord(root, "demo", read.name)).toMatchObject({ outcome: "read", findings: [{ file: "src/a.ts" }] });
    expect(await readReviewRecord(root, "demo", unread.name)).toMatchObject({ outcome: "unread", answer: "free words", findings: [] });
    expect(await readReviewRecord(root, "demo", early.name.replace(".json", ""))).toMatchObject({ outcome: "ended-early", reason: "the time limit was reached", session: { refusedHosts: ["example.com"] } });
  });

  it("reads back the last record and a named one, and counts one that does not parse as none", async () => {
    expect(await readLastReviewRecord(root, "demo")).toBeNull();
    const first = await writeReviewRecord(root, recordOf());
    const last = await writeReviewRecord(root, recordOf({ at: "2026-12-14T11:00:00.000Z", model: "opus" }));
    expect((await readLastReviewRecord(root, "demo"))?.name).toBe(last.name);
    expect((await readReviewRecord(root, "demo", first.name))?.model).toBe("sonnet");
    writeFileSync(join(reviewsFolder(root, "demo"), "2026-12-15T00-00-00Z-01.json"), "{broken");
    expect((await readLastReviewRecord(root, "demo"))?.name).toBe(last.name);
    expect(await readReviewRecord(root, "demo", "2026-12-15T00-00-00Z-01")).toBeNull();
    expect(await readReviewRecord(root, "demo", "../other/x.json")).toBeNull();
    expect(await readReviewRecord(root, "demo", "absent")).toBeNull();
  });

  it("leaves no half-written file", async () => {
    await writeReviewRecord(root, recordOf());
    expect(readdirSync(reviewsFolder(root, "demo")).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(JSON.parse(readFileSync(join(reviewsFolder(root, "demo"), "2026-12-14T10-20-30Z-01.json"), "utf-8")).format).toBe(1);
  });
});

describe("printing a record", () => {
  it("prints the proven first, then the shown, then the suspected, and a last line", () => {
    const findings = readAnswer(
      answerOf(finding({ certainty: "suspected", wrong: "third" }), finding({ certainty: "shown", wrong: "second" }), finding({ certainty: "proven", wrong: "first", ran: "npx jest t", output: "1 failed", file: "src/gone.ts", requirement: "FR-001", kind: "requirement-not-met" })),
      repository,
    ).findings;
    const lines = printReviewRecord(recordOf({ findings }));
    const text = lines.join("\n");
    expect(text.indexOf("first")).toBeLessThan(text.indexOf("second"));
    expect(text.indexOf("second")).toBeLessThan(text.indexOf("third"));
    expect(text).toContain("proven, requirement-not-met: src/gone.ts:3 (not placed: the repository does not hold this file)");
    expect(text).toContain("What was run: npx jest t");
    expect(text).toContain("What came back: 1 failed");
    expect(text).toContain("Requirement: FR-001");
    expect(text).not.toContain("undefined");
    expect(lines.at(-1)).toBe("Model sonnet, 1000 tokens in and 100 out, 12 seconds, session sandboxed");
  });

  it("says so for an unread answer and for a session that ended early", () => {
    expect(printReviewRecord(recordOf({ outcome: "unread", answer: "x" }))[0]).toContain("could not be read in its fixed shape");
    expect(printReviewRecord(recordOf({ outcome: "ended-early", reason: "the time limit was reached", session: { refusedHosts: [] } }))[0]).toContain("ended early, the time limit was reached");
  });
});

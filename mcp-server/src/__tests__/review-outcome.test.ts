jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/domains/it/projects", codebasesDir: "/nonexistent/codebases", heavyJobsDir: "/nonexistent/heavy-jobs" };
  },
}));

import { correctParts } from "../review/answer";
import { outcomeOf } from "../review/outcome";
import type { MarkedFinding, MarksRecord } from "../review/record";

const ran = { ran: "npm test", failed: false, lines: "ok" };

const finding = (extra: Partial<MarkedFinding> & { id?: string } = {}) => ({ id: "f1", kind: "defect", certainty: "shown", file: "src/a.js", line: 1, wrong: "w", case: "c", placed: true, part: 2, weight: "must-close", ...extra });

const parts = (marks: Record<number, string> = {}) => [1, 2, 3, 4, 5].map((part) => ({ part, given: "good", mark: marks[part] ?? "good", evidence: [ran] }));

const judged = (extra: Record<string, unknown> = {}) => ({ parts: parts(), requirements: [{ id: "done-1", met: true, evidence: [ran] }], earlier: [], ...extra });

const record = (extra: Record<string, unknown> = {}): MarksRecord =>
  ({
    status: "read",
    checks: { passed: [], failed: [], notTried: [] },
    findings: [],
    disputes: [],
    size: { files: 1, linesAdded: 100, linesRemoved: 0 },
    programCode: true,
    risk: { level: "low", reasons: [] },
    judged: judged(),
    ...extra,
  }) as unknown as MarksRecord;

const returned = record({ outcome: { next: "back", reasons: [] } });
const failed = { passed: [], notTried: [], failed: [{ check: "suite", command: "npm test", exitCode: 1, failing: [] }] };
const grown = { size: { files: 1, linesAdded: 260, linesRemoved: 0 } };
const mustClosePart = { judged: judged({ parts: parts({ 2: "must-close" }) }), findings: [finding()] };
const high = { risk: { level: "high", reasons: ["a release may be touched"] } };

describe("what happens next", () => {
  it.each<[string, Record<string, unknown>, MarksRecord[], string, RegExp[]]>([
    ["something still to be closed after two returns", mustClosePart, [returned, returned], "stopped", [/after two returns/]],
    ["a failing check after two returns", { status: "check-failed", checks: failed, judged: undefined }, [returned, returned], "stopped", [/after two returns/]],
    ["a disputed finding the reviewer holds", { disputes: [{ id: "f1", reason: "no" }], findings: [finding({ weight: "small" })] }, [returned], "stopped", [/disputed/]],
    ["a change that grew a lot", grown, [returned], "stopped", [/grew.*100.*260/]],
    ["a review that ended early", { status: "ended-early", reason: "the time limit", judged: undefined }, [], "stopped", [/ended early: the time limit/]],
    ["a review that could not be read", { status: "unread", judged: undefined }, [], "stopped", [/could not be read/]],
    ["a failing check", { status: "check-failed", checks: failed, judged: undefined }, [], "back", [/suite/]],
    ["a part that must be closed", mustClosePart, [], "back", [/part 2/]],
    ["high risk", high, [], "full-look", [/a release/]],
    ["a part not judged", { judged: judged({ parts: parts({ 3: "not-judged" }) }) }, [], "full-look", [/part 3 was not judged/]],
    ["a requirement with no evidence", { judged: judged({ requirements: [{ id: "done-1", met: true, evidence: [ran] }, { id: "FR-002", met: true, evidence: [{ ...ran, struck: "not run" }] }] }) }, [], "full-look", [/FR-002/]],
    ["program code and nothing run", { judged: judged({ requirements: [{ id: "done-1", met: true, evidence: [{ file: "src/a.js", line: 1 }] }] }) }, [], "full-look", [/something run/]],
    ["a suspected finding to be closed", { findings: [finding({ certainty: "suspected" })] }, [], "full-look", [/suspected/]],
    ["a check that could not be tried", { checks: { passed: [], failed: [], notTried: [{ check: "tests", command: "npm test", why: "no memory" }] } }, [], "full-look", [/could not be tried: npm test/]],
    ["nothing of these", {}, [], "quick-look", [/./]],
    ["part 3 said not to apply to program code", { judged: judged({ parts: parts({ 3: "does-not-apply" }) }) }, [], "full-look", [/part 3 was said not to apply/]],
    ["part 3 said not to apply where there is no program code", { programCode: false, judged: judged({ parts: parts({ 3: "does-not-apply" }) }) }, [], "quick-look", [/./]],
    ["no code, read only", { programCode: false, judged: judged({ requirements: [{ id: "done-1", met: true, evidence: [{ file: "a.md", line: 1 }] }] }) }, [], "quick-look", [/./]],
    ["one return and something left to close", mustClosePart, [returned], "back", [/part 2/]],
    ["a change that grew as much by fewer than a hundred lines", { size: { files: 1, linesAdded: 99, linesRemoved: 0 } }, [record({ size: { files: 1, linesAdded: 20, linesRemoved: 0 }, outcome: { next: "back", reasons: [] } })], "quick-look", [/./]],
    ["a change that grew by a hundred lines but not by half", { size: { files: 1, linesAdded: 1100, linesRemoved: 0 } }, [record({ size: { files: 1, linesAdded: 1000, linesRemoved: 0 } })], "quick-look", [/./]],
    ["two reasons: stopped before back", { ...mustClosePart, ...grown }, [returned], "stopped", [/grew/]],
    ["two reasons: back before a full look", { ...mustClosePart, ...high }, [], "back", [/part 2/]],
    ["two reasons: two for a full look, both named", { ...high, judged: judged({ parts: parts({ 4: "not-judged" }) }) }, [], "full-look", [/a release/, /part 4/]],
    ["a case nobody named: no marks on a read round", { judged: undefined }, [], "full-look", [/no rule names this case/]],
    ["a case nobody named: a round with no risk rated", { risk: undefined }, [], "full-look", [/no rule names this case/]],
  ])("%s", (_, extra, earlier, next, reasons) => {
    const outcome = outcomeOf(record(extra), earlier);

    expect(outcome.next).toBe(next);
    for (const reason of reasons) expect(outcome.reasons.join(" | ")).toMatch(reason);
  });
});

describe("a requirement answered as not met", () => {
  const marks = (first: string) => correctParts([{ part: 1, mark: first as "good" }, { part: 2, mark: "good" as const }], [], true).map((part) => part.mark);

  it.each(["good", "small-gaps", "does-not-apply"])("leaves part 1 not judged where it was marked %s", (given) => {
    expect(marks(given)).toEqual(["not-judged", "good"]);
  });

  it("keeps part 1 as must-close where a finding of it is open", () => {
    expect(correctParts([{ part: 1, mark: "good" as const }], [finding({ part: 1 }) as MarkedFinding], true)).toEqual([{ part: 1, mark: "must-close" }]);
  });
});

import { flagSimilar, type Comparable } from "../self-improving/similarity";

function entry(name: string, dedupKey: string, keywords: string[]): Comparable {
  return { name, dedupKey, description: name, keywords };
}

const EXISTING: Comparable[] = [
  entry("port-check", "skill:port-check", ["port", "codebases", "parent", "parity"]),
  entry("catchup", "skill:catchup", ["catchup", "project", "recent"]),
];

describe("similarity flagger", () => {
  it("flags a keyword-overlapping candidate and not an unrelated one", () => {
    const candidate = entry("port-sync", "skill:port-sync", ["port", "codebases", "sync"]);
    const matches = flagSimilar(candidate, EXISTING);
    const flaggedKeys = matches.map((match) => match.entry.dedupKey);
    expect(flaggedKeys).toContain("skill:port-check");
    expect(flaggedKeys).not.toContain("skill:catchup");
  });

  it("does not flag a wholly unrelated candidate", () => {
    const candidate = entry("report-weekly", "skill:report-weekly", ["report", "weekly", "audience"]);
    expect(flagSimilar(candidate, EXISTING)).toHaveLength(0);
  });

  it("flags on a shared dedup-key namespace even with no keyword overlap", () => {
    const candidate = entry("port-xyz", "skill:port-xyz", ["alpha", "beta"]);
    const matches = flagSimilar(candidate, EXISTING);
    const match = matches.find((found) => found.entry.dedupKey === "skill:port-check");
    expect(match).toBeDefined();
    expect(match?.sharedNamespace).toBe(true);
  });

  it("does not treat the shared top-level type (skill) alone as a namespace match", () => {
    const candidate = entry("catchup-2", "skill:resume-work", ["alpha", "beta"]);
    // No keyword overlap and only `skill` in common — not flagged.
    expect(flagSimilar(candidate, EXISTING)).toHaveLength(0);
  });

  it("ranks strongest-first and is deterministic", () => {
    const existing = [
      entry("a", "skill:port-a", ["port"]),
      entry("b", "skill:port-b", ["port", "codebases", "parent"]),
    ];
    const candidate = entry("port-new", "skill:topic-new", ["port", "codebases", "parent", "parity"]);
    const first = flagSimilar(candidate, existing);
    const second = flagSimilar(candidate, existing);
    expect(first).toEqual(second); // deterministic
    expect(first[0].entry.name).toBe("b"); // higher keyword overlap ranks first
    expect(first[0].score).toBeGreaterThan(first[1].score);
  });

  it("never flags the candidate against itself", () => {
    const self = entry("port-check", "skill:port-check", ["port", "codebases", "parent", "parity"]);
    expect(flagSimilar(self, EXISTING).map((match) => match.entry.dedupKey)).not.toContain(
      "skill:port-check",
    );
  });
});

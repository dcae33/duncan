import { detectStale, type StaleItem } from "../self-improving/decay";

const NOW = "2026-06-15";

describe("stale detection", () => {
  it("flags a never-used provisional item past its trial age", () => {
    const items: StaleItem[] = [
      { path: "skills/old-prov", added: "2026-01-01", useCount: 0, provisional: true },
    ];
    const candidates = detectStale(items, { now: NOW });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].path).toBe("skills/old-prov");
    expect(candidates[0].reason).toMatch(/provisional/);
  });

  it("flags a long-unused established item", () => {
    const items: StaleItem[] = [
      { path: "memory/cold", added: "2025-01-01", lastUsed: "2026-01-01", useCount: 5, provisional: false },
    ];
    const candidates = detectStale(items, { now: NOW });
    expect(candidates[0].path).toBe("memory/cold");
    expect(candidates[0].reason).toMatch(/unused/);
  });

  it("does not flag recently-used or young items", () => {
    const items: StaleItem[] = [
      { path: "memory/fresh", lastUsed: "2026-06-10", useCount: 3, provisional: false },
      { path: "skills/young-prov", added: "2026-06-10", useCount: 0, provisional: true },
      { path: "skills/used-prov", added: "2026-01-01", lastUsed: "2026-06-10", useCount: 2, provisional: true },
    ];
    expect(detectStale(items, { now: NOW })).toEqual([]);
  });

  it("ranks most-idle first and is deterministic", () => {
    const items: StaleItem[] = [
      { path: "memory/a", added: "2026-01-01", lastUsed: "2026-03-01", useCount: 1, provisional: false },
      { path: "memory/b", added: "2025-01-01", lastUsed: "2025-06-01", useCount: 1, provisional: false },
    ];
    const first = detectStale(items, { now: NOW });
    const second = detectStale(items, { now: NOW });
    expect(first).toEqual(second);
    expect(first[0].path).toBe("memory/b"); // more idle
    expect(first[0].idleDays).toBeGreaterThan(first[1].idleDays);
  });

  it("respects custom thresholds", () => {
    const items: StaleItem[] = [
      { path: "memory/x", lastUsed: "2026-05-01", useCount: 1, provisional: false },
    ];
    // ~45 days idle: stale at window 30, not at window 90.
    expect(detectStale(items, { now: NOW, stalenessDays: 30 })).toHaveLength(1);
    expect(detectStale(items, { now: NOW, stalenessDays: 90 })).toHaveLength(0);
  });
});

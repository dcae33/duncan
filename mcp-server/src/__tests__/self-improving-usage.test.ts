import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// usage -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { recordUsage, promote, DEFAULT_PROMOTION_THRESHOLD } from "../self-improving/usage";
import { splitFrontmatter } from "../self-improving/metadata";
import { openTelemetryDb, queryEvents } from "../self-improving/telemetry";

describe("usage recording and promotion", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "si-usage-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function writeProvisionalSkill(): Promise<string> {
    const file = join(dir, "SKILL.md");
    await writeFile(
      file,
      [
        "---",
        "source: self-improving-loop",
        "added: 2026-06-08",
        "evidence:",
        "  - session:a#1",
        "dedup-key: skill:port-check",
        "use-count: 0",
        "provisional: true",
        "---",
        "# Port Check\n\nBody.\n",
      ].join("\n"),
      "utf-8",
    );
    return file;
  }

  it("defaults the promotion threshold to 3", () => {
    expect(DEFAULT_PROMOTION_THRESHOLD).toBe(3);
  });

  it("bumps the counter and last-used but never changes provisional below the threshold", async () => {
    const file = await writeProvisionalSkill();
    const result = await recordUsage(file, { date: "2026-06-09", threshold: 3 });
    expect(result.useCount).toBe(1);
    expect(result.promotable).toBe(false);
    expect(result.provisional).toBe(true);

    const split = splitFrontmatter(await readFile(file, "utf-8"));
    expect(split.frontmatter["use-count"]).toBe(1);
    expect(split.frontmatter["last-used"]).toBe("2026-06-09");
    expect(split.frontmatter["provisional"]).toBe(true);
    expect(split.body).toContain("Body."); // body preserved
  });

  it("reports promotable at the threshold but does NOT auto-clear provisional", async () => {
    const file = await writeProvisionalSkill();
    await recordUsage(file, { date: "2026-06-09", threshold: 3 });
    await recordUsage(file, { date: "2026-06-10", threshold: 3 });
    const third = await recordUsage(file, { date: "2026-06-11", threshold: 3 });

    expect(third.useCount).toBe(3);
    expect(third.promotable).toBe(true);
    expect(third.provisional).toBe(true); // still provisional — promotion is operator-confirmed

    const split = splitFrontmatter(await readFile(file, "utf-8"));
    expect(split.frontmatter["use-count"]).toBe(3);
    expect(split.frontmatter["provisional"]).toBe(true);
  });

  it("promote clears provisional on operator confirmation", async () => {
    const file = await writeProvisionalSkill();
    const result = await promote(file, { date: "2026-06-11" });
    expect(result.promoted).toBe(true);

    const split = splitFrontmatter(await readFile(file, "utf-8"));
    expect(split.frontmatter["provisional"]).toBe(false);
    expect(split.frontmatter["last-confirmed"]).toBe("2026-06-11");

    // Promoting an already-established item is a no-op.
    expect((await promote(file, { date: "2026-06-12" })).promoted).toBe(false);
  });

  it("logs a usage event when a telemetry handle is supplied", async () => {
    const file = await writeProvisionalSkill();
    const db = openTelemetryDb(":memory:");
    await recordUsage(file, { date: "2026-06-09", db, scope: "billing" });

    const events = queryEvents(db, { event: "item-used" });
    expect(events).toHaveLength(1);
    expect(events[0].targetId).toBe("skill:port-check");
    expect(events[0].scope).toBe("billing");
    db.close();
  });
});

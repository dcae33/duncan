import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkCardStaleness } from "../posture/staleness";
import { contentHash } from "../utils/hash";
import type { Card } from "../posture/cards";

let root: string;

function cardWith(premises: Card["premises"]): Card {
  return {
    id: "C1",
    taskRef: "P1.1",
    class: "data-shape",
    context: "A decision point.",
    options: [
      { label: "A", tradeoff: "trade A" },
      { label: "B", tradeoff: "trade B" },
    ],
    recommendation: { option: "A", why: "because" },
    default: "A",
    status: "open",
    ts: "2026-07-20T09:00:00.000Z",
    premises,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "card-staleness-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("checkCardStaleness", () => {
  it("reports fresh when every premise file is unchanged", async () => {
    const content = "export const x = 1;\n";
    await writeFile(join(root, "a.ts"), content, "utf-8");
    const card = cardWith([{ path: "a.ts", hash: contentHash(content) }]);

    const report = await checkCardStaleness(card, root);
    expect(report).toMatchObject({ stale: false, checkable: true, changed: [] });
    expect(report.premises).toEqual([{ path: "a.ts", state: "fresh" }]);
  });

  it("reports changed and flags stale when a premise file moved on", async () => {
    await writeFile(join(root, "a.ts"), "export const x = 2;\n", "utf-8");
    const card = cardWith([{ path: "a.ts", hash: contentHash("export const x = 1;\n") }]);

    const report = await checkCardStaleness(card, root);
    expect(report.stale).toBe(true);
    expect(report.changed).toEqual(["a.ts"]);
    expect(report.premises[0].state).toBe("changed");
  });

  it("reports missing (never throws) and flags stale when a premise file is gone", async () => {
    const card = cardWith([{ path: "gone.ts", hash: "abc123def456" }]);
    const report = await checkCardStaleness(card, root);
    expect(report.stale).toBe(true);
    expect(report.premises[0].state).toBe("missing");
    expect(report.changed).toEqual(["gone.ts"]);
  });

  it("reports a premises-less card as not checkable, never stale", async () => {
    const report = await checkCardStaleness(cardWith(undefined), root);
    expect(report).toEqual({ stale: false, checkable: false, premises: [], changed: [] });
  });

  it("distinguishes fresh from changed within one mixed card", async () => {
    await writeFile(join(root, "fresh.ts"), "kept\n", "utf-8");
    await writeFile(join(root, "moved.ts"), "new\n", "utf-8");
    const card = cardWith([
      { path: "fresh.ts", hash: contentHash("kept\n") },
      { path: "moved.ts", hash: contentHash("old\n") },
    ]);
    const report = await checkCardStaleness(card, root);
    expect(report.stale).toBe(true);
    expect(report.changed).toEqual(["moved.ts"]);
    expect(report.premises.map((p) => p.state)).toEqual(["fresh", "changed"]);
  });
});

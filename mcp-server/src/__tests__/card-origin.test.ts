import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCards, saveCards, cardFilePath, type Card, CARD_ORIGINS } from "../posture/cards";

let root: string;

function makeCard(overrides: Partial<Card> = {}): Card {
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
    ...overrides,
  };
}

async function roundTrip(card: Card): Promise<Card> {
  const path = cardFilePath(join(root, "projects"), "demo", "m1");
  await saveCards(path, [card]);
  const loaded = await loadCards(path);
  expect(loaded.invalid).toEqual([]);
  return loaded.cards[0];
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "card-origin-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the card origin field", () => {
  it("round-trips each valid origin", async () => {
    for (const origin of CARD_ORIGINS) {
      const back = await roundTrip(makeCard({ origin }));
      expect(back.origin).toBe(origin);
    }
  });

  it("loads a card with no origin unchanged (absence means filed)", async () => {
    const back = await roundTrip(makeCard());
    expect(back.origin).toBeUndefined();
  });

  it("rejects an unknown origin naming the field path, valid siblings still load", async () => {
    const path = cardFilePath(join(root, "projects"), "demo", "m1");
    await saveCards(path, [makeCard({ id: "C1" }), { ...makeCard({ id: "C2" }), origin: "retro" as never }]);
    const loaded = await loadCards(path);
    expect(loaded.cards.map((c) => c.id)).toEqual(["C1"]);
    expect(loaded.invalid).toHaveLength(1);
    expect(loaded.invalid[0].reason).toContain("cards[1].origin");
    expect(loaded.invalid[0].reason).toContain("filed");
    expect(loaded.invalid[0].reason).toContain("audit");
  });
});

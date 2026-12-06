import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCards, saveCards, cardFilePath, type Card } from "../posture/cards";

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
    status: "answered",
    answer: "A",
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
  root = await mkdtemp(join(tmpdir(), "card-answered-by-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the card answeredBy field", () => {
  it("round-trips an answeredBy value", async () => {
    const back = await roundTrip(makeCard({ answeredBy: "web:companion" }));
    expect(back.answeredBy).toBe("web:companion");
  });

  it("loads a card without answeredBy unchanged", async () => {
    const back = await roundTrip(makeCard());
    expect(back.answeredBy).toBeUndefined();
  });

  it("rejects a non-string answeredBy naming the field", async () => {
    const path = cardFilePath(join(root, "projects"), "demo", "m1");
    await saveCards(path, [{ ...makeCard({ id: "C1" }), answeredBy: 7 as never }]);
    const loaded = await loadCards(path);
    expect(loaded.cards).toHaveLength(0);
    expect(loaded.invalid[0].reason).toContain("cards[0].answeredBy");
  });
});

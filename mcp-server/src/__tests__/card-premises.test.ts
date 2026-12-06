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
  root = await mkdtemp(join(tmpdir(), "card-premises-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the card premises field", () => {
  it("round-trips a premises list", async () => {
    const premises = [
      { path: "src/thing.ts", hash: "abc123def456" },
      { path: "src/other.ts", hash: "0f0f0f0f0f0f" },
    ];
    const back = await roundTrip(makeCard({ premises }));
    expect(back.premises).toEqual(premises);
  });

  it("loads a card without premises unchanged (exempt)", async () => {
    const back = await roundTrip(makeCard());
    expect(back.premises).toBeUndefined();
  });

  it("rejects a premises entry missing its hash, naming the field path", async () => {
    const path = cardFilePath(join(root, "projects"), "demo", "m1");
    await saveCards(path, [
      makeCard({ id: "C1" }),
      { ...makeCard({ id: "C2" }), premises: [{ path: "src/thing.ts" }] as never },
    ]);
    const loaded = await loadCards(path);
    expect(loaded.cards.map((c) => c.id)).toEqual(["C1"]);
    expect(loaded.invalid[0].reason).toContain("cards[1].premises[0].hash");
  });

  it("rejects a non-list premises with the field named", async () => {
    const path = cardFilePath(join(root, "projects"), "demo", "m1");
    await saveCards(path, [{ ...makeCard({ id: "C1" }), premises: "src/thing.ts" as never }]);
    const loaded = await loadCards(path);
    expect(loaded.cards).toHaveLength(0);
    expect(loaded.invalid[0].reason).toContain("cards[0].premises");
  });
});

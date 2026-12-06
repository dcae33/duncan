import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  loadCards,
  saveCards,
  cardFilePath,
  CARD_SCHEMA_VERSION,
  type Card,
} from "../posture/cards";

// cards.ts imports only node:fs/promises + node:path + yaml, so no config mock
// is needed — every test runs against a real temp inbox it owns.

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "posture-cards-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: "C1",
    taskRef: "P1.1",
    class: "data-shape",
    context: "How should the parser report a bad row?",
    options: [
      { label: "throw", tradeoff: "fails the whole import on one bad row" },
      { label: "skip-and-count", tradeoff: "silent data loss unless the count is surfaced" },
    ],
    recommendation: { option: "skip-and-count", why: "matches the tolerant-reader posture" },
    default: "skip-and-count",
    status: "open",
    ts: "2026-07-16T10:00:00.000Z",
    ...overrides,
  };
}

describe("cardFilePath", () => {
  it("resolves the conventional inbox home under the projects dir", () => {
    expect(cardFilePath("/repo/domains/it/projects", "demo", "m1")).toBe(
      "/repo/domains/it/projects/demo/state/cards/m1.yaml",
    );
  });
});

describe("saveCards", () => {
  it("creates the directory and file on the first card, stamping the schema version", async () => {
    const cardPath = cardFilePath(join(root, "projects"), "demo", "m1");
    await saveCards(cardPath, [makeCard()]);

    const raw = parseYaml(await readFile(cardPath, "utf-8")) as { v: number; cards: unknown[] };
    expect(raw.v).toBe(CARD_SCHEMA_VERSION);
    expect(raw.cards).toHaveLength(1);
  });
});

describe("round-trip", () => {
  it("loads back exactly what was saved", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    const cards = [makeCard(), makeCard({ id: "C2", class: "naming", taskRef: "P1.2" })];
    await saveCards(cardPath, cards);

    const result = await loadCards(cardPath);
    expect(result.invalid).toEqual([]);
    expect(result.cards).toEqual(cards);
  });

  it("keeps the full record of an answered card", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    const answered = makeCard({ status: "answered", answer: "throw" });
    await saveCards(cardPath, [answered]);

    const result = await loadCards(cardPath);
    expect(result.cards).toEqual([answered]);
    expect(result.cards[0].options).toHaveLength(2);
    expect(result.cards[0].recommendation.why).not.toBe("");
  });
});

describe("loadCards tolerance", () => {
  it("treats a missing file as an empty inbox", async () => {
    const result = await loadCards(join(root, "cards", "never-written.yaml"));
    expect(result).toEqual({ cards: [], invalid: [] });
  });

  it("rejects an invalid card with a field-level reason while valid siblings load", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    const good = makeCard();
    const bad = { ...makeCard({ id: "C2" }), class: "vibes" };
    await saveCards(cardPath, [good, bad as unknown as Card]);

    const result = await loadCards(cardPath);
    expect(result.cards).toEqual([good]);
    expect(result.invalid).toHaveLength(1);
    expect(result.invalid[0].id).toBe("C2");
    expect(result.invalid[0].reason).toContain("cards[1].class");
  });

  it("names the exact option field when an option is malformed", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    const bad = makeCard();
    (bad.options[1] as { tradeoff?: string }).tradeoff = undefined;
    await saveCards(cardPath, [bad]);

    const result = await loadCards(cardPath);
    expect(result.cards).toEqual([]);
    expect(result.invalid[0].reason).toContain("cards[0].options[1].tradeoff");
  });

  it("rejects a malformed id with the C{n} form named", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    await saveCards(cardPath, [makeCard({ id: "card-1" })]);

    const result = await loadCards(cardPath);
    expect(result.cards).toEqual([]);
    expect(result.invalid[0].reason).toContain("cards[0].id");
  });

  it("yields a file-level invalid entry for unparseable YAML", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    await mkdir(dirname(cardPath), { recursive: true });
    await writeFile(cardPath, "cards: [unclosed", "utf-8");

    const result = await loadCards(cardPath);
    expect(result.cards).toEqual([]);
    expect(result.invalid[0].reason).toContain("not valid YAML");
  });

  it("yields a file-level invalid entry when the envelope has no cards list", async () => {
    const cardPath = join(root, "cards", "m1.yaml");
    await mkdir(dirname(cardPath), { recursive: true });
    await writeFile(cardPath, "v: 1\n", "utf-8");

    const result = await loadCards(cardPath);
    expect(result.cards).toEqual([]);
    expect(result.invalid[0].reason).toContain("cards list");
  });
});

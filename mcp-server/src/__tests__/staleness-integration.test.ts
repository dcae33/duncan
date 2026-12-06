import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCards, saveCards, cardFilePath, type Card } from "../posture/cards";
import { checkCardStaleness } from "../posture/staleness";
import { contentHash } from "../utils/hash";

/**
 * The staleness guard end to end: a card filed with premises reads fresh, goes
 * stale when a premise file changes or vanishes, and walks the supersede-and-
 * refile path — the original marked superseded, a new card carrying fresh
 * premises and a back-reference to the superseded id.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "staleness-integration-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function baseCard(id: string, premises: Card["premises"], overrides: Partial<Card> = {}): Card {
  return {
    id,
    taskRef: "P1.1",
    class: "data-shape",
    context: "How should the load path resolve config?",
    options: [
      { label: "eager", tradeoff: "simple, but reads at import time" },
      { label: "lazy", tradeoff: "defers cost, one more indirection" },
    ],
    recommendation: { option: "lazy", why: "defers cost" },
    default: "lazy",
    status: "open",
    ts: "2026-07-20T09:00:00.000Z",
    premises,
    ...overrides,
  };
}

it("walks a card from fresh through stale to superseded-and-refiled", async () => {
  const cardPath = cardFilePath(join(root, "domains", "it", "projects"), "demo", "csg");
  const loaderPath = join(root, "loader.ts");
  const original = "export const config = load();\n";
  await writeFile(loaderPath, original, "utf-8");

  const card = baseCard("C1", [{ path: "loader.ts", hash: contentHash(original) }]);
  await saveCards(cardPath, [card]);

  // Fresh: the premise file is unchanged.
  let report = await checkCardStaleness((await loadCards(cardPath)).cards[0], root);
  expect(report).toMatchObject({ stale: false, checkable: true });

  // Changed: the premise file moves on → stale, naming the premise.
  await writeFile(loaderPath, "export const config = loadLazily();\n", "utf-8");
  report = await checkCardStaleness((await loadCards(cardPath)).cards[0], root);
  expect(report.stale).toBe(true);
  expect(report.changed).toEqual(["loader.ts"]);

  // Missing: the premise file is deleted → still reported, never thrown.
  await rm(loaderPath);
  report = await checkCardStaleness((await loadCards(cardPath)).cards[0], root);
  expect(report.premises[0].state).toBe("missing");

  // Supersede-and-refile: original superseded, refiled card fresh + back-reference.
  const refreshed = "export const config = loadLazily();\n";
  await writeFile(loaderPath, refreshed, "utf-8");
  const superseded: Card = { ...card, status: "superseded" };
  const refiled = baseCard("C2", [{ path: "loader.ts", hash: contentHash(refreshed) }], {
    context: "How should the load path resolve config? (refiled from C1)",
  });
  await saveCards(cardPath, [superseded, refiled]);

  const inbox = await loadCards(cardPath);
  expect(inbox.invalid).toEqual([]);
  expect(inbox.cards.find((c) => c.id === "C1")?.status).toBe("superseded");
  expect(inbox.cards.find((c) => c.id === "C2")?.context).toContain("refiled from C1");
  const refiledReport = await checkCardStaleness(inbox.cards.find((c) => c.id === "C2")!, root);
  expect(refiledReport.stale).toBe(false);
});

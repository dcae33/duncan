import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCards, saveCards, cardFilePath, type Card } from "../posture/cards";
import { logActivityEvent } from "../activity/emit";
import { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } from "../activity/store";
import { derivePostureMetrics } from "../activity/posture-metrics";

/**
 * The audit loop end to end: a filed card and an audit-origin retro card ride
 * the same inbox and emitter, and the metrics derivation reports the blind-spot
 * rate reflecting the mix — one decision the audit caught that filing missed.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "audit-integration-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeCard(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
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

it("walks a retro card from audit to measured blind-spot", async () => {
  const project = "demo";
  const milestone = "uda";
  const cardPath = cardFilePath(join(root, "domains", "it", "projects"), project, milestone);

  // A normal filed card and a retro audit card in the same inbox, same schema.
  await saveCards(cardPath, [
    makeCard("C1"),
    makeCard("C2", { origin: "audit", context: "silent choice in the load path" }),
  ]);
  const inbox = await loadCards(cardPath);
  expect(inbox.invalid).toEqual([]);
  expect(inbox.cards.find((c) => c.id === "C2")?.origin).toBe("audit");

  // Both card-opened events, the audit one carrying its origin in meta.
  await logActivityEvent(root, { kind: ACTIVITY_KINDS.cardOpened, project, milestone, task: "P1.1", ref: "C1" });
  await logActivityEvent(root, {
    kind: ACTIVITY_KINDS.cardOpened, project, milestone, task: "P1.1", ref: "C2",
    meta: { origin: "audit" },
  });

  const stored = await readActivityEvents(join(root, ACTIVITY_EVENTS_PATH));
  expect(stored.skipped).toBe(0);
  const { blindSpot } = derivePostureMetrics(stored.events);

  expect(blindSpot).toMatchObject({ audit: 1, total: 2, rate: 0.5 });
  expect(blindSpot.byMilestone).toEqual([{ milestone: "uda", audit: 1, total: 2, rate: 0.5 }]);
  expect(blindSpot.signal).toContain("caught 1");
});

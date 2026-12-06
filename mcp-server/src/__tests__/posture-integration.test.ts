import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCards, saveCards, cardFilePath, type Card } from "../posture/cards";
import { logActivityEvent, emitStateEvent } from "../activity/emit";
import { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } from "../activity/store";

/**
 * Walks one decision card through the full driver-mode loop — filed, answered,
 * event-logged — and reads the store back grouped by milestone anchor next to
 * the M1 workflow events: the shape the decision timeline (M5) will consume.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "posture-integration-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeCard(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id,
    taskRef: "P1.1",
    class: "error-handling",
    context: "How should a failed append be surfaced?",
    options: [
      { label: "throw", tradeoff: "one broken store fails the whole session" },
      { label: "non-fatal-note", tradeoff: "a silent-looking success needs the note surfaced" },
    ],
    recommendation: { option: "non-fatal-note", why: "a broken store must never break the session" },
    default: "non-fatal-note",
    status: "open",
    ts: "2026-07-16T09:00:00.000Z",
    ...overrides,
  };
}

it("walks a card from filed to answered to event-logged, grouped by anchor", async () => {
  const project = "demo";
  const milestone = "m2";
  const projectsDir = join(root, "domains", "it", "projects");
  const cardPath = cardFilePath(projectsDir, project, milestone);

  // File two cards into a fresh milestone inbox through the module.
  await saveCards(cardPath, [makeCard("C1"), makeCard("C2", { class: "data-shape" })]);
  for (const id of ["C1", "C2"]) {
    await logActivityEvent(root, {
      kind: ACTIVITY_KINDS.cardOpened,
      project,
      milestone,
      task: "P1.1",
      ref: id,
    });
  }

  // Answer one: status answered, answer recorded, full record retained.
  const inbox = await loadCards(cardPath);
  expect(inbox.invalid).toEqual([]);
  const answered = inbox.cards.map((card) =>
    card.id === "C1" ? { ...card, status: "answered" as const, answer: "throw" } : card,
  );
  await saveCards(cardPath, answered);
  await logActivityEvent(root, {
    kind: ACTIVITY_KINDS.cardAnswered,
    project,
    milestone,
    task: "P1.1",
    ref: "C1",
    meta: { answer: "throw" },
  });

  const reloaded = await loadCards(cardPath);
  const answeredCard = reloaded.cards.find((card) => card.id === "C1");
  expect(answeredCard).toMatchObject({ status: "answered", answer: "throw" });
  expect(answeredCard?.options).toHaveLength(2);
  expect(answeredCard?.recommendation.why).not.toBe("");
  expect(reloaded.cards.find((card) => card.id === "C2")?.status).toBe("open");

  // An M1 workflow event on the same milestone, via the ambient emitter path.
  await emitStateEvent(root, ACTIVITY_KINDS.taskClaimed, { project, milestone, task: "P1.1" });

  // Read the store back: the milestone's posture events group by anchor
  // alongside the workflow events — the decision timeline's consuming shape.
  const stored = await readActivityEvents(join(root, ACTIVITY_EVENTS_PATH));
  expect(stored.skipped).toBe(0);

  const milestoneEvents = stored.events.filter(
    (event) => event.project === project && event.milestone === milestone,
  );
  expect(milestoneEvents).toHaveLength(4);
  expect(milestoneEvents.map((event) => event.kind)).toEqual([
    "card-opened",
    "card-opened",
    "card-answered",
    "task-claimed",
  ]);
  expect(
    milestoneEvents
      .filter((event) => event.kind.startsWith("card-"))
      .map((event) => event.ref),
  ).toEqual(["C1", "C2", "C1"]);
});

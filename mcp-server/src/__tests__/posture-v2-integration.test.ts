// Mock config first: the get-next-tasks import reaches config.ts (import.meta).
jest.mock("../config.js", () => ({ config: { rootDir: "/tmp", domain: "it", projectsDir: "/tmp", codebasesDir: "/tmp" } }));

import { validatePlan } from "../validation/schemas";
import { renderPlan, type PlanData, type TaskData } from "../templates/plan";
import { parsePlanInvariants, parsePlanPosture, planDeclaresContracts } from "../tools/get-next-tasks";
import { logActivityEvent } from "../activity/emit";
import { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } from "../activity/store";
import { derivePostureMetrics } from "../activity/posture-metrics";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The v2 protocol end to end: a plan declares contracts and invariants, a card
 * is answered with match flags and class in meta, the protocol moments (open,
 * answer, plan-drift) hit the event log through the command layer, and the
 * metrics derivation reads the posture section back — acceptance rate, time to
 * answer, and the drift event grouped under the milestone anchor.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "posture-v2-integration-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeTask(): TaskData {
  return {
    task: "P1.1",
    name: "Build the metrics module",
    files: ["src/activity/posture-metrics.ts"],
    owner: "lead",
    parallel: false,
    blockedBy: [],
    implements: ["FR-002"],
    action: "Derive the posture section from the event log.",
    verify: "npx jest --silent",
    done: "The posture section reports",
  };
}

it("walks the v2 protocol from declared plan to measured answer", async () => {
  const project = "demo";
  const milestone = "cp-v2";

  // 1. A plan declares contracts and invariants; it validates and renders both.
  const planData: PlanData = {
    name: "cp-v2",
    posture: "driver",
    overview: "A driver-posture plan carrying contracts and invariants.",
    specRef: "specs/cp-v2.md",
    dependencies: [],
    contracts: {
      structures: [{ name: "PostureMetrics", description: "derived figures with basis counts" }],
      interfaces: [{ name: "derivePostureMetrics", description: "events in, metrics out" }],
    },
    invariants: ["npx jest --silent"],
    phases: [{ name: "Build", number: 1, tasks: [makeTask()] }],
  };
  expect(validatePlan({ phases: [{ name: "Build", tasks: [makeTask()] }], contracts: planData.contracts, invariants: planData.invariants }).valid).toBe(true);

  const markdown = renderPlan(planData);
  expect(planDeclaresContracts(markdown)).toBe(true);
  expect(parsePlanInvariants(markdown)).toEqual(["npx jest --silent"]);
  expect(parsePlanPosture(markdown)).toBe("driver");

  // 2. A card is opened, then answered recording the match flags and class.
  await logActivityEvent(root, {
    kind: ACTIVITY_KINDS.cardOpened, project, milestone, task: "P1.1", ref: "C1",
  }, () => "2026-07-20T09:00:00.000Z");
  await logActivityEvent(root, {
    kind: ACTIVITY_KINDS.cardAnswered, project, milestone, task: "P1.1", ref: "C1",
    meta: { matchedRecommendation: true, matchedDefault: true, class: "data-shape" },
  }, () => "2026-07-20T09:00:12.000Z");

  // 3. A drift entry is filed against the task as a first-class protocol moment.
  await logActivityEvent(root, {
    kind: ACTIVITY_KINDS.planDrift, project, milestone, task: "P1.1", ref: "P1.1",
    meta: { declared: "both surfaces", instead: "CLI only", why: "dead code" },
  });

  // 4. The metrics derivation reads the posture section back from the store.
  const stored = await readActivityEvents(join(root, ACTIVITY_EVENTS_PATH));
  expect(stored.skipped).toBe(0);
  const metrics = derivePostureMetrics(stored.events);

  expect(metrics.acceptance.matchedRecommendation).toEqual({ rate: 1, matched: 1, basis: 1, unknown: 0 });
  expect(metrics.acceptance.byClass.map((c) => c.class)).toEqual(["data-shape"]);
  expect(metrics.timeToAnswer).toEqual({ perCard: [{ ref: "C1", ms: 12000 }], averageMs: 12000, basis: 1 });

  // The drift event is present, grouped under the milestone anchor.
  const milestoneEvents = stored.events.filter((e) => e.project === project && e.milestone === milestone);
  const drift = milestoneEvents.find((e) => e.kind === "plan-drift");
  expect(drift?.ref).toBe("P1.1");
  expect(drift?.meta).toMatchObject({ declared: "both surfaces", instead: "CLI only" });
});

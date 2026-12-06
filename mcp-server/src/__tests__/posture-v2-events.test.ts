import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  validateLogActivity,
  logActivityEvent,
  LOGGABLE_KINDS,
} from "../activity/emit";
import { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } from "../activity/store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "posture-v2-events-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the plan-drift event kind", () => {
  it("is part of the activity vocabulary and the loggable set", () => {
    expect(ACTIVITY_KINDS.planDrift).toBe("plan-drift");
    expect(LOGGABLE_KINDS).toContain("plan-drift");
  });

  it("is emittable through the command layer with a ref anchor", async () => {
    const input = {
      kind: "plan-drift",
      project: "demo",
      milestone: "m1",
      task: "P2.1",
      ref: "S3",
      meta: { declared: "thread both surfaces", instead: "CLI only" },
    };
    expect(validateLogActivity(input)).toBeNull();

    const result = await logActivityEvent(root, input);
    expect(result.appended).toBe(true);

    const events = await readActivityEvents(join(root, ACTIVITY_EVENTS_PATH));
    expect(events.events).toHaveLength(1);
    expect(events.events[0].kind).toBe("plan-drift");
    expect(events.events[0].ref).toBe("S3");
  });

  it("keeps the vocabulary closed, naming the known set including plan-drift", () => {
    const reason = validateLogActivity({ kind: "plan-detour", project: "demo" });
    expect(reason).not.toBeNull();
    expect(reason).toContain('Unknown kind "plan-detour"');
    expect(reason).toContain("plan-drift");
  });
});

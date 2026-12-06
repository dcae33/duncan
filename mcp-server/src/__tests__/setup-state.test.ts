import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSetupState, stampAct, markComplete, recordSkip } from "../setup/state";

let root: string;
const statePath = () => join(root, ".ai", "setup-state.yaml");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "setup-state-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("readSetupState (grandfathering)", () => {
  it("reads an absent file as complete and ungated (grandfathered)", async () => {
    const state = await readSetupState(statePath());
    expect(state).toMatchObject({ present: false, gated: false, completed: true });
  });

  it("reads a present, incomplete file as gated (a fresh clone)", async () => {
    await stampAct(statePath(), "act-0", "2026-07-21T09:00:00.000Z");
    // stampAct wrote an incomplete file (completed defaults false).
    const state = await readSetupState(statePath());
    expect(state).toMatchObject({ present: true, gated: true, completed: false });
    expect(state.acts["act-0"]).toBe("2026-07-21T09:00:00.000Z");
  });

  it("reads a completed file as ungated", async () => {
    await markComplete(statePath(), "2026-07-21T10:00:00.000Z");
    const state = await readSetupState(statePath());
    expect(state).toMatchObject({ present: true, gated: false, completed: true });
    expect(state.acts.intermission).toBeDefined();
  });

  it("treats a malformed file as an incomplete fresh clone (gated), not ungated", async () => {
    await mkdir(join(root, ".ai"), { recursive: true });
    await writeFile(statePath(), ":\n  not: [valid", "utf-8");
    const state = await readSetupState(statePath());
    expect(state.gated).toBe(true);
  });
});

describe("stamping, completion, and skip", () => {
  it("accumulates per-act stamps", async () => {
    await stampAct(statePath(), "act-0", "2026-07-21T09:00:00.000Z");
    await stampAct(statePath(), "act-1", "2026-07-21T09:10:00.000Z");
    const state = await readSetupState(statePath());
    expect(Object.keys(state.acts).sort()).toEqual(["act-0", "act-1"]);
  });

  it("records an approval-gated skip with provenance and ungates", async () => {
    await recordSkip(statePath(), { by: "expert-user", at: "2026-07-21T09:00:00.000Z", reason: "I know this repo" });
    const state = await readSetupState(statePath());
    expect(state).toMatchObject({ gated: false, completed: true, skipped: true });
    expect(state.skip).toMatchObject({ by: "expert-user", reason: "I know this repo" });
  });
});

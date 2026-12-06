import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSetupState, stampAct, markComplete, recordSkip, SETUP_STATE_PATH } from "../setup/state";

// The setup command is a thin dispatch over these state functions (tested here
// directly, the model-under-command pattern); the CLI wrapper adds only argv
// parsing + succeed/fail, which the integration test exercises end to end.
let root: string;
const statePath = () => join(root, SETUP_STATE_PATH);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "setup-command-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("setup sub-actions", () => {
  it("status on an absent file reports grandfathered-complete", async () => {
    expect(await readSetupState(statePath())).toMatchObject({ present: false, gated: false, completed: true });
  });

  it("stamp then complete walks a fresh clone from gated to ungated", async () => {
    await stampAct(statePath(), "act-0", "2026-07-21T09:00:00.000Z");
    expect((await readSetupState(statePath())).gated).toBe(true);
    await stampAct(statePath(), "act-1", "2026-07-21T09:05:00.000Z");
    await markComplete(statePath(), "2026-07-21T09:30:00.000Z");
    const state = await readSetupState(statePath());
    expect(state.gated).toBe(false);
    expect(state.completed).toBe(true);
    expect(Object.keys(state.acts)).toEqual(expect.arrayContaining(["act-0", "act-1", "intermission"]));
  });

  it("skip records provenance and ungates (the approval gate is enforced by the CLI wrapper)", async () => {
    await recordSkip(statePath(), { by: "op", at: "2026-07-21T09:00:00.000Z", reason: "expert" });
    const state = await readSetupState(statePath());
    expect(state).toMatchObject({ gated: false, skipped: true });
    expect(state.skip?.reason).toBe("expert");
  });
});

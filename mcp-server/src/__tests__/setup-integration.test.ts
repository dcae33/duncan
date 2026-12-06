import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSetupState, stampAct, markComplete, SETUP_STATE_PATH } from "../setup/state";
import { isBlocked } from "../setup/gate";

/**
 * The gate loop end to end over a real state file: a fresh clone starts gated,
 * the acts + completion ungate it, and an absent file is grandfathered. This is
 * the CLI dispatch's behavior modeled over the same functions main() calls.
 */

let root: string;
const statePath = () => join(root, SETUP_STATE_PATH);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "setup-integration-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("walks a fresh clone from gated through the acts to ungated, with grandfathering", async () => {
  // A fresh clone ships the template state file present + incomplete.
  await mkdir(join(root, ".ai"), { recursive: true });
  await writeFile(statePath(), "v: 1\ncompleted: false\nacts: {}\n", "utf-8");

  // Gated: a project-workflow command is blocked, an exempt command is not.
  let state = await readSetupState(statePath());
  expect(state.gated).toBe(true);
  expect(isBlocked(state, "create-plan")).toBe(true);
  expect(isBlocked(state, "claim-task")).toBe(true);
  expect(isBlocked(state, "setup")).toBe(false); // the tutorial can drive itself
  expect(isBlocked(state, "gen-init-files")).toBe(false);
  expect(isBlocked(state, "recall")).toBe(false);

  // Walk the acts and flip completion at the intermission.
  for (const act of ["act-0", "act-1", "act-2", "act-3", "act-4"]) {
    await stampAct(statePath(), act, "2026-07-21T09:00:00.000Z");
  }
  await markComplete(statePath(), "2026-07-21T09:30:00.000Z");

  // Ungated: every command runs.
  state = await readSetupState(statePath());
  expect(state.gated).toBe(false);
  expect(isBlocked(state, "create-plan")).toBe(false);
  expect(isBlocked(state, "complete")).toBe(false);

  // Grandfathered: removing the file (a pre-gate install) is never gated.
  await rm(statePath());
  state = await readSetupState(statePath());
  expect(state).toMatchObject({ present: false, gated: false });
  expect(isBlocked(state, "create-plan")).toBe(false);
});

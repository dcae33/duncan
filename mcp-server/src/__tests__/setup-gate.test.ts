import { isBlocked, gateMessage, GATED_COMMANDS } from "../setup/gate";
import type { SetupState } from "../setup/state";

function state(overrides: Partial<SetupState>): SetupState {
  return { present: true, gated: true, completed: false, skipped: false, acts: {}, ...overrides };
}

describe("the gated allowlist", () => {
  it("gates exactly the six project-workflow commands", () => {
    expect([...GATED_COMMANDS].sort()).toEqual(
      ["claim-task", "complete", "create-plan", "create-spec", "init", "update-status"].sort(),
    );
  });
});

describe("isBlocked", () => {
  const gated = state({ gated: true });
  const grandfathered: SetupState = { present: false, gated: false, completed: true, skipped: false, acts: {} };
  const completed = state({ gated: false, completed: true });

  it("blocks a gated workflow command on a present, incomplete install", () => {
    expect(isBlocked(gated, "create-plan")).toBe(true);
    expect(isBlocked(gated, "claim-task")).toBe(true);
  });

  it("never blocks an exempt command, even while gated", () => {
    for (const command of ["setup", "gen-init-files", "sync-wrappers", "recall", "milestones", "timeline", "propose"]) {
      expect(isBlocked(gated, command)).toBe(false);
    }
  });

  it("never blocks anything on a grandfathered (absent-file) install", () => {
    expect(isBlocked(grandfathered, "create-plan")).toBe(false);
    expect(isBlocked(grandfathered, "complete")).toBe(false);
  });

  it("never blocks once setup is completed", () => {
    expect(isBlocked(completed, "create-plan")).toBe(false);
  });

  it("names /start-here in the gate message", () => {
    expect(gateMessage("create-plan")).toContain("/start-here");
    expect(gateMessage("create-plan")).toContain("create-plan");
  });
});

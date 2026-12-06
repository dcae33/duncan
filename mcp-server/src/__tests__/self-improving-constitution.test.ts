import {
  checkConstitution,
  isConstitutionTarget,
  CONSTITUTION_FILES,
} from "../self-improving/constitution";
import { AUTONOMY_CONFIG_PATH } from "../self-improving/autonomy";

describe("constitution", () => {
  it("rejects a proposal targeting the proposal schema", () => {
    const check = checkConstitution({ target: "mcp-server/src/self-improving/proposal.ts" });
    expect(check.allowed).toBe(false);
    expect(check.reason).toMatch(/constitution/);
  });

  it("rejects a proposal targeting the autonomy config", () => {
    expect(checkConstitution({ target: AUTONOMY_CONFIG_PATH }).allowed).toBe(false);
  });

  it("rejects a target under a protected directory (the reflection skill)", () => {
    expect(isConstitutionTarget(".claude/skills/reflect/SKILL.md")).toBe(true);
    expect(isConstitutionTarget(".claude/skills/reflect/")).toBe(true);
    expect(isConstitutionTarget(".claude/skills/reflect")).toBe(true);
  });

  it("tolerates absolute / dot-prefixed paths to protected files", () => {
    expect(isConstitutionTarget("./mcp-server/src/self-improving/proposal.ts")).toBe(true);
    expect(isConstitutionTarget("/repo/mcp-server/src/self-improving/proposal.ts")).toBe(true);
  });

  it("passes a normal skill or memory target", () => {
    expect(checkConstitution({ target: ".claude/skills/catchup/SKILL.md" }).allowed).toBe(true);
    expect(checkConstitution({ target: "memory/some-fact.md" }).allowed).toBe(true);
    expect(isConstitutionTarget("memory/some-fact.md")).toBe(false);
  });

  it("declares a non-empty constitution set", () => {
    expect(CONSTITUTION_FILES.length).toBeGreaterThan(0);
  });
});

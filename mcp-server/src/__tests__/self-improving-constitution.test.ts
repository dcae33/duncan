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

  it.each([
    ["a module of the rules", "mcp-server/src/rules/decide.ts"],
    ["the git guard, by an absolute path", "/srv/acme/duncan/mcp-server/src/rules/git-guard.ts"],
    ["the hook's adapter", ".claude/hooks/rules-guard.sh"],
    ["the hook's entry", "mcp-server/dist-hooks/rules-guard.mjs"],
    ["the adapter of the look after a step", ".claude/hooks/rules-after.sh"],
    ["the entry of the look after a step", "mcp-server/dist-hooks/rules-after.mjs"],
    ["the adapter of the look at a turn's end", ".claude/hooks/rules-turn.sh"],
    ["the entry of the look at a turn's end", "mcp-server/dist-hooks/rules-turn.mjs"],
    ["the entry git starts for a commit's message", "mcp-server/dist-hooks/commit-message.mjs"],
    ["a rule the product ships", "domains/it/rules/git-is-the-persons.md"],
    ["a rule the product ships, inside an install's engine folder", "engine/1.0.16/domains/it/rules/memory-needs-a-yes.md"],
    ["a new rule in the shipped folder", "domains/it/rules/new-rule.md"],
    ["the folder of the shipped rules itself", "engine/1.0.16/domains/it/rules"],
  ])("rejects a proposal on %s", (_kind, target) => {
    const check = checkConstitution({ target });
    expect(check.allowed).toBe(false);
    expect(check.reason).toContain("constitution file");
  });

  it("passes a rule a workspace keeps, which its owner changes through the proposal's yes", () => {
    expect(checkConstitution({ target: "workspaces/home/memory/rules/one-line-commits.md" }).allowed).toBe(true);
    expect(checkConstitution({ target: "workspaces/home/memory/feedback_rules.md" }).allowed).toBe(true);
  });

  it("declares a non-empty constitution set", () => {
    expect(CONSTITUTION_FILES.length).toBeGreaterThan(0);
  });
});

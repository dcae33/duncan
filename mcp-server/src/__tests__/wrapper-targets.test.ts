// skill-wrappers -> utils/files -> config (import.meta); mock config as the sibling test does.
jest.mock("../config.js", () => ({ config: {} }));

import { renderGeminiCommand, renderCursorCommand, WRAPPER_TARGETS } from "../self-improving/skill-wrappers";

// The playbook body a wrapper must NEVER embed — asserts thin-pointer behavior.
const PLAYBOOK_BODY = "Full step-by-step instructions the playbook alone should carry.";

describe("wrapper targets — per-tool renderers", () => {
  const frontmatter = { name: "digest", description: "Daily digest", "argument-hint": "[date]" };

  describe("renderGeminiCommand (TOML)", () => {
    const toml = renderGeminiCommand(frontmatter, "digest");

    it("opens with a generated marker as a TOML comment", () => {
      expect(toml.split("\n")[0]).toMatch(/^# GENERATED/);
    });

    it("carries exactly one quoted description and one prompt, in TOML shape", () => {
      expect(toml).toMatch(/^description = "Daily digest"$/m);
      expect(toml).toMatch(/^prompt = ".+"$/m);
      expect((toml.match(/^description = /gm) ?? []).length).toBe(1);
      expect((toml.match(/^prompt = /gm) ?? []).length).toBe(1);
    });

    it("redirects to the canonical playbook and forwards the args placeholder", () => {
      expect(toml).toContain("domains/it/playbooks/digest/SKILL.md");
      expect(toml).toContain("{{args}}");
    });

    it("embeds no playbook body", () => {
      expect(renderGeminiCommand(frontmatter, "digest")).not.toContain(PLAYBOOK_BODY);
    });

    it("escapes quotes and backslashes in the description", () => {
      const escaped = renderGeminiCommand({ description: 'He said "hi"\\done' }, "x");
      expect(escaped).toContain('description = "He said \\"hi\\"\\\\done"');
    });

    it("falls back to a generated description when the playbook has none", () => {
      expect(renderGeminiCommand({}, "orphan")).toMatch(/^description = "Run the orphan workflow\."$/m);
    });
  });

  describe("renderCursorCommand (Markdown)", () => {
    const md = renderCursorCommand(frontmatter, "digest");

    it("has a generated marker, a name heading, and the description", () => {
      expect(md).toContain("<!-- GENERATED");
      expect(md).toMatch(/^# digest$/m);
      expect(md).toContain("Daily digest");
    });

    it("redirects to the canonical playbook, names the base dir, and mentions the argument", () => {
      expect(md).toContain("domains/it/playbooks/digest/SKILL.md");
      expect(md).toContain("domains/it/playbooks/digest/");
      expect(md).toMatch(/argument/i);
    });

    it("embeds no playbook body", () => {
      expect(md).not.toContain(PLAYBOOK_BODY);
    });

    it("falls back to a generated description when the playbook has none", () => {
      expect(renderCursorCommand({}, "orphan")).toContain("Run the orphan workflow.");
    });
  });

  describe("WRAPPER_TARGETS", () => {
    it("declares claude, gemini, and cursor with the expected output paths", () => {
      const byKey = Object.fromEntries(WRAPPER_TARGETS.map((target) => [target.key, target]));
      expect(byKey["claude"].outputPath("digest")).toBe(".claude/skills/digest/SKILL.md");
      expect(byKey["gemini"].outputPath("digest")).toBe(".gemini/commands/digest.toml");
      expect(byKey["cursor"].outputPath("digest")).toBe(".cursor/commands/digest.md");
    });

    it("each target renders a thin pointer to the canonical playbook", () => {
      for (const target of WRAPPER_TARGETS) {
        const out = target.render(frontmatter, "digest");
        expect(out).toContain("domains/it/playbooks/digest/SKILL.md");
        expect(out).not.toContain(PLAYBOOK_BODY);
      }
    });

    it("each target names the playbook under the folder it is given", () => {
      for (const target of WRAPPER_TARGETS) {
        const out = target.render(frontmatter, "digest", "engine/1.3.0/domains/it/playbooks");
        expect(out).toContain("engine/1.3.0/domains/it/playbooks/digest/SKILL.md");
        expect(out).toContain("engine/1.3.0/domains/it/playbooks/digest/");
        expect(out.replaceAll("engine/1.3.0/domains/it/playbooks", "")).not.toContain("domains/it/playbooks");
      }
    });
  });
});

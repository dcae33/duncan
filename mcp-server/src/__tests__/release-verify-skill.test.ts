import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyPath, parseManifest } from "../product/manifest";
import { isLeftOut } from "../release/stage";
import { stageCheckout } from "./helpers/archive-fixture";

/** The skill for whoever changes Duncan: in the repository, named for contributors, and in no install. */

const repoRoot = join(__dirname, "..", "..", "..");
const SKILL = "mcp-server/.claude/skills/verify/SKILL.md";
const read = (path: string): string => readFileSync(join(repoRoot, path), "utf-8");

describe("the verify skill", () => {
  it("stands in the repository, says when to use it, and asks before a session that costs usage", () => {
    const skill = read(SKILL);
    expect(skill).toMatch(/^---\nname: verify\ndescription: "[^"]+"\n---\n/);
    for (const phrase of ["Try to break it", '{"walk":', "ask the person first", "make it a step of the walk", "did not try"]) expect(skill).toContain(phrase);
  });

  it("is named by its path on the page for contributors, so that any assistant can read it", () => {
    expect(read("CONTRIBUTING.md")).toContain(`](${SKILL})`);
  });

  it("is known to the manifest as part of the engine", () => {
    expect(classifyPath(parseManifest(read("engine-manifest.yaml")), SKILL).class).toBe("engine");
  });

  it("is left out of an archive, so that no install shows it", async () => {
    expect(isLeftOut(SKILL)).toBe(true);
    const stage = await stageCheckout("release-verify-skill-");
    try {
      expect(existsSync(join(stage.stageDir, "mcp-server", "package.json"))).toBe(true);
      expect(existsSync(join(stage.stageDir, "mcp-server", ".claude"))).toBe(false);
    } finally {
      await stage.cleanup();
    }
  }, 60_000);
});

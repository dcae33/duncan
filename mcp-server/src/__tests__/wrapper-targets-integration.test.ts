import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// skill-wrappers -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { syncWrappers } from "../self-improving/skill-wrappers";

describe("wrapper targets — end-to-end sweep across all tools", () => {
  let dir: string;
  const NAME = "plan-review";
  const DESCRIPTION = "Pre-finalize review of a draft plan.";
  const BODY_ONLY = "Detailed step-by-step instructions only the playbook carries.";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "wt-integration-"));
    const playbookDir = join(dir, "domains", "it", "playbooks", NAME);
    await mkdir(playbookDir, { recursive: true });
    await writeFile(
      join(playbookDir, "SKILL.md"),
      [
        "---",
        `name: ${NAME}`,
        `description: ${DESCRIPTION}`,
        "argument-hint: [project] [plan-file]",
        "---",
        `# Plan review\n\n${BODY_ONLY}\n`,
      ].join("\n"),
      "utf-8",
    );
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const paths = () => ({
    claude: join(dir, ".claude", "skills", NAME, "SKILL.md"),
    gemini: join(dir, ".gemini", "commands", `${NAME}.toml`),
    cursor: join(dir, ".cursor", "commands", `${NAME}.md`),
  });

  it("produces exactly one wrapper per tool, each a thin pointer to the canonical playbook", async () => {
    const written = await syncWrappers(dir);
    const p = paths();
    expect(new Set(written)).toEqual(new Set([p.claude, p.gemini, p.cursor]));

    const playbookRef = `domains/it/playbooks/${NAME}/SKILL.md`;
    for (const path of [p.claude, p.gemini, p.cursor]) {
      const content = await readFile(path, "utf-8");
      expect(content).toContain(playbookRef); // redirects to the source of truth
      expect(content).not.toContain(BODY_ONLY); // never carries the playbook body
      expect(content).toContain("GENERATED"); // marked generated
    }
  });

  it("emits each tool's expected surface format", async () => {
    await syncWrappers(dir);
    const p = paths();

    const gemini = await readFile(p.gemini, "utf-8");
    expect(gemini.split("\n")[0]).toMatch(/^# GENERATED/); // TOML comment marker
    expect(gemini).toMatch(/^description = ".+"$/m);
    expect(gemini).toMatch(/^prompt = ".+"$/m);
    expect(gemini).toContain("{{args}}"); // forwards Gemini's args placeholder

    const cursor = await readFile(p.cursor, "utf-8");
    expect(cursor).toContain("<!-- GENERATED");
    expect(cursor).toMatch(new RegExp(`^# ${NAME}$`, "m"));

    const claude = await readFile(p.claude, "utf-8");
    expect(claude.startsWith("---")).toBe(true); // SKILL.md frontmatter
    expect(claude).toMatch(new RegExp(`^name: ${NAME}$`, "m"));
  });

  it("re-renders byte-identically on a second sweep", async () => {
    const first = await syncWrappers(dir);
    const firstContents = await Promise.all(first.map((path) => readFile(path, "utf-8")));
    const second = await syncWrappers(dir);
    expect(second).toEqual(first);
    const secondContents = await Promise.all(second.map((path) => readFile(path, "utf-8")));
    expect(secondContents).toEqual(firstContents);
  });
});

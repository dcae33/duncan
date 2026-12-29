import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const repoRoot = join(__dirname, "..", "..", "..");
const playbookPath = join(repoRoot, "domains", "it", "playbooks", "knowledge", "SKILL.md");
const playbook = readFileSync(playbookPath, "utf-8");
const frontmatter = parseYaml(playbook.slice(4, playbook.indexOf("\n---", 4))) as Record<string, unknown>;

describe("the steward playbook", () => {
  it("carries the playbook frontmatter", () => {
    expect(frontmatter.name).toBe("knowledge");
    for (const field of ["description", "argument-hint", "classification-reason"]) {
      expect(typeof frontmatter[field]).toBe("string");
      expect((frontmatter[field] as string).length).toBeGreaterThan(10);
    }
    expect(frontmatter.classification).toBe("judgement");
  });

  it("names both modes", () => {
    expect(playbook).toMatch(/^## Ask mode$/m);
    expect(playbook).toMatch(/^## Maintain mode$/m);
  });

  it("names every command it stands on", () => {
    for (const command of ["knowledge-search", "knowledge-drift", "knowledge-gaps", "knowledge-scaffold", "record-question", "validate"]) {
      expect(playbook).toMatch(new RegExp(`node mcp-server/dist/cli\\.js ${command} ('|<<'JSON'\n)`));
    }
  });

  it("passes the user's text on stdin through a quoted heredoc, JSON-escaped, never in a shell string", () => {
    const heredocs = [...playbook.matchAll(/node mcp-server\/dist\/cli\.js (\S+) <<'JSON'\n\s*(.*)\n\s*JSON\n/g)];
    expect(heredocs.map((match) => match[1])).toEqual(["knowledge-search", "record-question", "knowledge-propose", "record-question"]);
    for (const [, , json] of heredocs) expect(json).toMatch(/JSON-escaped/);
    expect(playbook).toContain("escape every `\"` as `\\\"`");
    // No single-quoted call carries a question.
    for (const call of playbook.match(/node mcp-server\/dist\/cli\.js \S+ '.*'/g) ?? []) expect(call).not.toMatch(/question/i);
  });

  it("lets the CLI stamp the record instead of inventing a timestamp", () => {
    expect(playbook).not.toContain('"timestamp"');
    expect(playbook).toContain("Pass no timestamp");
    expect(playbook).toContain("`recorded.ts`");
  });

  it("records an ask before returning the answer, and keeps ask mode read-only", () => {
    const ask = playbook.slice(playbook.indexOf("## Ask mode"), playbook.indexOf("### The answer block"));
    expect(ask).toContain("Ask mode is read-only: write nothing except the `record-question` call");
    expect(ask).toContain("becomes a gap for the maintain pass");
    expect(ask.indexOf("**Record the ask** before you return")).toBeGreaterThan(-1);
    expect(ask.indexOf("**Record the ask**")).toBeLessThan(ask.indexOf("**Return the answer block**"));
    expect(ask).toContain("If you are already that fresh context, skip this step.");
  });

  it("restamps at the default branch's tip, never a feature branch's head", () => {
    const maintain = playbook.slice(playbook.indexOf("## Maintain mode"));
    expect(maintain).toContain("the tip of that default branch");
    expect(maintain).toContain("Never stamp a feature branch's head");
    expect(maintain).not.toContain("rev-parse HEAD");
    expect(playbook).toContain("once the code of the change stands, since a page proposed before the last edit");
  });

  it("has the code of a shared page read in the copy it is proposed for, brought up to the default branch first", () => {
    const maintain = playbook.slice(playbook.indexOf("## Maintain mode"));
    expect(maintain).toContain("For a shared page read the files of the clone or copy it is proposed for, brought up to the default branch first");
    const shared = playbook.slice(playbook.indexOf("## Shared pages"), playbook.indexOf("## Ask mode"));
    expect(shared).toContain("proposes the page again");
    expect(shared).toContain("without a word");
  });

  it("has shared pages staged before the closing validate, and gives the copy to both closing commands", () => {
    const finish = playbook.slice(playbook.indexOf("6. **Finish**"));
    const before = finish.slice(0, finish.indexOf("```bash"));
    expect(before).toContain("stage `docs/project/`");
    expect(before).toContain("give `copy` to both commands");
  });

  it("lists every answer block field", () => {
    const block = playbook.slice(playbook.indexOf("### The answer block"), playbook.indexOf("## Maintain mode"));
    for (const field of ["Source kind:", "Sources:", "Freshness:", "Gap filed:"]) expect(block).toContain(field);
    expect(block).toContain("150 words");
  });

  it("states the write boundary and the sourcing rules", () => {
    expect(playbook).toMatch(/^## Write boundary$/m);
    expect(playbook).toContain("You write only inside the project's `knowledge/` directory and the questions store");
    expect(playbook).toContain("You never edit code, workflow state");
    expect(playbook).toContain("Every statement on a page carries a source");
    expect(playbook).toContain("Sources are linked, never copied");
  });

  it("records an ask as the steward, with its source kind and gap, and closes gaps by ts", () => {
    expect(playbook).toContain('"answeredBy":"steward"');
    expect(playbook).toContain('"sourceKind":"knowledge|code|none","gap":false');
    expect(playbook).toContain('"closesGap":"{the gap record ts}"');
  });

  it("hands an ask to a fresh context", () => {
    expect(playbook).toContain("hand the ask to a fresh context");
  });
});

describe("the steward's generated wrappers", () => {
  const canonical = "domains/it/playbooks/knowledge/SKILL.md";

  it("give Claude Code a skill pointing at the canonical playbook with its description", () => {
    const wrapper = readFileSync(join(repoRoot, ".claude", "skills", "knowledge", "SKILL.md"), "utf-8");
    const fields = parseYaml(wrapper.slice(4, wrapper.indexOf("\n---", 4))) as Record<string, unknown>;
    expect(fields.name).toBe("knowledge");
    expect(fields.description).toBe(frontmatter.description);
    expect(fields.source).toBe(canonical);
    expect(wrapper).toContain("GENERATED");
    expect(wrapper).toContain(`\`${canonical}\``);
  });

  it("give Gemini CLI a command pointing at the canonical playbook with its description", () => {
    const wrapper = readFileSync(join(repoRoot, ".gemini", "commands", "knowledge.toml"), "utf-8");
    expect(wrapper).toContain(`description = ${JSON.stringify(frontmatter.description)}`);
    expect(wrapper).toContain(`Read ${canonical} and follow it`);
    expect(wrapper).toContain("GENERATED");
  });
});

describe("the steward on Cursor and in the skills map", () => {
  it("gives Cursor a generated command pointing at the canonical playbook", () => {
    const wrapper = readFileSync(join(repoRoot, ".cursor", "commands", "knowledge.md"), "utf-8");
    expect(wrapper).toContain("GENERATED");
    expect(wrapper).toContain(String(frontmatter.description));
    expect(wrapper).toContain("Read `domains/it/playbooks/knowledge/SKILL.md` and follow it");
  });

  it("is listed in the skills map with its classification and description", () => {
    const map = readFileSync(join(repoRoot, "domains", "it", "playbooks", "SKILLS.md"), "utf-8");
    expect(map).toContain(`- **knowledge** (\`skill:knowledge\`) [judgement · frontier by default] — ${String(frontmatter.description)}`);
  });
});

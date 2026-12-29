// page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWLEDGE_RULES, PAGE_SECTIONS, parsePage } from "../knowledge/page";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const COMMANDS = ["knowledge-scaffold", "knowledge-search", "knowledge-drift", "knowledge-gaps"];
const FRONTMATTER_FIELDS = ["topic", "title", "aliases", "sources", "verified", "date", "commit"];

describe("agent-rules: one fact, one home", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const section = rules.slice(rules.indexOf("## Knowledge Base"), rules.indexOf("## Workflow Evals"));

  it("is a short section linking the guide", () => {
    expect(section.length).toBeGreaterThan(0);
    expect(section.split("\n").filter((line) => line.trim() !== "").length).toBeLessThanOrEqual(8);
    expect(section).toContain("docs/guides/knowledge-base.md");
  });

  it("names the home of each kind of fact", () => {
    for (const home of [
      "`knowledge/` holds how it works now",
      "`decisions/` holds why",
      "specs, plans and state hold intended change",
      "`summary.md` holds what changed when",
      "naming the pages they changed",
      "`todos.md` holds open work only",
      "`roadmap.md` holds what is next",
      "`project.md` holds the charter",
      "`docs/` holds deliverables",
      "load files are generated from the index plus active work",
    ]) {
      expect(section).toContain(home);
    }
  });

  it("gates slimming on the operator, sends questions to the steward, and asks agents to act on the knowledge line", () => {
    expect(section).toContain("operator-gated per project, never automatic");
    expect(section).toContain("goes to the steward");
    expect(section).toContain("not a dig through summary.md, todos.md or other history files");
    expect(section).toContain("Act on the knowledge line");
  });
});

describe("agent-rules: topics in the graph and knowledge in the console", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const graph = rules.slice(rules.indexOf("## Knowledge Graph"), rules.indexOf("## Knowledge Base"));
  const knowledge = rules.slice(rules.indexOf("## Knowledge Base"), rules.indexOf("## Workflow Evals"));

  it("says the graph holds topics and the hook leads with a matched topic's answer", () => {
    expect(graph).toContain("Knowledge topics are in the graph");
    expect(graph).toContain("one-line answer");
  });

  it("points the Knowledge Base section at the console routes", () => {
    for (const route of ["/knowledge/{slug}", "/knowledge/{slug}/{topic}", "/knowledge/{slug}?q="]) expect(knowledge).toContain(route);
    expect(knowledge).not.toContain("/search?q=");
  });
});

describe("the knowledge base guide", () => {
  const guide = read("docs", "guides", "knowledge-base.md");

  it("names every section heading", () => {
    for (const heading of PAGE_SECTIONS) expect(guide).toContain(`## ${heading}`);
  });

  it("names every frontmatter field", () => {
    for (const field of FRONTMATTER_FIELDS) expect(guide).toContain(`\`${field}\``);
  });

  it("names every rule validate reports on a knowledge base, and what two of them do not see", () => {
    for (const rule of Object.values(KNOWLEDGE_RULES)) expect(guide).toContain(`\`${rule}\``);
    for (const unseen of ["inside a code block", "other words"]) expect(guide).toContain(unseen);
  });

  it("says how a shared page counts as checked, and nothing of the rule before it", () => {
    for (const said of ["fingerprint", "proposes the page again", "without a word"]) expect(guide).toContain(said);
    for (const gone of ["completed pull requests", "One step is not counted"]) expect(`${guide}\n${readFileSync(join(__dirname, "..", "..", "TOOLS.md"), "utf-8")}`).not.toContain(gone);
  });

  it("names every command, the steward's two modes, the index and repository keys", () => {
    for (const command of [...COMMANDS, "record-question", "validate", "complete"]) expect(guide).toContain(`\`${command}\``);
    expect(guide).toContain("**Ask**");
    expect(guide).toContain("**Maintain**");
    expect(guide).toMatch(/^## The index$/m);
    expect(guide).toMatch(/^## Repository keys$/m);
  });

  it("describes topics in the graph, the hook's topic gate and the console routes", () => {
    const section = guide.slice(guide.indexOf("## In the graph and the console"), guide.indexOf("## The steward"));
    for (const term of ["`topic`", "`codepath`", "`describes`", "`cites`", "full title", "/knowledge/{project}", "/knowledge/{project}/{topic}", "/knowledge/{project}?q="]) {
      expect(section).toContain(term);
    }
  });

  it("carries an example page the parser reads without problems", () => {
    const example = guide.slice(guide.indexOf("## Example page"));
    const page = example.slice(example.indexOf("```markdown\n") + "```markdown\n".length, example.indexOf("\n```\n"));
    const parsed = parsePage(page, "roles");
    expect(parsed.problems).toEqual([]);
    expect(parsed.page.currentTruth.length).toBeGreaterThan(0);
  });
});

describe("TOOLS.md", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const section = tools.slice(tools.indexOf("## Knowledge base: knowledge-scaffold"), tools.indexOf("## snapshot-metrics"));
  const overview = tools.slice(tools.indexOf("## Choosing the right surface"));

  it("documents each knowledge command with a fields table, in the section and the overview table", () => {
    for (const command of COMMANDS) {
      expect(section).toMatch(new RegExp(`^### ${command}\\n\\n\\| Field \\| Type \\| Required \\| Description \\|$`, "m"));
      expect(overview).toContain(`CLI \`${command}\``);
    }
    for (const field of ["`query`", "`limit`", "`budget`", "`topics`", "`since`"]) expect(section).toContain(field);
    expect(section).toContain("None runs a model");
    expect(section).toContain("Read-only");
  });

  it("documents the output shapes", () => {
    expect(section).toContain("{ project, created, kept, updated }");
    expect(section).toContain("{ query, projects, hits: [{ project, topic, title, page, verified, score, lines: [{ section, text }] }], truncated }");
    expect(section).toContain("summary: { fresh, stale, untracked, unverifiable }");
    expect(section).toContain("{ store, total, projects: [{ project, count, gaps:");
  });

  it("documents the record-question fields", () => {
    const row = tools.split("\n").find((line) => line.startsWith("| `record-question` |"))!;
    for (const field of ["`sourceKind?`", "`gap?`", "`closesGap?`", "`timestamp?`"]) expect(row).toContain(field);
  });

  it("documents every knowledge rule under validate", () => {
    const validate = tools.slice(tools.indexOf("## validate"), tools.indexOf("### Triggers"));
    for (const rule of [
      "knowledge-frontmatter-invalid",
      "knowledge-section-missing",
      "knowledge-index-missing",
      "knowledge-index-entry-without-page",
      "knowledge-page-not-indexed",
      "knowledge-source-missing",
      "knowledge-repository-missing",
      "knowledge-stamp-invalid",
    ]) {
      expect(validate).toContain(`\`${rule}\``);
    }
    expect(validate).toContain("`knowledge-repository-missing` stays in the output but is not recorded as violation telemetry");
  });

  it("documents topics and codepaths in the graph, their predicates, and the topic line", () => {
    const graph = tools.slice(tools.indexOf("## Knowledge graph: refresh-graph"), tools.indexOf("## Knowledge base: knowledge-scaffold"));
    for (const term of [
      "`topic`",
      "`codepath`",
      "`describes`",
      "`cites`",
      "**Topic lines.**",
      "3,000-byte bound",
      "**The hook's topic gate.**",
      "A question whose seeds are not within the hop limit of a topic renders exactly as before.",
    ]) {
      expect(graph).toContain(term);
    }
  });

  it("documents the three knowledge routes under serve", () => {
    const serve = tools.slice(tools.indexOf("## serve"), tools.indexOf("### loop-metrics posture section"));
    for (const route of ["`GET /knowledge/{slug}`", "`GET /knowledge/{slug}/{topic}`", "`GET /knowledge/{slug}?q=`"]) expect(serve).toContain(route);
    expect(serve).not.toContain("/search?q=");
    for (const copy of ["Freshness unknown", "`Topic not found`", "`Knowledge base`"]) expect(serve).toContain(copy);
  });

  it("documents the knowledge field on complete and update-status, and the root override", () => {
    const updateStatus = tools.slice(tools.indexOf("## update-status"), tools.indexOf("## complete"));
    const complete = tools.slice(tools.indexOf("## complete"), tools.indexOf("## checkpoint"));
    expect(updateStatus).toContain("**The knowledge line.**");
    expect(updateStatus).toContain("knowledge: { pages: [{ topic, page, files }], reminder }");
    expect(complete).toContain("`knowledge: { pages, reminder }`");
    expect(tools).toContain("**Root override.** `DUNCAN_ROOT`");
  });
});

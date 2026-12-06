// page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { KNOWLEDGE_RULES, oldestVerified, parseIndex, parsePage } from "../knowledge/page";
import {
  hasKnowledge,
  isGitTopLevel,
  knowledgeDir,
  listKnowledgeProjects,
  listPageTopics,
  repositoryDir,
} from "../knowledge/layout";
import {
  PROJECT,
  REPO_KEY,
  makeKnowledgeFixture,
  renderPage,
  rolesPage,
  writeKnowledgeFile,
  type KnowledgeFixture,
} from "./helpers/knowledge-fixture";

let fx: KnowledgeFixture;

beforeEach(async () => {
  fx = await makeKnowledgeFixture();
});
afterEach(async () => {
  await fx.cleanup();
});

const readPage = async (topic: string) =>
  parsePage(await readFile(join(knowledgeDir(fx.projectsDir, PROJECT), `${topic}.md`), "utf-8"), topic);

describe("the page parser", () => {
  it("reads topic, title, aliases, sources per repository and stamps from the fixture", async () => {
    const { page, problems } = await readPage("roles");
    expect(problems).toEqual([]);
    expect(page.topic).toBe("roles");
    expect(page.title).toBe("Roles and permissions");
    expect(page.aliases).toEqual(["org admin", "orgRole"]);
    expect(page.sources).toEqual({ [REPO_KEY]: ["src/roles.ts", "src/auth/"] });
    expect(page.verified).toEqual({ [REPO_KEY]: { date: "2026-10-01", commit: fx.stampCommit } });
    expect(oldestVerified(page)).toBe("2026-10-01");
  });

  it("reads the sections into statements, code places, links and dated changes", async () => {
    const { page } = await readPage("roles");
    expect(page.sections).toEqual(["Current truth", "Where in code", "Why", "Common confusions", "Changes"]);
    expect(page.currentTruth).toHaveLength(2);
    expect(page.commonConfusions[0]).toContain("orgRole is dormant");
    expect(page.whereInCode).toEqual([`${REPO_KEY} src/roles.ts ROLE_TABLE`]);
    expect(page.why).toEqual([{ text: "Single role decision", target: "../decisions/2026-09-01-single-role.md" }]);
    expect(page.changes).toEqual([{ date: "2026-10-01", text: "Page written." }]);
  });

  it("reads a page without sources as valid and unstamped", async () => {
    const { page, problems } = await readPage("stack");
    expect(problems).toEqual([]);
    expect(page.sources).toEqual({});
    expect(oldestVerified(page)).toBeNull();
  });

  it("accepts an empty section", () => {
    const { page, problems } = parsePage(renderPage({ topic: "empty", title: "Empty" }), "empty");
    expect(problems).toEqual([]);
    expect(page.currentTruth).toEqual([]);
    expect(page.sections).toHaveLength(5);
  });

  it("joins an indented continuation to its bullet and ignores comments", () => {
    const content = renderPage({ topic: "t", title: "T" }).replace(
      "## Current truth\n",
      "## Current truth\n\n<!-- short statements -->\n- First line\n  continues here.\n- Second.\n",
    );
    expect(parsePage(content, "t").page.currentTruth).toEqual(["First line continues here.", "Second."]);
  });

  it("names a missing heading as a problem rather than throwing", () => {
    const { problems } = parsePage(renderPage({ topic: "t", title: "T", omit: ["Why"] }), "t");
    expect(problems).toEqual([expect.objectContaining({ rule: KNOWLEDGE_RULES.sectionMissing, identifier: "Why" })]);
  });

  it("names an unparseable frontmatter as a problem rather than throwing", () => {
    const content = renderPage({ topic: "t", title: "T" }).replace("title: \"T\"", "title: [unclosed");
    const { page, problems } = parsePage(content, "t");
    expect(problems).toEqual([expect.objectContaining({ rule: KNOWLEDGE_RULES.frontmatterInvalid })]);
    expect(page.topic).toBe("t");
    expect(page.sections).toHaveLength(5);
  });

  it("names a topic that does not match the stem, a missing title and a missing frontmatter", () => {
    expect(parsePage(renderPage({ topic: "other", title: "T" }), "t").problems).toEqual([
      expect.objectContaining({ rule: KNOWLEDGE_RULES.frontmatterInvalid, identifier: "topic" }),
    ]);
    expect(parsePage(renderPage({ topic: "t", title: "" }), "t").problems).toEqual([
      expect.objectContaining({ rule: KNOWLEDGE_RULES.frontmatterInvalid, identifier: "title" }),
    ]);
    const bare = parsePage("# T\n\n## Current truth\n", "t");
    expect(bare.problems[0]).toMatchObject({ rule: KNOWLEDGE_RULES.frontmatterInvalid, identifier: "frontmatter" });
  });

  it("names malformed stamps, a missing stamp and a stamp without sources", () => {
    const bad = rolesPage("not-a-sha", { verified: { [REPO_KEY]: { date: "2026-13-01", commit: "not-a-sha" } } });
    expect(parsePage(renderPage(bad), "roles").problems.map((p) => p.rule)).toEqual([
      KNOWLEDGE_RULES.stampInvalid,
      KNOWLEDGE_RULES.stampInvalid,
    ]);
    expect(parsePage(renderPage(rolesPage("abc1234", { verified: {} })), "roles").problems).toEqual([
      expect.objectContaining({ rule: KNOWLEDGE_RULES.stampInvalid, identifier: REPO_KEY }),
    ]);
    const stray = rolesPage("abc1234", {
      verified: { [REPO_KEY]: { date: "2026-10-01", commit: "abc1234" }, other: { date: "2026-10-01", commit: "abc1234" } },
    });
    expect(parsePage(renderPage(stray), "roles").problems).toEqual([
      expect.objectContaining({ rule: KNOWLEDGE_RULES.stampInvalid, identifier: "other" }),
    ]);
  });

  it("asks for a numeric-looking sha to be quoted", () => {
    const content = renderPage(rolesPage("1234567")).replace('commit: "1234567"', "commit: 1234567");
    expect(parsePage(content, "roles").problems[0].message).toContain("quote the sha");
  });

  it("refuses a source path outside its repository", () => {
    const page = rolesPage("abc1234", { sources: { [REPO_KEY]: ["../secrets.txt", "src/roles.ts"] } });
    const parsed = parsePage(renderPage(page), "roles");
    expect(parsed.problems).toEqual([expect.objectContaining({ rule: KNOWLEDGE_RULES.frontmatterInvalid })]);
    expect(parsed.page.sources[REPO_KEY]).toEqual(["src/roles.ts"]);
  });

  it("posix-normalises source paths, keeping a directory's trailing slash", () => {
    const page = rolesPage("abc1234", { sources: { [REPO_KEY]: ["./src//roles.ts", "src/auth/../auth//", "src/roles.ts"] } });
    const parsed = parsePage(renderPage(page), "roles");
    expect(parsed.problems).toEqual([]);
    expect(parsed.page.sources[REPO_KEY]).toEqual(["src/roles.ts", "src/auth/"]);
  });

  it("refuses an empty source, the repository root and an absolute path as invalid frontmatter", () => {
    const page = rolesPage("abc1234", { sources: { [REPO_KEY]: ["", ".", "./", "/etc/passwd", "src/roles.ts"] } });
    const parsed = parsePage(renderPage(page), "roles");
    expect(parsed.problems).toHaveLength(4);
    for (const problem of parsed.problems) {
      expect(problem).toMatchObject({ rule: KNOWLEDGE_RULES.frontmatterInvalid, identifier: `sources.${REPO_KEY}` });
    }
    expect(parsed.page.sources[REPO_KEY]).toEqual(["src/roles.ts"]);
  });

  it("reads a page saved with CRLF line endings exactly as the same page with LF", async () => {
    const lf = renderPage(rolesPage("abc1234"));
    const crlf = parsePage(lf.replace(/\n/g, "\r\n"), "roles");
    expect(crlf).toEqual(parsePage(lf, "roles"));
    expect(crlf.problems).toEqual([]);
    expect(crlf.page.currentTruth).toHaveLength(2);
    expect(crlf.page.commonConfusions).toHaveLength(2);
    expect(crlf.page.changes).toEqual([{ date: "2026-10-01", text: "Page written." }]);
  });
});

describe("the index parser", () => {
  it("reads the title and each Topics bullet's link target and one-line answer", async () => {
    const index = parseIndex(await readFile(join(knowledgeDir(fx.projectsDir, PROJECT), "INDEX.md"), "utf-8"));
    expect(index.title).toBe(PROJECT);
    expect(index.entries).toEqual([
      { topic: "roles", title: "Roles and permissions", target: "roles.md", answer: "One effective administrator role per organisation." },
      { topic: "stack", title: "Stack and environments", target: "stack.md", answer: "Node API over a document database." },
    ]);
  });

  it("reads an index saved with CRLF line endings", async () => {
    const lf = await readFile(join(knowledgeDir(fx.projectsDir, PROJECT), "INDEX.md"), "utf-8");
    const crlf = parseIndex(lf.replace(/\n/g, "\r\n"));
    expect(crlf).toEqual(parseIndex(lf));
    expect(crlf.entries).toHaveLength(2);
    expect(crlf.title).toBe(PROJECT);
  });

  it("reads only the Topics section", () => {
    const index = parseIndex("# X\n\nSee [the guide](guide.md).\n\n## Topics\n\n- [A](a.md) - first\n\n## Notes\n\n- [B](b.md) - not a topic\n");
    expect(index.entries.map((entry) => entry.topic)).toEqual(["a"]);
  });
});

describe("the layout", () => {
  it("lists pages without the index or the template", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "_template.md", renderPage({ topic: "_template", title: "" }));
    expect(await listPageTopics(fx.projectsDir, PROJECT)).toEqual(["roles", "stack"]);
  });

  it("treats a project without knowledge/ as having no pages", async () => {
    expect(await hasKnowledge(fx.projectsDir, "absent")).toBe(false);
    expect(await listPageTopics(fx.projectsDir, "absent")).toEqual([]);
    expect(await listKnowledgeProjects(fx.projectsDir)).toEqual([PROJECT]);
  });

  it("resolves repository keys inside the codebases directory only", () => {
    expect(repositoryDir(fx.codebasesDir, REPO_KEY)).toBe(join(fx.codebasesDir, "demo", "demo-api"));
    expect(repositoryDir(fx.codebasesDir, "../outside")).toBeNull();
    expect(repositoryDir(fx.codebasesDir, "/abs")).toBeNull();
  });

  it("tells a git top level from a plain directory", async () => {
    expect(await isGitTopLevel(fx.repoDir)).toBe(false);
    const withGit = await makeKnowledgeFixture({ git: true });
    try {
      expect(await isGitTopLevel(withGit.repoDir)).toBe(true);
      expect(await isGitTopLevel(join(withGit.repoDir, "src"))).toBe(false);
    } finally {
      await withGit.cleanup();
    }
  });
});

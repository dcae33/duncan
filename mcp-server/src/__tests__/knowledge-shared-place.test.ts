import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkKnowledge } from "../knowledge/checks";
import { knowledgeDrift } from "../knowledge/drift";
import { knowledgeLine } from "../knowledge/intersect";
import { rootsFromProjectsDir, type KnowledgeRoots } from "../knowledge/layout";
import { decisionsOf, pagesOf, placeOf, readPlaces } from "../knowledge/place";
import { searchKnowledge } from "../knowledge/search";
import { lackingTopics } from "../knowledge/topics";
import { PROJECT, REPO_KEY, commitFiles, git, makeKnowledgeFixture, renderPage, rolesPage, type KnowledgeFixture } from "./helpers/knowledge-fixture";

/** A project whose pages lie in the repository of its code: where each reader finds them. */

let fixture: KnowledgeFixture;
let roots: KnowledgeRoots;

const SHARED_ROLES = () => renderPage(rolesPage(fixture.stampCommit, { currentTruth: ["An organisation has two administrator roles since the split."] }));
const SHARED_EXPORTS = () => renderPage({ topic: "exports", title: "Exports", sources: { [REPO_KEY]: ["src/roles.ts"] }, verified: { [REPO_KEY]: { date: "2026-10-01", commit: fixture.stampCommit } }, currentTruth: ["An export holds one line for each member."] });
const INDEX = "# Demo\n\n## Topics\n\n- [Roles and permissions](roles.md) - Two roles.\n- [Exports](exports.md) - One line each.\n";

const line = (...lines: string[]): Promise<void> => writeFile(join(fixture.projectsDir, PROJECT, "project.md"), `# demo\n\n${lines.join("\n")}\n`, "utf-8");
const sharedLine = (): Promise<void> => line(`**Shared pages**: ${REPO_KEY}`);

async function folderIn(root: string): Promise<void> {
  await mkdir(join(root, "docs", "project", "knowledge"), { recursive: true });
  await mkdir(join(root, "docs", "project", "decisions"), { recursive: true });
  await writeFile(join(root, "docs", "project", "knowledge", "roles.md"), SHARED_ROLES());
  await writeFile(join(root, "docs", "project", "knowledge", "exports.md"), SHARED_EXPORTS());
  await writeFile(join(root, "docs", "project", "knowledge", "INDEX.md"), INDEX);
  await writeFile(join(root, "docs", "project", "decisions", "2026-09-02-exports.md"), "# Exports by line\n\nText.\n");
}

async function worktree(name: string): Promise<string> {
  const copy = join(fixture.codebasesDir, "demo", ".worktrees", name);
  git(fixture.repoDir, ["worktree", "add", "-q", "-b", name, copy]);
  return copy;
}

const topics = async (copy?: string): Promise<[string, string | undefined][]> => pagesOf(await readPlaces(roots, PROJECT, copy)).map((page) => [page.stem, page.place]);

beforeEach(async () => {
  fixture = await makeKnowledgeFixture({ git: true });
  roots = rootsFromProjectsDir(fixture.projectsDir, fixture.root);
});
afterEach(() => fixture.cleanup());

describe("the line", () => {
  it("without it every page is the workspace's and a docs/project/ in the code is nothing", async () => {
    await folderIn(fixture.repoDir);
    expect((await placeOf(roots, PROJECT)).shared).toBeNull();
    expect(await topics()).toEqual([["roles", undefined], ["stack", undefined]]);
    const found = await searchKnowledge(roots, { query: "roles", project: PROJECT });
    expect(found).not.toHaveProperty("notes");
    expect(found.hits[0]).not.toHaveProperty("shared");
    expect(found.hits[0]).not.toHaveProperty("own");
  });

  it("gives the shared pages first and the workspace's own after them, a topic in both once", async () => {
    await folderIn(fixture.repoDir);
    await sharedLine();
    expect(await topics()).toEqual([["exports", "shared"], ["roles", "shared"], ["stack", "own"]]);
    const found = await searchKnowledge(roots, { query: "which roles administer?", project: PROJECT, budget: 4000 });
    const roles = found.hits.filter((hit) => hit.topic === "roles");
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({ shared: true, page: `codebases/${REPO_KEY}/docs/project/knowledge/roles.md` });
    expect(roles[0].lines.map(({ text }) => text).join(" ")).not.toContain("exactly one");
    expect((await searchKnowledge(roots, { query: "deployment", project: PROJECT })).hits[0]).toMatchObject({ topic: "stack", own: true });
    expect((await searchKnowledge(roots, { query: "export" })).hits[0]).toMatchObject({ topic: "exports", shared: true });
  });

  it("is followed by the pages a change touched, the topics nothing covers, drift and validate", async () => {
    await folderIn(fixture.repoDir);
    await sharedLine();
    const touched = await knowledgeLine(roots, PROJECT, [`codebases/${REPO_KEY}/src/roles.ts`]);
    expect(touched?.pages.map((page) => page.page)).toEqual(["exports", "roles"].map((topic) => `codebases/${REPO_KEY}/docs/project/knowledge/${topic}.md`));
    await writeFile(join(fixture.repoDir, "docs", "project", "decisions", "2026-09-03-retention.md"), "# Retention\n");
    const lacks = await lackingTopics(roots, PROJECT, { files: [], since: "2026-09-01" });
    expect(lacks).toEqual([{ topic: "retention", from: [`codebases/${REPO_KEY}/docs/project/decisions/2026-09-03-retention.md`] }]);
    const drift = await knowledgeDrift(roots, PROJECT);
    expect(drift.pages.map((page) => [page.topic, page.shared ?? page.own])).toEqual([["exports", true], ["roles", true], ["stack", true]]);
    // A link counts once git keeps what it leads to. This fixture's page links a decision the repository never had, and has a page of the same name in the workspace. Its hand-written pages carry no fingerprint.
    git(fixture.repoDir, ["add", "--", "docs"]);
    expect((await checkKnowledge(roots, PROJECT)).map(({ rule, identifier }) => [rule, identifier])).toEqual([
      ["knowledge-stamp-invalid", REPO_KEY],
      ["knowledge-stamp-invalid", REPO_KEY],
      ["knowledge-record-missing", expect.stringContaining("../decisions/2026-09-01-single-role.md")],
      ["knowledge-two-places", "roles.md"],
    ]);
  });

  it("gives a decision of both places once, from the repository", async () => {
    await folderIn(fixture.repoDir);
    await sharedLine();
    await writeFile(join(fixture.projectsDir, PROJECT, "decisions", "2026-09-02-exports.md"), "# Mine\n");
    await writeFile(join(fixture.projectsDir, PROJECT, "decisions", "2026-09-01-single-role.md"), "# One role\n");
    const found = await decisionsOf(await placeOf(roots, PROJECT));
    expect([...found]).toEqual([
      ["2026-09-01-single-role.md", join(fixture.projectsDir, PROJECT, "decisions")],
      ["2026-09-02-exports.md", join(fixture.repoDir, "docs", "project", "decisions")],
    ]);
  });

  it("with no folder in the repository, or no clone, gives the workspace's part and says so", async () => {
    await sharedLine();
    let places = await readPlaces(roots, PROJECT);
    expect(places.note).toContain("has no docs/project/");
    expect(await topics()).toEqual([["roles", "own"], ["stack", "own"]]);
    expect((await searchKnowledge(roots, { query: "roles", project: PROJECT })).notes).toEqual([places.note]);
    expect((await knowledgeDrift(roots, PROJECT)).notes).toEqual([places.note]);
    expect(await checkKnowledge(roots, PROJECT)).toEqual([]);

    await line("**Shared pages**: demo/demo-web");
    places = await readPlaces(roots, PROJECT);
    expect(places.note).toContain("codebases/demo/demo-web is not cloned");
    expect(places.shared).toMatchObject({ cloned: false });
    expect(await checkKnowledge(roots, PROJECT)).toEqual([expect.objectContaining({ rule: "knowledge-repository-missing", identifier: "demo/demo-web" })]);
  });

  it("includes a project whose pages are all shared in a search over every project", async () => {
    await folderIn(fixture.repoDir);
    await sharedLine();
    await rm(join(fixture.projectsDir, PROJECT, "knowledge"), { recursive: true });
    expect((await searchKnowledge(roots, { query: "export" })).hits[0]).toMatchObject({ project: PROJECT, topic: "exports" });
  });

  it.each([
    ["two lines", [`**Shared pages**: ${REPO_KEY}`, `**Shared pages**: ${REPO_KEY}`], "has 2 lines"],
    ["an empty one", ["**Shared pages**:"], "empty line"],
    ["a name that climbs out", ["**Shared pages**: ../outside"], "no folder under codebases/"],
    ["a name that climbs out from inside", ["**Shared pages**: demo/../../outside"], "no folder under codebases/"],
    ["an absolute name", ["**Shared pages**: /etc"], "no folder under codebases/"],
    ["the codebases folder itself", ["**Shared pages**: ."], "no folder under codebases/"],
  ])("with %s is a fault every command says", async (_name, lines, said) => {
    await line(...lines);
    for (const reading of [
      () => readPlaces(roots, PROJECT),
      () => searchKnowledge(roots, { query: "roles", project: PROJECT }),
      () => knowledgeDrift(roots, PROJECT),
      () => knowledgeLine(roots, PROJECT, ["src/roles.ts"]),
      () => lackingTopics(roots, PROJECT),
    ]) await expect(reading()).rejects.toThrow(said);
    expect(await checkKnowledge(roots, PROJECT)).toEqual([expect.objectContaining({ rule: "knowledge-shared-place", message: expect.stringContaining(said) })]);
    const all = await searchKnowledge(roots, { query: "roles" });
    expect(all.hits).toEqual([]);
    expect(all.notes?.[0]).toContain(said);
  });

  it("is not read from a code block or a comment", async () => {
    await line("```", `**Shared pages**: ${REPO_KEY}`, "```", "<!--", "**Shared pages**: other", "-->");
    expect((await placeOf(roots, PROJECT)).shared).toBeNull();
  });
});

describe("the copy", () => {
  beforeEach(async () => {
    await folderIn(fixture.repoDir);
    await sharedLine();
  });

  it("may be a worktree of the repository or the clone itself, and is read in place of the clone", async () => {
    const copy = await worktree("feature");
    await mkdir(join(copy, "docs", "project", "knowledge"), { recursive: true });
    await writeFile(join(copy, "docs", "project", "knowledge", "branch.md"), renderPage({ topic: "branch", title: "Only here" }));
    expect((await topics(copy)).map(([topic]) => topic)).toContain("branch");
    expect((await topics()).map(([topic]) => topic)).not.toContain("branch");
    expect((await topics(`codebases/demo/.worktrees/feature`)).map(([topic]) => topic)).toContain("branch");
    expect((await placeOf(roots, PROJECT, fixture.repoDir)).shared?.root).toBe(fixture.repoDir);
  });

  it("is refused when it is another repository, a folder inside a copy, outside the install, or no line asks for one", async () => {
    const other = join(fixture.codebasesDir, "demo", "demo-web");
    await mkdir(other, { recursive: true });
    git(other, ["init", "-q", "-b", "main"]);
    await commitFiles(other, { "a.txt": "a\n" }, "First");
    await expect(placeOf(roots, PROJECT, other)).rejects.toThrow("is no working copy of codebases/demo/demo-api");
    await expect(placeOf(roots, PROJECT, join(await worktree("feature"), "src"))).rejects.toThrow("is not the top folder");
    const outside = await mkdtemp(join(tmpdir(), "outside-"));
    git(fixture.repoDir, ["worktree", "add", "-q", "-b", "away", join(outside, "copy")]);
    await expect(placeOf(roots, PROJECT, join(outside, "copy"))).rejects.toThrow("outside this install");
    await symlink(join(outside, "copy"), join(fixture.root, "linked"));
    await expect(placeOf(roots, PROJECT, "linked")).rejects.toThrow("outside this install");
    await rm(outside, { recursive: true, force: true });
    await expect(placeOf(roots, PROJECT, "nowhere")).rejects.toThrow("is not the top folder");
    await expect(placeOf(roots, PROJECT, "")).rejects.toThrow("copy is the path");
    await line("Nothing shared.");
    await expect(placeOf(roots, PROJECT, fixture.repoDir)).rejects.toThrow("has no shared pages");
  });
});

describe("a link among the shared files", () => {
  beforeEach(sharedLine);

  it.each([
    ["docs", ["docs"]],
    ["docs/project", ["docs", "project"]],
    ["the knowledge folder", ["docs", "project", "knowledge"]],
    ["the decisions folder", ["docs", "project", "decisions"]],
    ["a page", ["docs", "project", "knowledge", "roles.md"]],
    ["the index", ["docs", "project", "knowledge", "INDEX.md"]],
    ["a decision", ["docs", "project", "decisions", "2026-09-02-exports.md"]],
  ])("in place of %s is refused and named", async (_name, parts) => {
    await folderIn(fixture.repoDir);
    const at = join(fixture.repoDir, ...parts);
    await rename(at, join(fixture.root, "moved"));
    await symlink(join(fixture.root, "moved"), at);
    await expect(readPlaces(roots, PROJECT)).rejects.toThrow(`codebases/${REPO_KEY}/${parts.join("/")} is`);
  });

  it("as the first page is refused too", async () => {
    await folderIn(fixture.repoDir);
    await symlink(join(fixture.root, "nothing"), join(fixture.repoDir, "docs", "project", "README.md"));
    await expect(readPlaces(roots, PROJECT)).rejects.toThrow("docs/project/README.md is");
  });
});

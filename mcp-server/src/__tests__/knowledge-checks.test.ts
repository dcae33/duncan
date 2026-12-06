import { existsSync } from "node:fs";
import { mkdir, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PROJECT,
  REPO_KEY,
  commitFiles,
  git,
  makeKnowledgeFixture,
  renderPage,
  rolesPage,
  writeKnowledgeFile,
  type KnowledgeFixture,
} from "./helpers/knowledge-fixture";

let fx: KnowledgeFixture;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: fx.root,
      domain: "it",
      projectsDir: fx.projectsDir,
      codebasesDir: fx.codebasesDir,
    };
  },
}));

import { checkKnowledge } from "../knowledge/checks";
import { knowledgeDrift } from "../knowledge/drift";
import { rootsFromProjectsDir } from "../knowledge/layout";
import { runDetect, runInvariants } from "../validation/invariants";

beforeEach(async () => {
  fx = await makeKnowledgeFixture({ git: true });
});
afterEach(async () => {
  await fx.cleanup();
});

const check = () => checkKnowledge(rootsFromProjectsDir(fx.projectsDir), PROJECT);
const pageArtifact = (topic: string): string => `domains/it/projects/${PROJECT}/knowledge/${topic}.md`;
const rules = async () => (await check()).map((violation) => violation.rule);

describe("the knowledge checks", () => {
  it("are silent on a valid knowledge base", async () => {
    expect(await check()).toEqual([]);
  });

  it("are silent on a project without knowledge/", async () => {
    await mkdir(join(fx.projectsDir, "plain"), { recursive: true });
    expect(await checkKnowledge(rootsFromProjectsDir(fx.projectsDir), "plain")).toEqual([]);
  });

  it("ignore the template", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "_template.md", "not a page at all\n");
    expect(await check()).toEqual([]);
  });

  it("name a page missing a section, once, with the heading", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage(fx.stampCommit, { omit: ["Common confusions"] })));
    expect(await check()).toEqual([
      expect.objectContaining({
        rule: "knowledge-section-missing",
        artifact: pageArtifact("roles"),
        identifier: "Common confusions",
      }),
    ]);
  });

  it("name an index bullet without a page", async () => {
    await unlink(join(fx.projectsDir, PROJECT, "knowledge", "stack.md"));
    expect(await check()).toEqual([
      expect.objectContaining({
        rule: "knowledge-index-entry-without-page",
        artifact: `domains/it/projects/${PROJECT}/knowledge/INDEX.md`,
        identifier: "stack",
      }),
    ]);
  });

  it("name a page the index does not list", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "lifecycle.md", renderPage({ topic: "lifecycle", title: "Lifecycle" }));
    expect(await check()).toEqual([
      expect.objectContaining({ rule: "knowledge-page-not-indexed", artifact: pageArtifact("lifecycle"), identifier: "lifecycle" }),
    ]);
  });

  it("name pages without an index once", async () => {
    await unlink(join(fx.projectsDir, PROJECT, "knowledge", "INDEX.md"));
    expect(await rules()).toEqual(["knowledge-index-missing"]);
  });

  it("name a source path that does not exist, as repository:path", async () => {
    await unlink(join(fx.repoDir, "src", "roles.ts"));
    expect(await check()).toEqual([
      expect.objectContaining({ rule: "knowledge-source-missing", identifier: `${REPO_KEY}:src/roles.ts` }),
    ]);
  });

  it("name a directory source that is a file", async () => {
    await rm(join(fx.repoDir, "src", "auth"), { recursive: true });
    await writeFile(join(fx.repoDir, "src", "auth"), "a file now", "utf-8");
    expect(await check()).toEqual([
      expect.objectContaining({ rule: "knowledge-source-missing", identifier: `${REPO_KEY}:src/auth/` }),
    ]);
  });

  it("name a missing repository once per page and repository, without checking its paths", async () => {
    await rm(join(fx.repoDir, ".git"), { recursive: true, force: true });
    expect(await check()).toEqual([
      expect.objectContaining({ rule: "knowledge-repository-missing", artifact: pageArtifact("roles"), identifier: REPO_KEY }),
    ]);
    await rm(fx.codebasesDir, { recursive: true, force: true });
    expect(await rules()).toEqual(["knowledge-repository-missing"]);
  });

  it("name a malformed stamp", async () => {
    const page = rolesPage("zzz", { verified: { [REPO_KEY]: { date: "2026-10-01", commit: "zzz" } } });
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(page));
    expect(await check()).toEqual([
      expect.objectContaining({ rule: "knowledge-stamp-invalid", artifact: pageArtifact("roles"), identifier: REPO_KEY }),
    ]);
  });

  it("name an unparseable frontmatter and a topic that does not match", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "stack.md", "---\ntopic: [\n---\n\n## Current truth\n");
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage(fx.stampCommit, { topic: "permissions" })));
    const found = await check();
    expect(found.filter((violation) => violation.rule === "knowledge-frontmatter-invalid").map((violation) => violation.artifact)).toEqual([
      pageArtifact("roles"),
      pageArtifact("stack"),
    ]);
  });
});

describe("the source check off the default branch", () => {
  const sources = ["src/roles.ts", "src/auth/", "src/new.ts"];
  const sourceRules = async () => (await check()).filter((violation) => violation.rule === "knowledge-source-missing");

  /** main gains src/new.ts after feature branched; the roles page lists it and is stamped at main's tip. */
  async function branchBehindMain(): Promise<string> {
    git(fx.repoDir, ["branch", "feature"]);
    const mainTip = await commitFiles(fx.repoDir, { "src/new.ts": "export const fresh = true;\n" }, "Add new");
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage(mainTip, { sources: { [REPO_KEY]: sources } })));
    return mainTip;
  }

  it("skips the paths of a working tree on a feature branch, and drift agrees the page is fresh", async () => {
    await branchBehindMain();
    git(fx.repoDir, ["checkout", "-q", "feature"]);
    expect(existsSync(join(fx.repoDir, "src", "new.ts"))).toBe(false);
    expect(await check()).toEqual([]);
    const roles = (await knowledgeDrift(rootsFromProjectsDir(fx.projectsDir), PROJECT)).pages.find((page) => page.topic === "roles")!;
    expect(roles.status).toBe("fresh");
  });

  it("skips the paths of a detached HEAD, and still names a missing repository", async () => {
    await branchBehindMain();
    git(fx.repoDir, ["checkout", "-q", "--detach", fx.stampCommit]);
    expect(await check()).toEqual([]);
    await rm(join(fx.repoDir, ".git"), { recursive: true, force: true });
    expect(await rules()).toEqual(["knowledge-repository-missing"]);
  });

  it("reads the default branch from packed refs", async () => {
    await branchBehindMain();
    git(fx.repoDir, ["checkout", "-q", "feature"]);
    git(fx.repoDir, ["pack-refs", "--all"]);
    expect(await check()).toEqual([]);
    git(fx.repoDir, ["checkout", "-q", "main"]);
    await unlink(join(fx.repoDir, "src", "new.ts"));
    expect(await sourceRules()).toEqual([expect.objectContaining({ identifier: `${REPO_KEY}:src/new.ts` })]);
  });

  it("takes the branch origin/HEAD points to as the default, as drift does", async () => {
    git(fx.repoDir, ["update-ref", "refs/remotes/origin/trunk", fx.stampCommit]);
    git(fx.repoDir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    await unlink(join(fx.repoDir, "src", "roles.ts"));
    expect(await check()).toEqual([]);
    git(fx.repoDir, ["checkout", "-q", "-b", "trunk"]);
    expect(await sourceRules()).toEqual([expect.objectContaining({ identifier: `${REPO_KEY}:src/roles.ts` })]);
  });

  it("follows a linked worktree's .git file to its HEAD and its common refs", async () => {
    const key = "demo/demo-api-wt";
    const worktree = join(fx.codebasesDir, key);
    await writeKnowledgeFile(
      fx.projectsDir,
      PROJECT,
      "roles.md",
      renderPage(rolesPage(fx.stampCommit, { sources: { [key]: ["src/roles.ts"] }, verified: { [key]: { date: "2026-10-01", commit: fx.stampCommit } } })),
    );
    git(fx.repoDir, ["checkout", "-q", "-b", "feature"]);
    git(fx.repoDir, ["worktree", "add", "-q", worktree, "main"]);
    await unlink(join(worktree, "src", "roles.ts"));
    expect(await sourceRules()).toEqual([expect.objectContaining({ identifier: `${key}:src/roles.ts` })]);

    git(worktree, ["checkout", "-q", "-b", "wt-feature"]);
    expect(await check()).toEqual([]);
  });
});

describe("validate reports the knowledge checks", () => {
  beforeEach(async () => {
    await unlink(join(fx.repoDir, "src", "roles.ts"));
  });

  it("from the detect run, on the default tree and on a supplied one, never exempted", async () => {
    for (const result of [await runDetect(PROJECT), await runDetect(PROJECT, { projectsDir: fx.projectsDir })]) {
      expect(result.violations.map((violation) => violation.rule)).toContain("knowledge-source-missing");
      expect(result.exempted).toEqual([]);
    }
  });

  it("from the invariants run", async () => {
    expect((await runInvariants(PROJECT)).map((violation) => violation.rule)).toContain("knowledge-source-missing");
  });
});

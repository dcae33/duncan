// drift -> layout -> page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DRIFT_COMMIT_CAP, knowledgeDrift } from "../knowledge/drift";
import { rootsFromProjectsDir, type KnowledgeRoots } from "../knowledge/layout";
import {
  PROJECT,
  REPO_KEY,
  commitFiles,
  git,
  makeKnowledgeFixture,
  renderPage,
  rolesPage,
  runCli,
  writeKnowledgeFile,
  type KnowledgeFixture,
} from "./helpers/knowledge-fixture";

let fx: KnowledgeFixture;
let roots: KnowledgeRoots;

beforeEach(async () => {
  fx = await makeKnowledgeFixture({ git: true });
  roots = rootsFromProjectsDir(fx.projectsDir);
});
afterEach(async () => {
  await fx.cleanup();
});

const drift = () => knowledgeDrift(roots, PROJECT);
const pageOf = async (topic: string) => (await drift()).pages.find((page) => page.topic === topic)!;

async function treeDigest(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (at: string): Promise<void> => {
    for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(at, entry.name);
      hash.update(path);
      if (entry.isDirectory()) await walk(path);
      else hash.update(await readFile(path));
    }
  };
  await walk(dir);
  return hash.digest("hex");
}

describe("knowledge-drift", () => {
  it("leaves a page stamped at head fresh and a page without sources untracked", async () => {
    const report = await drift();
    expect(report.project).toBe(PROJECT);
    expect(report.pages).toEqual([
      {
        topic: "roles",
        page: `domains/it/projects/${PROJECT}/knowledge/roles.md`,
        status: "fresh",
        repositories: [{ repository: REPO_KEY, verifiedCommit: fx.stampCommit, ref: "main", head: fx.stampCommit, status: "fresh" }],
      },
      { topic: "stack", page: `domains/it/projects/${PROJECT}/knowledge/stack.md`, status: "untracked", repositories: [] },
    ]);
    expect(report.summary).toEqual({ fresh: 1, stale: 0, untracked: 1, unverifiable: 0 });
  });

  it("marks a page stale naming the commit and file that changed a path it lists", async () => {
    const sha = await commitFiles(fx.repoDir, { "src/roles.ts": "export const ROLE_TABLE = ['admin'];\n" }, "Drop the member role");
    const roles = await pageOf("roles");
    expect(roles.status).toBe("stale");
    expect(roles.repositories[0]).toMatchObject({ status: "stale", head: sha, commitCount: 1 });
    expect(roles.repositories[0].commits).toEqual([
      { sha, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), subject: "Drop the member role", files: ["src/roles.ts"] },
    ]);
  });

  it("leaves the page fresh after a commit to an unrelated file", async () => {
    await commitFiles(fx.repoDir, { "README.md": "# demo-api, renamed\n" }, "Docs");
    expect((await pageOf("roles")).status).toBe("fresh");
  });

  it("catches a change under a directory source, naming only the paths among the page's", async () => {
    const sha = await commitFiles(
      fx.repoDir,
      { "src/auth/guard.ts": "export const guard = () => false;\n", "README.md": "# touched too\n" },
      "Tighten the guard",
    );
    const repository = (await pageOf("roles")).repositories[0];
    expect(repository.status).toBe("stale");
    expect(repository.commits).toEqual([expect.objectContaining({ sha, files: ["src/auth/guard.ts"] })]);
  });

  it("caps the commits listed per repository and gives the total", async () => {
    for (let n = 0; n < DRIFT_COMMIT_CAP + 2; n += 1) {
      await commitFiles(fx.repoDir, { "src/roles.ts": `export const N = ${n};\n` }, `Change ${n}`);
    }
    const repository = (await pageOf("roles")).repositories[0];
    expect(repository.commits).toHaveLength(DRIFT_COMMIT_CAP);
    expect(repository.commitCount).toBe(DRIFT_COMMIT_CAP + 2);
    expect(repository.commits![0].subject).toBe(`Change ${DRIFT_COMMIT_CAP + 1}`);
  });

  it("marks a page stale when a source is deleted on the default branch, naming it", async () => {
    git(fx.repoDir, ["rm", "-q", "src/roles.ts"]);
    git(fx.repoDir, ["commit", "-q", "-m", "Remove roles"]);
    const repository = (await pageOf("roles")).repositories[0];
    expect(repository).toMatchObject({ status: "stale", missingSources: ["src/roles.ts"], commitCount: 1 });
  });

  it("marks a page stale when a directory source is a file on the default branch", async () => {
    git(fx.repoDir, ["rm", "-q", "-r", "src/auth"]);
    const sha = await commitFiles(fx.repoDir, { "src/auth": "a file now\n" }, "Flatten auth");
    const roles = await pageOf("roles");
    expect(roles.status).toBe("stale");
    expect(roles.repositories[0]).toMatchObject({ head: sha, missingSources: ["src/auth/"] });
  });

  it("marks a page stamped at the tip stale when it lists a path the tip does not hold", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage(fx.stampCommit, { sources: { [REPO_KEY]: ["src/roles.ts", "src/gone.ts"] } })));
    const roles = await pageOf("roles");
    expect(roles.status).toBe("stale");
    expect(roles.repositories[0]).toEqual({
      repository: REPO_KEY,
      verifiedCommit: fx.stampCommit,
      ref: "main",
      head: fx.stampCommit,
      status: "stale",
      missingSources: ["src/gone.ts"],
    });
  });

  it("checks the paths at the default branch, not the checked-out one", async () => {
    git(fx.repoDir, ["checkout", "-q", "-b", "feature"]);
    git(fx.repoDir, ["rm", "-q", "src/roles.ts"]);
    git(fx.repoDir, ["commit", "-q", "-m", "Feature drops roles"]);
    expect((await pageOf("roles")).status).toBe("fresh");
  });

  it("keeps an unmeasurable stamp's reason and still marks a page with a missing source stale", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage("deadbeef00", { sources: { [REPO_KEY]: ["src/gone.ts"] } })));
    const roles = await pageOf("roles");
    expect(roles.status).toBe("stale");
    expect(roles.repositories[0]).toMatchObject({ status: "unknown-commit", missingSources: ["src/gone.ts"] });
  });

  it("reports a repository key that names a plain directory as unverifiable, not thrown", async () => {
    const plainKey = `${REPO_KEY}/src`;
    await writeKnowledgeFile(
      fx.projectsDir,
      PROJECT,
      "roles.md",
      renderPage(rolesPage(fx.stampCommit, {
        sources: { [plainKey]: ["roles.ts"] },
        verified: { [plainKey]: { date: "2026-10-01", commit: fx.stampCommit } },
      })),
    );
    const roles = await pageOf("roles");
    expect(roles.status).toBe("unverifiable");
    expect(roles.repositories[0]).toMatchObject({ repository: plainKey, status: "missing-repository", head: null });
  });

  it("reports a repository that is not there at all as unverifiable", async () => {
    await writeKnowledgeFile(
      fx.projectsDir,
      PROJECT,
      "roles.md",
      renderPage(rolesPage(fx.stampCommit, {
        sources: { "absent/repo": ["src/x.ts"] },
        verified: { "absent/repo": { date: "2026-10-01", commit: fx.stampCommit } },
      })),
    );
    expect((await pageOf("roles")).repositories[0].status).toBe("missing-repository");
  });

  it("reports a stamp whose sha does not exist as an unknown commit, the page unverifiable", async () => {
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage("deadbeef00")));
    const report = await drift();
    expect(report.pages[0]).toMatchObject({ status: "unverifiable", repositories: [expect.objectContaining({ status: "unknown-commit", verifiedCommit: "deadbeef00" })] });
    expect(report.pages[0].repositories[0].reason).toContain("deadbeef00");
    expect(report.summary).toEqual({ fresh: 0, stale: 0, untracked: 1, unverifiable: 1 });
  });

  it("measures against the default branch, not the checked-out feature branch", async () => {
    git(fx.repoDir, ["checkout", "-q", "-b", "feature"]);
    const featureHead = await commitFiles(fx.repoDir, { "src/roles.ts": "export const ROLE_TABLE = [];\n" }, "Feature work");
    const roles = await pageOf("roles");
    expect(roles.status).toBe("fresh");
    expect(roles.repositories[0]).toMatchObject({ ref: "main", head: fx.stampCommit, status: "fresh" });

    // A stamp at the feature branch's head is not on main, so it cannot be measured.
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage(featureHead)));
    const restamped = (await pageOf("roles")).repositories[0];
    expect(restamped).toMatchObject({ status: "unknown-commit", ref: "main" });
    expect(restamped.reason).toContain("not on main");
  });

  it("reports a stamp on a sibling branch as an unknown commit with a reason", async () => {
    git(fx.repoDir, ["checkout", "-q", "-b", "sibling"]);
    const sibling = await commitFiles(fx.repoDir, { "src/roles.ts": "sibling\n" }, "Sibling work");
    git(fx.repoDir, ["checkout", "-q", "main"]);
    await commitFiles(fx.repoDir, { "README.md": "# main moved on\n" }, "Main work");
    await writeKnowledgeFile(fx.projectsDir, PROJECT, "roles.md", renderPage(rolesPage(sibling)));
    const roles = await pageOf("roles");
    expect(roles.status).toBe("unverifiable");
    expect(roles.repositories[0]).toMatchObject({ verifiedCommit: sibling, status: "unknown-commit" });
    expect(roles.repositories[0].reason).toBe(`The stamped commit ${sibling} is not on main; restamp at main.`);
  });

  it("prefers the branch origin/HEAD points to, and names it", async () => {
    git(fx.repoDir, ["update-ref", "refs/remotes/origin/trunk", fx.stampCommit]);
    git(fx.repoDir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    await commitFiles(fx.repoDir, { "src/roles.ts": "local only\n" }, "Local main moved");
    const repository = (await pageOf("roles")).repositories[0];
    expect(repository).toMatchObject({ ref: "origin/trunk", head: fx.stampCommit, status: "fresh" });
  });

  it("lists the merged branch's commits, not an empty merge, and reads quoted file names as written", async () => {
    const odd = 'src/auth/we"ird\tname.ts';
    git(fx.repoDir, ["checkout", "-q", "-b", "side"]);
    const side = await commitFiles(fx.repoDir, { [odd]: "x\n" }, "Odd file");
    git(fx.repoDir, ["checkout", "-q", "main"]);
    await commitFiles(fx.repoDir, { "README.md": "# unrelated\n" }, "Unrelated");
    git(fx.repoDir, ["merge", "-q", "--no-ff", "-m", "Merge side", "side"]);
    const repository = (await pageOf("roles")).repositories[0];
    expect(repository.status).toBe("stale");
    expect(repository.commits).toEqual([expect.objectContaining({ sha: side, subject: "Odd file", files: [odd] })]);
  });

  it("lists a merge that changed a path relative to both parents with the files it brought onto the branch", async () => {
    git(fx.repoDir, ["checkout", "-q", "-b", "side"]);
    await commitFiles(fx.repoDir, { "src/roles.ts": "side\n" }, "Side roles");
    git(fx.repoDir, ["checkout", "-q", "main"]);
    await commitFiles(fx.repoDir, { "src/auth/guard.ts": "main\n" }, "Main guard");
    git(fx.repoDir, ["merge", "-q", "--no-ff", "-m", "Merge side", "side"]);
    await commitFiles(fx.repoDir, { "src/roles.ts": "resolved\n" }, "Follow-up");
    const repository = (await pageOf("roles")).repositories[0];
    expect(repository.commits!.map((commit) => commit.subject)).toEqual(["Follow-up", "Merge side", "Main guard", "Side roles"]);
    expect(repository.commits!.find((commit) => commit.subject === "Merge side")!.files).toEqual(["src/roles.ts"]);
  });

  it("writes nothing: the tree is byte-identical after a run", async () => {
    await commitFiles(fx.repoDir, { "src/roles.ts": "changed\n" }, "Change");
    const before = await treeDigest(fx.root);
    await drift();
    expect(await treeDigest(fx.root)).toBe(before);
  });

  it("refuses a missing project, and reads a project without knowledge/ as no pages", async () => {
    await expect(knowledgeDrift(roots, "nope")).rejects.toThrow('Project "nope" not found');
    await mkdir(join(fx.projectsDir, "plain"), { recursive: true });
    expect(await knowledgeDrift(roots, "plain")).toEqual({
      project: "plain",
      pages: [],
      summary: { fresh: 0, stale: 0, untracked: 0, unverifiable: 0 },
    });
  });

  it("keeps a GIT_DIR from the caller's environment from pointing git elsewhere", async () => {
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = join(fx.root, "no-such-repo.git");
    try {
      expect((await pageOf("roles")).status).toBe("fresh");
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  });

  it("never reaches a model or a shell", () => {
    for (const file of ["drift.ts", "git.ts"]) {
      const source = readFileSync(join(__dirname, "..", "knowledge", file), "utf-8");
      for (const forbidden of ["fetch(", "https://", "anthropic", "openai", "shell: true", "execSync", "exec("]) {
        expect(source).not.toContain(forbidden);
      }
    }
  });
});

describe("knowledge-drift in the CLI", () => {
  it("exits 0 with a stale page and 1 only for a missing project", async () => {
    await commitFiles(fx.repoDir, { "src/roles.ts": "changed\n" }, "Change");
    const stale = runCli(fx.root, "knowledge-drift", { project: PROJECT });
    expect(stale.status).toBe(0);
    expect(JSON.parse(stale.stdout).summary.stale).toBe(1);

    const missing = runCli(fx.root, "knowledge-drift", { project: "nope" });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Project \\"nope\\" not found');
  });
});

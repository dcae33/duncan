import { commitsTouching, defaultBranch, isAncestor, isRepositoryTopLevel, pathsMissingAt, resolveCommit, type DefaultBranch, type PathCommit } from "./git.js";
import { projectExists, readKnowledgeBase, repoRelative, repositoryDir, type KnowledgeRoots } from "./layout.js";

/**
 * Knowledge drift: which pages describe code that changed after the commit they were verified
 * against. The steward's work queue, found from committed git history alone, with no model.
 *
 * Each repository is measured at its default branch (see defaultBranch), never at whatever is
 * checked out, so a feature branch in a clone does not move a page's status. A page is stale when
 * any of its repositories has commits since its stamp that touched the page's paths, or lacks one of
 * them at that branch's tip: a source that moved needs the page maintained whatever its stamp says.
 * A page stamped at the tip with every path present is fresh without walking history. Otherwise a
 * repository that is missing, or a stamp that resolves to no commit or to one the default branch
 * does not contain, makes the page unverifiable rather than failing the run. Uncommitted
 * working-tree edits are out of scope: the stamp names a commit, so only commits can move past it.
 * Reads git only and writes nothing.
 */

export const DRIFT_COMMIT_CAP = 10;

export type RepositoryDriftStatus = "fresh" | "stale" | "missing-repository" | "unknown-commit";
export type PageDriftStatus = "fresh" | "stale" | "untracked" | "unverifiable";

export interface RepositoryDrift {
  repository: string;
  /** The commit as stamped, or null when the page carries no stamp for this repository. */
  verifiedCommit: string | null;
  /** The default branch drift measured against (origin/main, main, master or HEAD), or null when unread. */
  ref: string | null;
  /** That branch's tip commit, or null when it could not be read. */
  head: string | null;
  status: RepositoryDriftStatus;
  /** missing-repository and unknown-commit only: why the repository could not be measured. */
  reason?: string;
  /** Stale only: the newest commits that touched the page's paths, at most DRIFT_COMMIT_CAP. */
  commits?: PathCommit[];
  /** Stale only: how many commits touched them in all. */
  commitCount?: number;
  /** The page's paths the default branch's tip does not hold (a directory source as a directory); any makes the page stale. */
  missingSources?: string[];
}

export interface PageDrift {
  topic: string;
  /** Repo-relative page path. */
  page: string;
  status: PageDriftStatus;
  repositories: RepositoryDrift[];
}

export interface DriftReport {
  project: string;
  pages: PageDrift[];
  summary: Record<PageDriftStatus, number>;
}

export class DriftError extends Error {}

function pageStatus(repositories: RepositoryDrift[]): PageDriftStatus {
  if (repositories.length === 0) return "untracked";
  if (repositories.some((entry) => entry.status === "stale" || entry.missingSources !== undefined)) return "stale";
  if (repositories.some((entry) => entry.status !== "fresh")) return "unverifiable";
  return "fresh";
}

export async function knowledgeDrift(roots: KnowledgeRoots, project: string): Promise<DriftReport> {
  if (!(await projectExists(roots.projectsDir, project))) throw new DriftError(`Project "${project}" not found`);

  const { pages } = await readKnowledgeBase(roots.projectsDir, project);
  // Default branches are read once per repository per run, however many pages name it.
  const branches = new Map<string, Promise<DefaultBranch | null>>();
  const branchOf = (repository: string, dir: string): Promise<DefaultBranch | null> => {
    if (!branches.has(repository)) {
      branches.set(repository, isRepositoryTopLevel(dir).then((top) => (top ? defaultBranch(dir) : null)));
    }
    return branches.get(repository)!;
  };

  const report: DriftReport = {
    project,
    pages: [],
    summary: { fresh: 0, stale: 0, untracked: 0, unverifiable: 0 },
  };
  for (const { file, stem, page } of pages) {
    const repositories: RepositoryDrift[] = [];
    for (const [repository, paths] of Object.entries(page.sources)) {
      const verifiedCommit = page.verified[repository]?.commit ?? null;
      const dir = repositoryDir(roots.codebasesDir, repository);
      const branch = dir === null ? null : await branchOf(repository, dir);
      const entry: RepositoryDrift = { repository, verifiedCommit, ref: branch?.ref ?? null, head: branch?.sha ?? null, status: "fresh" };
      repositories.push(entry);
      const unmeasured = (status: "missing-repository" | "unknown-commit", reason: string): void => {
        entry.status = status;
        entry.reason = reason;
      };

      if (dir === null || branch === null) {
        unmeasured("missing-repository", `codebases/${repository} is not the top level of a git repository with a commit.`);
        continue;
      }
      const missingSources = await pathsMissingAt(dir, branch.sha, paths);
      if (missingSources.length > 0) {
        entry.status = "stale";
        entry.missingSources = missingSources;
      }
      if (verifiedCommit === null) {
        unmeasured("unknown-commit", "The page carries no verification stamp for this repository.");
        continue;
      }
      const verified = await resolveCommit(dir, verifiedCommit);
      if (verified === null) {
        unmeasured("unknown-commit", `The stamped commit ${verifiedCommit} is not in this repository.`);
        continue;
      }
      if (verified === branch.sha) continue;
      if (!(await isAncestor(dir, verified, branch.sha))) {
        unmeasured("unknown-commit", `The stamped commit ${verifiedCommit} is not on ${branch.ref}; restamp at ${branch.ref}.`);
        continue;
      }

      const commits = await commitsTouching(dir, verified, branch.sha, paths);
      if (commits === null) {
        unmeasured("unknown-commit", `git log from ${verifiedCommit} to ${branch.ref} failed.`);
      } else if (commits.length > 0) {
        entry.status = "stale";
        entry.commits = commits.slice(0, DRIFT_COMMIT_CAP);
        entry.commitCount = commits.length;
      }
    }
    const status = pageStatus(repositories);
    report.summary[status] += 1;
    report.pages.push({ topic: stem, page: repoRelative(roots, file), status, repositories });
  }
  return report;
}

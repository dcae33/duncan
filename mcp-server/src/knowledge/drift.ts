import { commitsTouching, defaultBranch, isAncestor, isRepositoryTopLevel, pathsMissingAt, resolveCommit, type DefaultBranch, type PathCommit } from "./git.js";
import { copyView, judgeSources, pageAfterMerge, stepsSince, type CopyView } from "./checked.js";
import { fingerprintFault } from "./page.js";
import { KNOWLEDGE_DIR, projectExists, repoRelative, repositoryDir, type KnowledgeRoots } from "./layout.js";
import { SHARED_FOLDER, isOtherNameOf, pagesOf, readPlaces, repositoryName } from "./place.js";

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
 * working-tree edits move no status: the stamp names a commit, so only commits can move past it.
 *
 * In the repository it lies in, a shared page is judged by the fingerprint of its sources and by no
 * commit (see checked.ts); the commit only bounds the search for the steps that are named.
 *
 * Reads git only. With a working copy it leaves the objects of the copy's files in git's store, and
 * touches neither the index nor a branch.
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
  /** A shared page in its own repository alone: the sources that are not as the page has them. */
  changedSources?: string[];
  /** With a working copy: those of changedSources that the copy itself changed since what it has in common with the default branch. */
  changedInCopy?: string[];
}

export interface PageDrift {
  topic: string;
  /** Repo-relative page path. */
  page: string;
  status: PageDriftStatus;
  /** For a project with shared pages alone: where the page stands. */
  shared?: true;
  own?: true;
  repositories: RepositoryDrift[];
}

export interface DriftReport {
  project: string;
  pages: PageDrift[];
  summary: Record<PageDriftStatus, number>;
  /** Said where the shared part of the project is not here. */
  notes?: string[];
}

export class DriftError extends Error {}

function pageStatus(repositories: RepositoryDrift[]): PageDriftStatus {
  if (repositories.length === 0) return "untracked";
  if (repositories.some((entry) => entry.status === "stale" || entry.missingSources !== undefined)) return "stale";
  if (repositories.some((entry) => entry.status !== "fresh")) return "unverifiable";
  return "fresh";
}

/** `only` reckons the shared pages of those topics and no others. */
export async function knowledgeDrift(roots: KnowledgeRoots, project: string, copy?: unknown, only?: ReadonlySet<string>): Promise<DriftReport> {
  if (!(await projectExists(roots.projectsDir, project))) throw new DriftError(`Project "${project}" not found`);

  const places = await readPlaces(roots, project, copy);
  const pages = pagesOf(places).filter(({ stem, place }) => only === undefined || (place === "shared" && only.has(stem)));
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
    ...(places.note === undefined ? {} : { notes: [places.note] }),
  };
  let view: Promise<CopyView | null> | undefined;
  const viewOf = (root: string, tip: string): Promise<CopyView | null> => (view ??= copyView(root, tip));

  for (const { file, stem, page: standing, place } of pages) {
    const pagePath = `${SHARED_FOLDER}/${KNOWLEDGE_DIR}/${stem}.md`;
    const shared = place === "shared" ? places.shared : null;
    let page = standing;
    if (shared?.copy !== undefined) {
      const branch = await branchOf(shared.repository, shared.clone);
      const seen = branch === null ? null : await viewOf(shared.root, branch.sha);
      if (seen !== null && branch !== null) page = (await pageAfterMerge(seen, branch.sha, pagePath, stem)) ?? standing;
    }
    const repositories: RepositoryDrift[] = [];
    for (const [repository, paths] of Object.entries(page.sources)) {
      const verifiedCommit = page.verified[repository]?.commit ?? null;
      // A shared page's repositories are compared and read by their one name, however the page spells them.
      const name = place === "shared" ? repositoryName(repository) : repository;
      const dir = repositoryDir(roots.codebasesDir, name);
      const branch = dir === null ? null : await branchOf(name, dir);
      const entry: RepositoryDrift = { repository, verifiedCommit, ref: branch?.ref ?? null, head: branch?.sha ?? null, status: "fresh" };
      repositories.push(entry);
      const unmeasured = (status: "missing-repository" | "unknown-commit", reason: string): void => {
        entry.status = status;
        entry.reason = reason;
      };

      if (place === "shared" && places.shared !== null && (await isOtherNameOf(roots.codebasesDir, name, places.shared))) {
        unmeasured("unknown-commit", `codebases/${name} is codebases/${places.shared.repository} under another name, so the page's stamp is not judged; name it ${places.shared.repository}.`);
        continue;
      }
      if (dir === null || branch === null) {
        unmeasured("missing-repository", `codebases/${repository} is not the top level of a git repository with a commit.`);
        continue;
      }
      // A shared page in the repository it lies in is judged by its fingerprint; every other pair by the stamp alone.
      const beside = place === "shared" && places.shared?.repository === name ? places.shared : null;
      const copy = beside?.copy === undefined ? undefined : await viewOf(beside.root, branch.sha);
      let missingSources = await pathsMissingAt(dir, branch.sha, paths);
      // What only the branch has is on its way there, not missing.
      if (beside !== null && missingSources.length > 0) missingSources = await pathsMissingAt(beside.root, copy?.tree ?? "HEAD", missingSources);
      if (missingSources.length > 0) {
        entry.status = "stale";
        entry.missingSources = missingSources;
      }
      if (verifiedCommit === null) {
        unmeasured("unknown-commit", "The page carries no verification stamp for this repository.");
        continue;
      }
      if (beside !== null) {
        const code = page.verified[repository]?.code;
        const fault = fingerprintFault(code, paths.length);
        if (fault !== undefined || copy === null) {
          unmeasured("unknown-commit", fault === undefined ? "git cannot give the names of the copy's files, or the copy has no commit in common with the default branch." : `The page ${fault}; propose it again.`);
          continue;
        }
        const judged = await judgeSources(dir, branch.sha, paths, code as string, copy);
        if ("unknown" in judged) {
          unmeasured("unknown-commit", judged.unknown);
          continue;
        }
        if (judged.changed.length === 0) continue;
        entry.status = "stale";
        entry.changedSources = judged.changed;
        if (judged.changedInCopy.length > 0) entry.changedInCopy = judged.changedInCopy;
        const stamped = await resolveCommit(dir, verifiedCommit);
        const steps = stamped !== null && (await isAncestor(dir, stamped, branch.sha)) ? await stepsSince(dir, stamped, branch.sha, paths, code as string, judged.changed) : [];
        if (steps.length > 0) {
          entry.commits = steps.slice(0, DRIFT_COMMIT_CAP);
          entry.commitCount = steps.length;
        }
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
    const where = place === undefined ? {} : place === "shared" ? { shared: true as const } : { own: true as const };
    report.pages.push({ topic: stem, page: repoRelative(roots, file), status, ...where, repositories });
  }
  return report;
}

const MOST_SOURCES = 3;

/** What an answer says of a shared page whose code has moved on, or of which that cannot be told; undefined for any other. */
function movedOf({ status, repositories }: PageDrift): string | undefined {
  if (status === "stale") {
    const sources = repositories.flatMap(({ repository, changedSources = [], missingSources = [], commits = [] }) =>
      [...new Set([...changedSources, ...missingSources, ...(changedSources.length + missingSources.length > 0 ? [] : commits.flatMap(({ files }) => files))])].map((source) => `${repository} ${source}`),
    );
    const day = repositories.flatMap(({ commits = [] }) => commits.map(({ date }) => date)).sort().at(-1);
    const more = sources.length > MOST_SOURCES ? ` and ${sources.length - MOST_SOURCES} more` : "";
    const changed = day === undefined ? "" : `; the newest step that changed ${sources.length === 1 ? "it" : "them"} is of ${day}`;
    return `The default branch has other code than this page was checked against, in ${sources.slice(0, MOST_SOURCES).join(", ")}${more}${changed}.`;
  }
  if (status !== "unverifiable") return undefined;
  return `It could not be told whether the code this page was checked against still stands: ${repositories.find((entry) => entry.status !== "fresh")?.reason}`;
}

/** For each of the shared pages named whose code may have moved on, the sentence an answer carries, by topic. */
export async function movedSentences(roots: KnowledgeRoots, project: string, topics: ReadonlySet<string>): Promise<Map<string, string>> {
  try {
    const { pages } = await knowledgeDrift(roots, project, undefined, topics);
    return new Map(pages.flatMap((page) => (movedOf(page) === undefined ? [] : [[page.topic, movedOf(page) as string]])));
  } catch (error) {
    const said = `It could not be told whether the code this page was checked against still stands: ${(error as Error).message}`;
    return new Map([...topics].map((topic) => [topic, said]));
  }
}

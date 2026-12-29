import { stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Violation } from "../validation/invariants.js";
import { connectionFindings, reachOf } from "./connections.js";
import { KNOWLEDGE_RULES, fingerprintFault } from "./page.js";
import {
  INDEX_FILE,
  KNOWLEDGE_DIR,
  isGitTopLevel,
  knowledgeDir,
  repoRelative,
  repositoryDir,
  type KnowledgeBase,
  type KnowledgeRoots,
} from "./layout.js";
import { PlaceFault, SHARED_FOLDER, leftOvers, readPlaces, type Places, repositoryName } from "./place.js";
import { sharedFindings } from "./shared-checks.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The knowledge checks validate runs: the structure of a project's knowledge base, and whether the
 * sources its pages name still exist in their repositories' working trees.
 *
 * A working tree is checked only when it is on the default branch drift measures against: a clone
 * on a feature branch or a detached HEAD may simply predate a path, and drift checks the paths at
 * the default branch's tip itself. When the checkout cannot be read, the tree is checked as before.
 *
 * A repository that is absent, or is a plain directory rather than its own git top level, is one
 * violation per page and repository, and its paths are not then checked one by one: a machine that
 * has not cloned the codebases gets a short report rather than one line per source.
 *
 * A project without knowledge/ produces nothing. Read-only. Without shared pages no process is
 * spawned; with them git is asked whether a given copy is one, and for the files it keeps, so that
 * validate stays on the eval runner's read-only allowlist.
 */

async function kindOf(path: string): Promise<"file" | "directory" | null> {
  try {
    return (await stat(path)).isDirectory() ? "directory" : "file";
  } catch {
    return null;
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return readInstallText(path).trim();
  } catch {
    return null;
  }
}

/** The git directory HEAD lives in and the common one holding the shared refs; they differ in a linked worktree. */
async function gitDirs(repoDir: string): Promise<{ gitDir: string; commonDir: string } | null> {
  const dotGit = join(repoDir, ".git");
  let gitDir = dotGit;
  if ((await kindOf(dotGit)) === "file") {
    const pointer = (await readText(dotGit))?.match(/^gitdir: (.+)$/m)?.[1];
    if (pointer === undefined) return null;
    gitDir = resolve(repoDir, pointer.trim());
  }
  const common = await readText(join(gitDir, "commondir"));
  return { gitDir, commonDir: common === null ? gitDir : resolve(gitDir, common) };
}

async function refExists(commonDir: string, ref: string): Promise<boolean> {
  if ((await kindOf(join(commonDir, ref))) === "file") return true;
  const packed = await readText(join(commonDir, "packed-refs"));
  return packed !== null && packed.split("\n").some((line) => line.endsWith(` ${ref}`));
}

/**
 * Whether the working tree is on something other than the default branch, read from files in
 * git.ts defaultBranch's order: origin/HEAD's branch, else main, else master. With none of them
 * (HEAD is the default then) or nothing readable, the answer is no.
 */
async function isOffDefaultBranch(repoDir: string): Promise<boolean> {
  const dirs = await gitDirs(repoDir);
  const head = dirs === null ? null : await readText(join(dirs.gitDir, "HEAD"));
  if (dirs === null || head === null) return false;
  const remote = (await readText(join(dirs.commonDir, "refs", "remotes", "origin", "HEAD")))?.match(/^ref: (refs\/remotes\/.+)$/)?.[1];
  const candidates = remote === undefined ? [] : [remote];
  candidates.push("refs/heads/main", "refs/heads/master");
  for (const ref of candidates) {
    if (!(await refExists(dirs.commonDir, ref))) continue;
    return head !== `ref: refs/heads/${ref.replace(/^refs\/(remotes\/[^/]+|heads)\//, "")}`;
  }
  return false;
}

export async function checkKnowledge(roots: KnowledgeRoots, project: string, copy?: unknown): Promise<Violation[]> {
  let places: Places;
  try {
    places = await readPlaces(roots, project, copy);
  } catch (error) {
    if (!(error instanceof PlaceFault)) throw error;
    return [{ rule: KNOWLEDGE_RULES.sharedPlace, artifact: repoRelative(roots, join(roots.projectsDir, project, "project.md")), identifier: "Shared pages", message: error.message }];
  }
  const { shared, sharedBase, own } = places;
  const violations = await checkBase(roots, project, own, knowledgeDir(roots.projectsDir, project), places);
  violations.push(...(await leftFindings(roots, places)));
  if (shared === null || sharedBase === null) return violations;
  if (!shared.cloned) {
    violations.push({
      rule: KNOWLEDGE_RULES.repositoryMissing,
      artifact: repoRelative(roots, join(places.projectDir, "project.md")),
      identifier: shared.repository,
      message: places.note as string,
    });
    return violations;
  }
  return [...violations, ...(await checkBase(roots, project, sharedBase, join(shared.folder, KNOWLEDGE_DIR), places)), ...(await sharedFindings(roots, places.projectDir, shared, own, sharedBase))];
}

/** What a cut-off carrying left beside. Before the line is set the repository is told by the sources of the project's pages. */
async function leftFindings(roots: KnowledgeRoots, { projectDir, shared, own }: Places): Promise<Violation[]> {
  const repositories = shared !== null ? [shared.root] : own.pages.flatMap(({ page }) => Object.keys(page.sources).flatMap((name) => repositoryDir(roots.codebasesDir, name) ?? []));
  const found = await leftOvers(projectDir, [...new Set(repositories)].map((top) => join(top, SHARED_FOLDER)));
  return found.map((file) => ({
    rule: KNOWLEDGE_RULES.leftOver,
    artifact: repoRelative(roots, file),
    identifier: basename(file),
    message: "A carrying that was cut off left this file beside the one it was writing. The next knowledge-place clears it; do not add it to git.",
  }));
}

async function checkBase(roots: KnowledgeRoots, project: string, { pages, index }: KnowledgeBase, folder: string, { shared, projectDir }: Places): Promise<Violation[]> {
  const isShared = folder !== join(projectDir, KNOWLEDGE_DIR);
  const indexArtifact = repoRelative(roots, join(folder, INDEX_FILE));
  const violations: Violation[] = [];

  if (index === null && pages.length > 0) {
    violations.push({
      rule: KNOWLEDGE_RULES.indexMissing,
      artifact: indexArtifact,
      identifier: INDEX_FILE,
      message: `knowledge/ holds ${pages.length} page(s) but no ${INDEX_FILE} listing them.`,
    });
  }

  const stems = new Set(pages.map((page) => page.stem));
  if (index !== null) {
    for (const entry of index.entries) {
      if (stems.has(entry.topic)) continue;
      violations.push({
        rule: KNOWLEDGE_RULES.indexEntryWithoutPage,
        artifact: indexArtifact,
        identifier: entry.topic,
        message: `The index lists "${entry.target}", which is not a page in knowledge/.`,
      });
    }
  }
  const indexed = new Set(index?.entries.map((entry) => entry.topic) ?? []);
  const reach = reachOf(roots.projectsDir, roots.workspaces);

  for (const { file, stem, page, problems } of pages) {
    const artifact = repoRelative(roots, file);
    for (const problem of problems) {
      violations.push({ rule: problem.rule, artifact, identifier: problem.identifier, message: problem.message });
    }
    // A shared page stands in no workspace, whose kind decides what its connections may name.
    for (const finding of connectionFindings(reach, roots.projectsDir, project, isShared ? [] : page.connects)) {
      violations.push({ rule: KNOWLEDGE_RULES.frontmatterInvalid, artifact, ...finding });
    }
    if (index !== null && !indexed.has(stem)) {
      violations.push({
        rule: KNOWLEDGE_RULES.pageNotIndexed,
        artifact,
        identifier: stem,
        message: `The page "${stem}" has no Topics bullet in ${INDEX_FILE}.`,
      });
    }

    for (const [written, stamp] of isShared ? Object.entries(page.verified) : []) {
      const isOfPages = repositoryName(written) === shared?.repository;
      const fault = isOfPages
        ? fingerprintFault(stamp.code, page.sources[written].length)
        : stamp.code === undefined ? undefined : `carries a code, which belongs to the stamp of ${shared?.repository} alone`;
      if (fault !== undefined) violations.push({ rule: KNOWLEDGE_RULES.stampInvalid, artifact, identifier: written, message: `The stamp for "${written}" ${fault}; propose the page again.` });
    }

    for (const [written, paths] of Object.entries(page.sources)) {
      const repository = isShared ? repositoryName(written) : written;
      const repoDir = repository === shared?.repository ? shared.root : repositoryDir(roots.codebasesDir, repository);
      if (repoDir === null || !(await isGitTopLevel(repoDir))) {
        violations.push({
          rule: KNOWLEDGE_RULES.repositoryMissing,
          artifact,
          identifier: repository,
          message: `The source repository "${repository}" is not a git repository at codebases/${repository}; its ${paths.length} path(s) were not checked.`,
        });
        continue;
      }
      // A copy on a branch of its own is measured with the clone beside it: what only one of them lacks is on its way.
      let beside: string | null = null;
      if (await isOffDefaultBranch(repoDir)) {
        if (!isShared || repository !== shared?.repository || shared.copy === undefined || (await isOffDefaultBranch(shared.clone))) continue;
        beside = shared.clone;
      }
      for (const path of paths) {
        const isDirectorySource = path.endsWith("/");
        const holds = async (top: string): Promise<boolean> => {
          const found = await kindOf(join(top, path));
          return found !== null && (!isDirectorySource || found === "directory");
        };
        if ((await holds(repoDir)) || (beside !== null && (await holds(beside)))) continue;
        const kind = await kindOf(join(repoDir, path));
        violations.push({
          rule: KNOWLEDGE_RULES.sourceMissing,
          artifact,
          identifier: `${repository}:${path}`,
          message:
            kind === "file"
              ? `The source "${path}" is listed as a directory but is a file in ${repository}.`
              : `The source "${path}" does not exist in ${repository}'s working tree.`,
        });
      }
    }
  }
  return violations;
}

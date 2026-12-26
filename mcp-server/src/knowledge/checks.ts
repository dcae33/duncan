import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Violation } from "../validation/invariants.js";
import { connectionFindings, reachOf } from "./connections.js";
import { KNOWLEDGE_RULES } from "./page.js";
import {
  INDEX_FILE,
  hasKnowledge,
  isGitTopLevel,
  knowledgeDir,
  readKnowledgeBase,
  repoRelative,
  repositoryDir,
  type KnowledgeRoots,
} from "./layout.js";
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
 * A project without knowledge/ produces nothing. Read-only, and spawns no process, so validate can
 * stay on the eval runner's read-only allowlist.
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

export async function checkKnowledge(roots: KnowledgeRoots, project: string): Promise<Violation[]> {
  if (!(await hasKnowledge(roots.projectsDir, project))) return [];
  const { pages, index } = await readKnowledgeBase(roots.projectsDir, project);
  const indexArtifact = repoRelative(roots, join(knowledgeDir(roots.projectsDir, project), INDEX_FILE));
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
    for (const finding of connectionFindings(reach, roots.projectsDir, project, page.connects)) {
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

    for (const [repository, paths] of Object.entries(page.sources)) {
      const repoDir = repositoryDir(roots.codebasesDir, repository);
      if (repoDir === null || !(await isGitTopLevel(repoDir))) {
        violations.push({
          rule: KNOWLEDGE_RULES.repositoryMissing,
          artifact,
          identifier: repository,
          message: `The source repository "${repository}" is not a git repository at codebases/${repository}; its ${paths.length} path(s) were not checked.`,
        });
        continue;
      }
      if (await isOffDefaultBranch(repoDir)) continue;
      for (const path of paths) {
        const isDirectorySource = path.endsWith("/");
        const kind = await kindOf(join(repoDir, path));
        if (kind !== null && (!isDirectorySource || kind === "directory")) continue;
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

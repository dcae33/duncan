import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { shellQuote } from "../heavy/shell.js";
import { writePlain } from "../utils/plain-write.js";
import { ownGitSync } from "../utils/own-git.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The hook for commit messages in a repository the person named: where git reads it, what it finds
 * there, put in and taken out. The file holds where the install is and no rule. A hook that was there
 * stays beside it and runs first.
 */

export interface RepositoryHookInput {
  /** The repository's own folder, absolute or from the root. */
  repository: string;
  action: "put" | "take-out";
}

/** Why a repository's hook is left as it is, in words for the agent and the person. */
export class RepositoryRefusal extends Error {}

/** Which repositories were given the hook, as machine data; each is looked at again when it is read. */
const REPOSITORIES_FILE = "assistant/rules/repositories.json";
const HOOK = "commit-msg";
const EARLIER = `${HOOK}.before-duncan`;
const OWN_LINE = "# Duncan's check of a commit message, put here on the person's yes.";

const hookText = (rootDir: string): string => `#!/bin/sh
${OWN_LINE}
# The rules are read from the install below when a commit is made; none of them stands here. The hook
# that was here before runs first, from the file ${EARLIER} beside this one.
root=${shellQuote(rootDir)}
earlier="$(dirname "$0")/${EARLIER}"
if [ -x "$earlier" ]; then "$earlier" "$@" || exit $?; fi
version=$(sed -n '/^engine:/,$ s/^[ ]*version:[ ]*//p' "$root/instance.yaml" 2>/dev/null | head -n 1 | tr -d "\\"'\\r")
entry="$root\${version:+/engine/$version}/mcp-server/dist-hooks/commit-message.mjs"
if [ ! -f "$entry" ] || ! command -v node >/dev/null 2>&1; then
  echo "Duncan: nothing checked this commit message (no install at $root, or no node)." >&2
  exit 0
fi
NODE_OPTIONS= exec node "$entry" "$root" "$1"
`;

interface Place {
  /** The repository's top folder. */
  repository: string;
  /** The folder git reads its hooks from. */
  hooks: string;
}

export function askGit(folder: string, ...words: string[]): string | undefined {
  const ran = ownGitSync(folder, words);
  return ran.status === 0 ? ran.stdout.trim() : undefined;
}

export const realOf = (path: string): string => (existsSync(path) ? realpathSync(path) : path);

/** Where git reads the repository's hooks, or a refusal where a hook there would reach more than the repository named. */
function placeOf(repository: string, rootDir: string): Place {
  const folder = resolve(rootDir, repository);
  const top = existsSync(folder) ? askGit(folder, "rev-parse", "--show-toplevel") : undefined;
  if (top === undefined || top === "") throw new RepositoryRefusal(`${folder} is no repository with a working folder, so nothing is written.`);
  if (realOf(top) !== realOf(folder)) throw new RepositoryRefusal(`${folder} is a folder of the repository ${top}; name that one if it is meant. Nothing is written.`);
  const own = realOf(resolve(folder, askGit(folder, "rev-parse", "--git-common-dir") ?? ".git"));
  const hooks = realOf(resolve(folder, askGit(folder, "rev-parse", "--git-path", "hooks") ?? join(own, "hooks")));
  if (hooks !== own && !hooks.startsWith(`${own}/`)) {
    const why = hooks.startsWith(`${realOf(folder)}/`) ? "in its working folder, which is shared with whoever has the repository or made by a tool of its own" : "outside the repository, and other repositories may use it too";
    throw new RepositoryRefusal(`${folder} reads its hooks from ${hooks}, ${why}, so nothing is written.`);
  }
  return { repository: realOf(folder), hooks };
}

/** Also a link that leads nowhere: it is the repository's own, and writing to it would write where it leads. */
export const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
export const textAt = (path: string): string | undefined => (existsSync(path) ? readInstallText(path) : undefined);
const isOwn = (text: string | undefined): boolean => text?.includes(`\n${OWN_LINE}\n`) === true;

type Found = "none" | "current" | "other-own" | "foreign";

function foundAt({ hooks }: Place, rootDir: string): Found {
  const text = textAt(join(hooks, HOOK));
  if (text === undefined) return isThere(join(hooks, HOOK)) ? "foreign" : "none";
  return text === hookText(rootDir) ? "current" : isOwn(text) ? "other-own" : "foreign";
}

/** A remote without the name or the token that may stand in its address. */
const withoutSecret = (remote: string): string => remote.replace(/([a-z+]+:\/\/)[^@/]*@/i, "$1");

/** What the person is asked: which repository, who else has it, the hook it has already and what becomes of it. It refuses what the keeping would refuse. */
export function repositoryHookText({ repository, action }: RepositoryHookInput, rootDir: string): string {
  const place = placeOf(repository, rootDir);
  const file = join(place.hooks, HOOK);
  const found = foundAt(place, rootDir);
  const hasEarlier = isThere(join(place.hooks, EARLIER));
  const remotes = [...new Set((askGit(place.repository, "remote", "-v") ?? "").split("\n").filter((line) => line !== "").map((line) => withoutSecret(line.replace(/\s+\((?:fetch|push)\)$/, "").replace(/\s+/, " "))))];
  const whose = remotes.length === 0 ? "It has no remote." : `Its remotes, so others may share it: ${remotes.join("; ")}.`;
  if (action === "take-out") {
    if (found === "none" || found === "foreign") throw new RepositoryRefusal(`${place.repository} has no hook of Duncan's at ${file}, so there is nothing to take out.`);
    return [`Take Duncan's check of commit messages out of the repository ${place.repository}.`, whose, hasEarlier ? `The hook it had before, kept beside it, is put back exactly as it was: ${file}.` : `It had no such hook before, so ${file} goes.`].join("\n");
  }
  if (found === "foreign" && hasEarlier) throw new RepositoryRefusal(`${place.hooks} holds ${EARLIER} from an earlier time and another ${HOOK} since, so putting the hook in would lose one of them. Nothing is written.`);
  const has = {
    none: "It has no hook for commit messages now.",
    foreign: `It has a hook for commit messages already. That one is kept beside it as ${EARLIER}, still runs first, and its refusal stands.`,
    "other-own": "Duncan's hook is there already, from another install or an older version, and is made again for this install.",
    current: "Duncan's hook is there already, for this install. (It would change nothing.)",
  }[found];
  return [
    `Let git check each commit message in the repository ${place.repository} by the rules of this install, your own commits among them.`,
    whose,
    has,
    `The file: ${file}. It lies in the repository's own folder of git, which git never sends and no clone gets, and it holds for every worktree of this repository. It holds no rule, only where this install is: ${rootDir}.`,
  ].join("\n");
}

function readPlaces(rootDir: string): Place[] {
  try {
    const listed = JSON.parse(readFileSync(join(rootDir, REPOSITORIES_FILE), "utf-8")) as unknown;
    return Array.isArray(listed) ? listed.filter((place: Partial<Place> | null): place is Place => typeof place?.repository === "string" && typeof place.hooks === "string") : [];
  } catch {
    return [];
  }
}

function writePlaces(rootDir: string, places: Place[]): void {
  mkdirSync(dirname(join(rootDir, REPOSITORIES_FILE)), { recursive: true });
  writePlain(join(rootDir, REPOSITORIES_FILE), `${JSON.stringify(places, null, 2)}\n`);
}

/** Do what the person said yes to, and keep the list of the repositories that have the hook. */
export function changeRepositoryHook(input: RepositoryHookInput, rootDir: string): { repository: string; file: string; changed: boolean } {
  // Refuses here what it would refuse when it was shown.
  repositoryHookText(input, rootDir);
  const place = placeOf(input.repository, rootDir);
  const [file, earlier] = [join(place.hooks, HOOK), join(place.hooks, EARLIER)];
  const found = foundAt(place, rootDir);
  const others = readPlaces(rootDir).filter(({ hooks }) => hooks !== place.hooks);
  if (input.action === "take-out") {
    if (isThere(earlier)) renameSync(earlier, file);
    else rmSync(file);
    writePlaces(rootDir, others);
    return { repository: place.repository, file, changed: true };
  }
  if (found === "foreign") renameSync(file, earlier);
  if (found !== "current") {
    mkdirSync(place.hooks, { recursive: true });
    writePlain(file, hookText(rootDir), { mode: 0o755 });
  }
  writePlaces(rootDir, [...others, place]);
  return { repository: place.repository, file, changed: found !== "current" };
}

/** The repositories that were given the hook, each with whether Duncan's hook is still there. */
export const repositoriesWithHook = (rootDir: string): (Place & { found: Found })[] => readPlaces(rootDir).map((place) => ({ ...place, found: foundAt(place, rootDir) }));

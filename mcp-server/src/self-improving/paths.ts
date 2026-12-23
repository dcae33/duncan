import { existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { LAUNCHER_FILE } from "./launcher.js";

/**
 * Repo-owned, LLM-neutral homes for accreted feature data. The self-improving
 * loop persists here — never into a host LLM's harness storage (a Claude memory
 * dir, .claude/...) — so learned knowledge travels with the repo and is portable
 * across LLMs.
 */

/** Personal-layer memory home, relative to the repo root. */
export const MEMORY_HOME = "assistant/memory";

/** Absolute memory home under a given repo root. */
export function memoryHome(rootDir: string): string {
  return join(rootDir, MEMORY_HOME);
}

/** The engine's conventions file, the base of the learned conventions, relative to the engine folder (the root in legacy mode). */
export const CONVENTIONS_FILE = "domains/it/conventions.md";

/**
 * Canonical, LLM-neutral home for skill playbooks, relative to the engine folder.
 * Each playbook lives at `<PLAYBOOKS_HOME>/<name>/SKILL.md` (the source of truth);
 * the matching `.claude/skills/<name>/SKILL.md` is a generated thin wrapper.
 */
export const PLAYBOOKS_HOME = "domains/it/playbooks";

/** Absolute playbooks home in the engine folder. */
export function playbooksHome(engineDir: string): string {
  return join(engineDir, PLAYBOOKS_HOME);
}

/**
 * An engine file's path as a host reads it from the root, forward slashes: the path itself when the
 * engine is the root, under engine/{version}/ in an install.
 */
export function enginePathFromRoot(rootDir: string, engineDir: string, path: string): string {
  const engineFolder = relative(rootDir, engineDir).split(sep).join("/");
  return engineFolder === "" ? path : `${engineFolder}/${path}`;
}

/** The engine folder in use as a host reads it from the root, or undefined where the engine is the root. */
export function installEngineFolder(rootDir: string, engineDir: string): string | undefined {
  const engineFolder = relative(rootDir, engineDir).split(sep).join("/");
  return engineFolder === "" ? undefined : engineFolder;
}

/** The command a generated file names for regenerating itself: the launcher in an install, the engine's own command line where the engine is the root. */
export function regenerateCommand(engineFolder: string | undefined): string {
  return engineFolder === undefined ? "node mcp-server/dist/cli.js" : `./${LAUNCHER_FILE}`;
}

/** The command line a person types at a root: the launcher, or the engine's own where the engine is the root. */
export function commandAt(rootDir: string): string {
  return regenerateCommand(existsSync(join(rootDir, "mcp-server")) ? undefined : "engine");
}

/** How a playbook's lines are read in an install, where neither its command line nor its paths exist at the root. */
export function installReading(engineFolder: string): string {
  return `In this install the command line \`node mcp-server/dist/cli.js\` that a playbook gives is the launcher \`./${LAUNCHER_FILE}\`, and its paths into the engine's shipped folders (\`mcp-server/\`, \`domains/\`, \`docs/\`, \`scripts/\`) lie under \`${engineFolder}/\`. A path \`engine/...\` with no version, as notes give it, lies there too.`;
}

/** Why a command that would write into an engine folder of its own is refused. */
export function engineReadOnly(engineDir: string, action: string): string {
  return (
    `The engine folder ${engineDir} is read only, so ${action} is refused in this install. ` +
    "Write it into a workspace instead."
  );
}

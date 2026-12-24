import { existsSync, readFileSync, readdirSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { join, sep } from "node:path";

/**
 * Laying out what an archive holds: the exported product tree that has been built, with the built
 * command and the production packages, and without what only a build needs.
 */

const PACKAGES_FOLDER = "mcp-server/node_modules";

/**
 * What a host discovers in the engine folder of an install and loads as a second set of instructions:
 * the engine's init files and the command wrappers it generated. The install writes its own at the root.
 */
const HOST_DISCOVERED = [
  "CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  ".cursorrules",
  ".github/copilot-instructions.md",
  // What an install lays into a checkout under its codebases, which names the folder of that install.
  "CLAUDE.local.md",
  ".claude/settings.local.json",
  ".claude/skills",
  ".cursor/commands",
  ".gemini/commands",
];

/**
 * What an archive leaves out of a built tree, as paths from the tree's top: the source with its tests,
 * the compiler and test settings, git's own folder, the package folder, which is rebuilt from the production
 * list of the lock file, the init files and command wrappers a host would find in the engine folder, and
 * the skill for whoever changes Duncan.
 */
export const LEFT_OUT = [".git", "mcp-server/src", "mcp-server/tsconfig.json", "mcp-server/tsconfig.tests.json", "mcp-server/jest.config.cjs", "mcp-server/jest.sequencer.cjs", "mcp-server/.claude", PACKAGES_FOLDER, ...HOST_DISCOVERED];

/** Whether a path from the tree's top, forward slashes, is one the archive leaves out. */
export function isLeftOut(path: string): boolean {
  return LEFT_OUT.some((left) => path === left || path.startsWith(`${left}/`));
}

interface LockEntry {
  dev?: boolean;
  link?: boolean;
}

/** The folders of the production packages, relative to the package folder, nested ones included. Read from the lock file alone. */
export function productionPackages(lockText: string): string[] {
  const lock = JSON.parse(lockText) as { packages?: Record<string, LockEntry> };
  if (lock.packages === undefined) throw new Error("The lock file has no packages list (lockfile version 2 or 3 is needed).");
  return Object.entries(lock.packages)
    .filter(([path, entry]) => path.startsWith("node_modules/") && entry.dev !== true && entry.link !== true)
    .map(([path]) => path.slice("node_modules/".length));
}

/** Copy the built tree into an empty folder with the production packages and without what is left out. */
export async function stageTree(treeDir: string, stageDir: string): Promise<void> {
  const built = join(treeDir, "mcp-server", "dist", "cli.js");
  if (!existsSync(built)) throw new Error(`The tree is not built: ${built} does not exist.`);
  if (existsSync(stageDir) && readdirSync(stageDir).length > 0) throw new Error(`The staging folder ${stageDir} is not empty.`);
  await mkdir(stageDir, { recursive: true });

  const outside = (path: string): string => path.slice(treeDir.length + 1).split(sep).join("/");
  await cp(treeDir, stageDir, { recursive: true, verbatimSymlinks: true, filter: (source) => source === treeDir || !isLeftOut(outside(source)) });

  const packages = join(treeDir, PACKAGES_FOLDER);
  for (const name of productionPackages(readFileSync(join(treeDir, "mcp-server", "package-lock.json"), "utf-8"))) {
    // A nested package is a lock entry of its own, so a folder's node_modules is not copied with it.
    await cp(join(packages, name), join(stageDir, PACKAGES_FOLDER, name), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => !source.startsWith(`${join(packages, name, "node_modules")}`),
    });
  }
}

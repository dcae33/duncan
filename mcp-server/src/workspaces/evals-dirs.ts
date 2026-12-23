import { existsSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import type { LoadedInstance } from "./instance.js";
import { layersOf } from "./layers.js";

/** Corpus home relative to the repo root. Repo-owned, so the rows travel with the product. */
export const EVALS_HOME = "domains/it/evals";

/**
 * The folders a recorded log or a fixture is looked up in, first to last: each given folder in order,
 * and the first that holds the file wins. A name that resolves outside the folder it is joined to is
 * refused (undefined) whatever the other folders hold, so no row can make a runner read outside them.
 */
export function findInEvalsDirs(evalsDirs: readonly string[], name: string): string | undefined {
  const candidates = evalsDirs.map((dir) => ({ dir, path: resolve(dir, name) }));
  if (candidates.some(({ dir, path }) => path === dir || !path.startsWith(dir + sep))) return undefined;
  return (candidates.find(({ path }) => existsSync(path)) ?? candidates[0]).path;
}

/** The folders of findInEvalsDirs as a message names them: relative to the root, forward slashes, comma separated. */
export function describeEvalsDirs(rootDir: string, evalsDirs: readonly string[]): string {
  return evalsDirs.map((dir) => relative(rootDir, dir).split(sep).join("/")).join(", ");
}

/**
 * The eval folders of an instance in the order a fixture is looked up when no row is in hand: each
 * workspace's, the later listed first, then the engine's.
 */
export function fixtureDirs(instance: LoadedInstance, engineDir: string): string[] {
  const folders = layersOf(instance, engineDir, "eval-rows").map((layer) => dirname(layer.path));
  return [...folders.slice(1).reverse(), folders[0]];
}

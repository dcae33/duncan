import { readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { compileManifest, MANIFEST_FILE, ManifestError, parseManifest, type PathClassifier } from "../product/manifest.js";
import { parseLineItems } from "../self-improving/line-items.js";
import type { LoadedInstance } from "./instance.js";
import { ENGINE_LAYER, KINDS, resolveLayers, type LayerKind } from "./layers.js";

/**
 * What still sits in an old location under the root and so waits for the migration. Where the engine
 * has a folder of its own, everything found in a kind's old location waits. Where the engine is the
 * root, an item inside the engine tree waits when the engine manifest classes its path as instance
 * data; with no manifest, or for a kind the manifest cannot split, nothing more is claimed and the
 * answer says so. Nothing here writes.
 */

export interface Waiting {
  /** Paths relative to the root, forward slashes. */
  items: string[];
  /** True when instance items of the kind cannot be told from the shipped ones, so the list may be short. */
  cannotTell?: true;
}

/** The manifest's classifier for the engine tree at the root, or undefined when there is no valid manifest. */
export function readClassifier(rootDir: string): PathClassifier | undefined {
  try {
    return compileManifest(parseManifest(readFileSync(join(rootDir, MANIFEST_FILE), "utf-8")));
  } catch (error) {
    if (error instanceof ManifestError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

const posix = (instance: LoadedInstance, path: string): string => relative(instance.rootDir, path).split(sep).join("/");

/**
 * Which of the given root-relative paths wait. probe is a path of the same kind that does not exist,
 * used to tell whether the manifest could class an instance item of the kind at all.
 */
export function waitingPaths(instance: LoadedInstance, engineDir: string, classify: PathClassifier | undefined, paths: string[], probe: string): Waiting {
  if (instance.mode === "instance" && engineDir !== instance.rootDir) return { items: paths };
  if (classify === undefined) return { items: [], cannotTell: true };
  const items = paths.filter((path) => classify(path).class === "instance");
  return classify(probe).class === "instance" ? { items } : { items, cannotTell: true };
}

/** The learned conventions of the root's own conventions file, which stay there until the migration splits them out. */
function learnedConventions(instance: LoadedInstance): string[] {
  const file = KINDS.conventions.base;
  try {
    return parseLineItems(readFileSync(join(instance.rootDir, file), "utf-8"), file, "Learned Conventions").length > 0 ? [file] : [];
  } catch {
    return [];
  }
}

/** The items of a kind in its old location under the root that wait for the migration. */
export function waitingOfKind(instance: LoadedInstance, engineDir: string, kind: LayerKind, classify?: PathClassifier): Waiting {
  const { base, item } = KINDS[kind];
  if (item === undefined) return { items: learnedConventions(instance) };
  const found = resolveLayers([{ name: ENGINE_LAYER, path: join(instance.rootDir, base) }], [], kind).items.map((entry) => posix(instance, entry.file));
  return waitingPaths(instance, engineDir, classify, found, `${base}/probe`);
}

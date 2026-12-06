import { statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { legacyInstance, type LoadedInstance } from "../workspaces/instance.js";
import { engineDirForReading, layersOf, resolveNamedItems } from "../workspaces/layers.js";

/**
 * Where a named design system sits. One locator for every command that reads or refreshes one, so no
 * caller joins the root with the design-systems path itself: the layers rule answers, with the old
 * location under the root as the first layer and each workspace's design-systems folder after it.
 * Mocked configurations of older tests carry no instance, so the legacy layout is built from the domain.
 */

export interface DesignSystemConfig {
  rootDir: string;
  domain: string;
  instance?: LoadedInstance;
  engineDir?: string;
}

export interface DesignSystemLocation {
  /** The folder of the system that wins, absent when no searched place holds the name. */
  dir?: string;
  /** The folders searched, relative to the root, forward slashes, in reading order. */
  searched: string[];
}

const posix = (rootDir: string, path: string): string => relative(rootDir, path).split(sep).join("/");

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function locateDesignSystem(config: DesignSystemConfig, name: string): DesignSystemLocation {
  const instance = config.instance ?? legacyInstance(config.rootDir, config.domain);
  if (instance.mode === "legacy") {
    const folder = join(config.rootDir, "domains", config.domain, "design-systems");
    return { ...(isDirectory(join(folder, name)) ? { dir: join(folder, name) } : {}), searched: [posix(config.rootDir, folder)] };
  }
  const engineDir = engineDirForReading(config);
  const winner = resolveNamedItems(instance, engineDir, "design-systems").items.find((item) => item.name === name);
  return {
    ...(winner === undefined ? {} : { dir: winner.dir }),
    searched: layersOf(instance, engineDir, "design-systems").map((layer) => posix(config.rootDir, layer.path)),
  };
}

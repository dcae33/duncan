import { join, relative, resolve, sep } from "node:path";
import { BENCHMARKS_HOME, CHECKS_DIR, CONFIGS_DIR, MACHINE_BENCHMARKS_HOME, PLANS_DIR, RUNS_DIR, TASKS_DIR, benchmarkPlaces } from "../workspaces/benchmark-places.js";
import { LAUNCH_REGISTRY_HOME } from "../workspaces/launch-registry.js";
import { KINDS, layersOf, type LayerKind } from "../workspaces/layers.js";
import { SETTINGS_FILE } from "../workspaces/settings.js";
import { workspaceByName } from "../workspaces/resolve.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { DOMAIN, LOCAL_SETTINGS_FILE, STANDING_JOBS_FILE, type CarriedKind, type Inventory } from "./inventory.js";

/**
 * The one table that says where each instance item of the old root lives in the new install. The
 * plan, the apply and the check all read it. Homes that the layers rule knows are asked from that
 * rule, so no layer path is joined here. Nothing here writes.
 */

export type DestinationKind = "same-path" | "layer-home" | "machine-data" | "default-workspace" | "carried" | "placed";

export interface Destination {
  /** A path of the old root: a file, or a whole tree. */
  from: string;
  /** A path in the new install, relative to its root, forward slashes. */
  to: string;
  kind: DestinationKind;
  carried?: CarriedKind;
  tree?: true;
  /** Paths inside a whole tree that the operator placed or left, so the tree copy skips them. */
  exclude?: string[];
}

/** The old instance as it will be mounted in the new folder: the same workspaces at the same relative paths. */
export function newInstanceOf(old: LoadedInstance, newRoot: string): LoadedInstance {
  return {
    ...old,
    rootDir: newRoot,
    workspaces: old.workspaces.map((workspace) => {
      const dir = resolve(newRoot, workspace.path);
      return { ...workspace, dir, projectsDir: join(dir, "projects"), personalDir: dir };
    }),
  };
}

const below = (path: string, folder: string): string | undefined => (path.startsWith(`${folder}/`) ? path.slice(folder.length + 1) : undefined);

export interface HomeRules {
  /** A path of the old root to its destination and the way it was found, or undefined for a path with no destination of its own. */
  homeOf: (path: string) => { to: string; kind: DestinationKind } | undefined;
  /** The default workspace's conventions file in the new install. */
  conventionsFile: string;
}

export function homeRules(old: LoadedInstance, newRoot: string, engineDir: string): HomeRules {
  const instance = newInstanceOf(old, newRoot);
  const relativeToRoot = (path: string): string => relative(newRoot, path).split(sep).join("/");
  const defaultLayer = (kind: LayerKind): string => relativeToRoot(layersOf(instance, engineDir, kind).find((layer) => layer.workspace === instance.default)!.path);
  const places = benchmarkPlaces(instance, engineDir, DOMAIN);
  const workspaceDir = relativeToRoot(workspaceByName(instance, instance.default).dir);

  const layerHomes: { from: string; to: string }[] = [
    { from: KINDS.skills.base, to: defaultLayer("skills") },
    { from: KINDS["design-systems"].base, to: defaultLayer("design-systems") },
    { from: `${BENCHMARKS_HOME}/${TASKS_DIR}`, to: relativeToRoot(join(places.home(), TASKS_DIR)) },
    { from: `${BENCHMARKS_HOME}/${PLANS_DIR}`, to: relativeToRoot(join(places.home(), PLANS_DIR)) },
  ];
  const machineHomes: { from: string; to: string }[] = [
    { from: `${BENCHMARKS_HOME}/${RUNS_DIR}`, to: relativeToRoot(places.runsWrite) },
    { from: `${BENCHMARKS_HOME}/${CHECKS_DIR}`, to: relativeToRoot(places.checksWrite) },
    { from: `${BENCHMARKS_HOME}/${CONFIGS_DIR}`, to: `${MACHINE_BENCHMARKS_HOME}/${CONFIGS_DIR}` },
  ];

  const homeOf: HomeRules["homeOf"] = (path) => {
    for (const { from, to } of layerHomes) {
      const rest = below(path, from);
      if (rest !== undefined) return { to: `${to}/${rest}`, kind: "layer-home" };
    }
    for (const { from, to } of machineHomes) {
      const rest = below(path, from);
      if (rest !== undefined) return { to: `${to}/${rest}`, kind: "machine-data" };
    }
    if (path === `domains/${DOMAIN}/.personal/launch-registry.yaml`) return { to: LAUNCH_REGISTRY_HOME, kind: "machine-data" };
    // Instance files inside the engine tree with no home of their own keep their folder names under the default workspace.
    const inDomain = below(path, `domains/${DOMAIN}`) ?? below(path, "docs");
    if (inDomain !== undefined) return { to: `${workspaceDir}/${inDomain}`, kind: "default-workspace" };
    return undefined;
  };
  return { homeOf, conventionsFile: defaultLayer("conventions") };
}

const CARRIED_TARGET = (conventionsFile: string): Record<CarriedKind, string> => ({
  conventions: conventionsFile,
  settings: SETTINGS_FILE,
  "host-settings": LOCAL_SETTINGS_FILE,
  "local-settings": LOCAL_SETTINGS_FILE,
  "standing-jobs": STANDING_JOBS_FILE,
});

/** Where every instance item, whole tree and carried file of the inventory goes. Files of other classes have no destination. */
export function destinationTable(inventory: Inventory, newRoot: string, engineDir: string): Destination[] {
  const rules = homeRules(inventory.instance, newRoot, engineDir);
  const carriedTarget = CARRIED_TARGET(rules.conventionsFile);
  const table: Destination[] = [];
  for (const tree of inventory.trees.filter((entry) => entry.kind !== "left")) {
    table.push({ from: tree.path, to: tree.path, kind: "same-path", tree: true });
  }
  for (const file of inventory.files) {
    if (file.class === "carried") table.push({ from: file.path, to: carriedTarget[file.carried!], kind: "carried", carried: file.carried });
    else if (file.class === "instance") {
      const home = rules.homeOf(file.path);
      table.push({ from: file.path, to: home?.to ?? file.path, kind: home?.kind ?? "same-path" });
    }
  }
  const inEngine = table.find((item) => resolve(newRoot, item.to) === engineDir || resolve(newRoot, item.to).startsWith(engineDir + sep));
  if (inEngine !== undefined) throw new Error(`${inEngine.from} would go to ${inEngine.to}, inside the engine folder, which is never written.`);
  return table.sort((left, right) => (left.from < right.from ? -1 : left.from > right.from ? 1 : 0));
}

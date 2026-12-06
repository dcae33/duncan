import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { LAUNCH_REGISTRY_HOME, launchRegistryPath } from "../annotate/launch.js";
import { BENCHMARKS_HOME, CHECKS_DIR, CONFIGS_DIR, PLANS_DIR, RUNS_DIR, TASKS_DIR, benchmarkPlaces } from "../benchmark/places.js";
import type { PathClassifier } from "../product/manifest.js";
import { HOST_SETTINGS_FILE, generateHostSettings } from "../self-improving/host-settings.js";
import { parseLearnedConventions } from "../validation/stack-rules.js";
import type { LoadedInstance } from "./instance.js";
import { KINDS, layerWriteTarget, layersOf, readEntryFiles, resolveLayers, type Layer, type LayerKind } from "./layers.js";
import { readClassifier, waitingOfKind, waitingPaths, type Waiting } from "./old-locations.js";
import { SETTINGS_FILE } from "./settings.js";

/**
 * The read-only listing of what an instance is made of: per layered kind the layers in reading order
 * with their counts, the names a layer replaces, the retired names and clashes, where a new item is
 * written and what still sits in an old location; for benchmark data, machine data and settings the
 * places read and what waits beside them. It is the check before and after the migration. Config-free
 * like the modules beneath it. Nothing here writes.
 */

export interface LayersReportInput {
  instance: LoadedInstance;
  engineDir: string;
  /** Print this one kind only. */
  kind?: string;
  /** List every item's name with the file that wins. */
  items?: boolean;
  /** The domain whose old folders are read in legacy mode. */
  domain?: string;
}

interface Place {
  path: string;
  workspace?: string;
  count: number;
}

export interface LayeredKindReport {
  kind: LayerKind;
  combine: "names" | "entries";
  layers: (Place & { name: string })[];
  /** Names a layer replaces, with the winning layer and the layers replaced. */
  replaced?: { name: string; layer: string; replaces: string[] }[];
  retired?: { name: string; workspace: string; date: string; reason: string }[];
  clashes?: { name: string; workspaces: string[]; winner: string; settled?: true }[];
  writeTarget: { path: string; workspace?: string; reason?: string };
  waiting: Waiting;
  items?: { name: string; layer: string; file: string }[];
}

export interface PlacesReport {
  kind: string;
  /** Where the kind is read from, in reading order. */
  places: Place[];
  /** Where a new item is written, when the kind is written by a command. */
  writes?: string;
  waiting: Waiting;
  items?: string[];
}

export interface LayersReport {
  mode: LoadedInstance["mode"];
  layered: LayeredKindReport[];
  data: PlacesReport[];
}

const LAYERED_KINDS = Object.keys(KINDS) as LayerKind[];

const DATA_KINDS = ["benchmark-tasks", "benchmark-plans", "benchmark-configs", "run-records", "task-checks", "launch-registry", "settings", "host-settings"] as const;

export const REPORT_KINDS: readonly string[] = [...LAYERED_KINDS, ...DATA_KINDS];

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** The entries of a folder, skipping dot names, or none when it is absent. */
function entriesOf(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => !name.startsWith(".")).sort();
  } catch {
    return [];
  }
}

/** The number of items a folder of benchmark data holds: its files with the extension, or its round folders. */
const countIn = (dir: string, extension: string | null): number =>
  entriesOf(dir).filter((name) => (extension === null ? isDirectory(join(dir, name)) : name.endsWith(extension))).length;

function layeredReport(instance: LoadedInstance, engineDir: string, kind: LayerKind, withItems: boolean, classify: PathClassifier | undefined): LayeredKindReport {
  const rel = (path: string): string => relative(instance.rootDir, path).split(sep).join("/");
  const shape = KINDS[kind];
  const layers = layersOf(instance, engineDir, kind);
  const countOf = (layer: Layer): number => {
    if (shape.item === undefined) {
      try {
        return parseLearnedConventions(readFileSync(layer.path, "utf-8")).length;
      } catch {
        return 0;
      }
    }
    return shape.combine === "names"
      ? resolveLayers([layer], [], kind).items.length
      : readEntryFiles(instance, engineDir, kind).find((candidate) => candidate.name === layer.name)?.files.length ?? 0;
  };
  const target = layerWriteTarget(instance, kind);
  const report: LayeredKindReport = {
    kind,
    combine: shape.combine,
    layers: layers.map((layer) => ({ name: layer.name, ...(layer.workspace === undefined ? {} : { workspace: layer.workspace }), path: rel(layer.path), count: countOf(layer) })),
    writeTarget: { path: rel(target.path), ...(target.workspace === undefined ? {} : { workspace: target.workspace, reason: target.reason }) },
    waiting: waitingOfKind(instance, engineDir, kind, classify),
  };
  if (shape.combine === "names") {
    const resolved = resolveLayers(layers, (instance.settledClashes ?? []).filter((record) => record.kind === kind), kind);
    const replaced = resolved.items.filter((item) => item.replaces.length > 0).map((item) => ({ name: item.name, layer: item.layer, replaces: item.replaces }));
    if (replaced.length > 0) report.replaced = replaced;
    if (resolved.retired.length > 0) report.retired = resolved.retired.map(({ name, workspace, date, reason }) => ({ name, workspace, date, reason }));
    if (resolved.clashes.length > 0) report.clashes = resolved.clashes;
    if (withItems) report.items = resolved.items.map((item) => ({ name: item.name, layer: item.layer, file: rel(item.file) }));
  } else if (withItems && shape.item !== undefined) {
    report.items = readEntryFiles(instance, engineDir, kind).flatMap((layer) => layer.files.map((file) => ({ name: relative(layer.path, file), layer: layer.name, file: rel(file) })));
  }
  return report;
}

/** The old benchmarks folder's entries of a kind, as root-relative paths, and the probe a manifest is asked about. */
function oldBenchmarkPaths(instance: LoadedInstance, domain: string, dirName: string, extension: string | null): { paths: string[]; probe: string } {
  const home = instance.mode === "legacy" ? `domains/${domain}/benchmarks` : BENCHMARKS_HOME;
  const dir = join(instance.rootDir, home, dirName);
  const names = entriesOf(dir).filter((name) => (extension === null ? isDirectory(join(dir, name)) : name.endsWith(extension)));
  return { paths: names.map((name) => `${home}/${dirName}/${name}`), probe: `${home}/${dirName}/probe` };
}

async function dataReports(input: LayersReportInput, classify: PathClassifier | undefined): Promise<PlacesReport[]> {
  const { instance, engineDir } = input;
  const domain = input.domain ?? "it";
  const rel = (path: string): string => relative(instance.rootDir, path).split(sep).join("/");
  const places = benchmarkPlaces(instance, engineDir, domain);
  const waitingIn = (dirName: string, extension: string | null): Waiting => {
    const { paths, probe } = oldBenchmarkPaths(instance, domain, dirName, extension);
    return waitingPaths(instance, engineDir, classify, paths, probe);
  };
  const listing = (dirs: { dir: string; workspace?: string }[], extension: string | null): { places: Place[]; items: string[] } => ({
    places: dirs.map(({ dir, workspace }) => ({ path: rel(dir), ...(workspace === undefined ? {} : { workspace }), count: countIn(dir, extension) })),
    items: dirs.flatMap(({ dir }) => entriesOf(dir).filter((name) => (extension === null ? isDirectory(join(dir, name)) : name.endsWith(extension))).map((name) => rel(join(dir, name)))),
  });

  const reports: PlacesReport[] = [];
  const add = (kind: string, found: { places: Place[]; items: string[] }, writes: string | undefined, waiting: Waiting): void => {
    reports.push({ kind, places: found.places, ...(writes === undefined ? {} : { writes }), waiting, ...(input.items === true ? { items: found.items } : {}) });
  };
  add("benchmark-tasks", listing(places.tasks, ".yaml"), rel(join(places.home(), TASKS_DIR)), waitingIn(TASKS_DIR, ".yaml"));
  add("benchmark-plans", listing(places.plans, ".json"), rel(join(places.home(), PLANS_DIR)), waitingIn(PLANS_DIR, ".json"));
  add("benchmark-configs", listing(places.configs.map((dir) => ({ dir })), ".yaml"), undefined, waitingIn(CONFIGS_DIR, ".yaml"));
  add("run-records", listing(places.runs.map((dir) => ({ dir })), null), rel(places.runsWrite), waitingIn(RUNS_DIR, null));
  // No engine ships a check record, so every one in the old folder waits, whatever the manifest says.
  add("task-checks", listing(places.checks.map((dir) => ({ dir })), ".json"), rel(places.checksWrite), { items: oldBenchmarkPaths(instance, domain, CHECKS_DIR, ".json").paths });

  const home = join(instance.rootDir, LAUNCH_REGISTRY_HOME);
  const old = launchRegistryPath(instance.rootDir, domain);
  add("launch-registry", { places: [{ path: rel(home), count: existsSync(home) ? 1 : 0 }, { path: rel(old), count: existsSync(old) ? 1 : 0 }], items: [] }, rel(home), { items: existsSync(old) ? [rel(old)] : [] });

  const engineSettings = join(instance.rootDir, "mcp-server", SETTINGS_FILE);
  const engineIsRoot = instance.mode === "legacy" || engineDir === instance.rootDir;
  // Where the engine is the root, its settings file is the one this instance runs on until the migration moves its keys.
  const settingsPaths = engineIsRoot && existsSync(engineSettings) ? [rel(engineSettings)] : [];
  add(
    "settings",
    { places: [{ path: SETTINGS_FILE, count: existsSync(join(instance.rootDir, SETTINGS_FILE)) ? 1 : 0 }], items: [] },
    SETTINGS_FILE,
    { items: settingsPaths },
  );

  const host = await generateHostSettings(instance.rootDir, engineDir, { dryRun: true });
  add("host-settings", { places: [{ path: HOST_SETTINGS_FILE, count: existsSync(host.file) ? 1 : 0 }], items: [] }, HOST_SETTINGS_FILE, { items: host.waitingForMigration ?? [] });
  return reports;
}

export async function layersReport(input: LayersReportInput): Promise<LayersReport> {
  if (input.kind !== undefined && !REPORT_KINDS.includes(input.kind)) {
    throw new Error(`Unknown kind "${input.kind}". Kinds: ${REPORT_KINDS.join(", ")}`);
  }
  const { instance, engineDir } = input;
  const classify = readClassifier(instance.rootDir);
  const wanted = (kind: string): boolean => input.kind === undefined || input.kind === kind;
  const data = await dataReports(input, classify);
  return {
    mode: instance.mode,
    layered: LAYERED_KINDS.filter(wanted).map((kind) => layeredReport(instance, engineDir, kind, input.items === true, classify)),
    data: data.filter((report) => wanted(report.kind)),
  };
}

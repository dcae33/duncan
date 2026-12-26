import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { parse as parseYaml } from "yaml";
import { CONVENTIONS_FILE, PLAYBOOKS_HOME, engineReadOnly } from "../self-improving/paths.js";
import type { LoadedInstance } from "./instance.js";
import { writeTarget, type WriteReason, type WriteScope } from "./personal.js";
import { workspaceByName } from "./resolve.js";
import type { SettledClash } from "./settings.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * Where an instance's built-up data is read from, layer by layer.
 *
 * A kind of built-up data is read from the engine folder's base first, then from each mounted
 * workspace in the order instance.yaml lists them. Learned conventions add up: every layer's entries
 * are read. Skills replace by name: an item in a later layer replaces the item of the same name in an
 * earlier one. A workspace item over an engine item is the intended way to change the engine's and
 * is only listed; the same name in two workspaces is a clash, won by the later listed workspace until
 * the operator settles it, after which the recorded winner wins whatever the order. A workspace can also take a name out of the set with a retired marker.
 *
 * A new item is written to a workspace, chosen by the write target rule of the personal files, and
 * never into an engine folder of its own. With no instance.yaml (legacy mode) there is one layer, the
 * root's own, and writes go where they always went.
 *
 * A kind is one description in KINDS: where its base sits, its name at the top of a workspace, how its
 * items combine and what an item is. A new kind is a new entry there and no new branch.
 *
 * Config-free like its neighbours: the loaded instance and the engine folder arrive as arguments.
 * Nothing here writes.
 */

/** The file inside a skill's folder that makes it a skill. */
export const SKILL_FILE = "SKILL.md";

export type LayerKind = "conventions" | "skills" | "personas" | "design-systems" | "eval-rows";

/** What one item of a named or entry kind is: a folder (holding a given file, when one is named) or a file with an extension; alsoRead is a second extension an entry kind accepts. */
export type ItemShape = { form: "folder"; file?: string } | { form: "file"; extension: string; alsoRead?: string };

export interface KindDescription {
  /** Names replace by name, entries add up. */
  combine: "names" | "entries";
  /** The base, relative to the engine folder (the root in legacy mode). */
  base: string;
  /** False when the engine ships nothing of the kind: its base is then only the root's old location, read as the first layer. */
  shipped: boolean;
  /** Where the kind sits at the top of a workspace. */
  workspaceName: string;
  /** What an item is; absent when a layer is one file of entries. */
  item?: ItemShape;
}

export const KINDS: Record<LayerKind, KindDescription> = {
  conventions: { combine: "entries", base: CONVENTIONS_FILE, shipped: true, workspaceName: "conventions.md" },
  skills: { combine: "names", base: PLAYBOOKS_HOME, shipped: true, workspaceName: "skills", item: { form: "folder", file: SKILL_FILE } },
  personas: { combine: "names", base: "domains/it/personas", shipped: true, workspaceName: "personas", item: { form: "file", extension: ".md" } },
  "design-systems": { combine: "names", base: "domains/it/design-systems", shipped: false, workspaceName: "design-systems", item: { form: "folder" } },
  "eval-rows": { combine: "entries", base: "domains/it/evals/rows", shipped: true, workspaceName: "evals/rows", item: { form: "file", extension: ".yaml", alsoRead: ".yml" } },
};

/** The name of the base layer in every listing. */
export const ENGINE_LAYER = "engine";

/** The name of the layer that is the root's own old location of a kind the engine does not ship. */
export const ROOT_LAYER = "root";

/** The file inside a workspace's skill folder that takes that name out of the instance's skills. */
export const RETIRED_MARKER = "RETIRED.yaml";

/**
 * The engine folder for a command that reads the engine's base of layered data and never writes
 * there. A root that holds no engine at all reads its own base, as these commands did before the
 * engine had a folder of its own.
 */
export function engineDirForReading(config: { rootDir: string; engineDir?: string }): string {
  try {
    return config.engineDir ?? config.rootDir;
  } catch {
    return config.rootDir;
  }
}

export interface Layer {
  /** "engine" for the base, else the workspace's name. */
  name: string;
  /** The workspace the layer belongs to; absent for the base. */
  workspace?: string;
  /** Absolute file (a kind of entries) or folder (a kind of named items). */
  path: string;
}

/** The ordered places a kind is read from: the base, then each mounted workspace in instance order. */
export function layersOf(instance: LoadedInstance, engineDir: string, kind: LayerKind): Layer[] {
  const { base, shipped, workspaceName } = KINDS[kind];
  const baseLayer: Layer = { name: ENGINE_LAYER, path: join(instance.mode === "legacy" ? instance.rootDir : engineDir, base) };
  if (instance.mode === "legacy") return [baseLayer];
  return [
    shipped ? baseLayer : { name: ROOT_LAYER, path: join(instance.rootDir, base) },
    ...instance.workspaces.map((workspace) => ({ name: workspace.name, workspace: workspace.name, path: join(workspace.dir, workspaceName) })),
  ];
}

export interface EntryLayer extends Layer {
  text: string;
}

/** The text of each layer of a kind of entries, in reading order; a missing file is an empty layer and is left out. */
export function readEntryLayers(instance: LoadedInstance, engineDir: string, kind: LayerKind): EntryLayer[] {
  return layersOf(instance, engineDir, kind).flatMap((layer) => {
    try {
      return [{ ...layer, text: readInstallText(layer.path) }];
    } catch {
      return [];
    }
  });
}

export interface EntryFileLayer extends Layer {
  /** Absolute files of the layer, sorted by name. */
  files: string[];
}

/** The files of each layer of a kind of entries kept as one file per entry, in reading order; a missing folder is an empty layer. */
export function readEntryFiles(instance: LoadedInstance, engineDir: string, kind: LayerKind): EntryFileLayer[] {
  const shape = KINDS[kind].item;
  return layersOf(instance, engineDir, kind).map((layer) => ({
    ...layer,
    files: shape?.form === "file" ? entryFileNames(layer.path, shape).map((name) => join(layer.path, name)) : [],
  }));
}

export interface ResolvedItem {
  name: string;
  /** The layer that wins. */
  layer: string;
  workspace?: string;
  /** Absolute folder of the winning item. */
  dir: string;
  /** Absolute path of the winning item's file (its folder when a folder is the whole item). */
  file: string;
  /** The layers the winner replaces, in reading order. */
  replaces: string[];
}

export interface RetiredItem {
  name: string;
  /** The workspace whose marker retires the name. */
  workspace: string;
  date: string;
  reason: string;
  /** Absolute path of the marker. */
  marker: string;
}

export interface LayerClash {
  name: string;
  /** Every workspace holding the name, in instance order. */
  workspaces: string[];
  /** The later listed one until the operator settles the clash, then the workspace the operator chose. */
  winner: string;
  /** True when the operator's recorded choice decided the winner. */
  settled?: true;
}

export interface ResolvedItems {
  /** Sorted by name. */
  items: ResolvedItem[];
  retired: RetiredItem[];
  clashes: LayerClash[];
  /** Records whose winner no longer holds the name; they change nothing. Left out when there are none. */
  staleSettled?: SettledClash[];
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The files directly under a folder with the extension, sorted, skipping archive and dot/underscore names and the README. */
function fileNames(dir: string, extension: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(extension) && !name.startsWith("_") && !name.startsWith(".") && name !== `README${extension}` && !isDirectory(join(dir, name)))
      .sort();
  } catch {
    return [];
  }
}

/** The entry files of a layer in name order, both extensions together where the kind reads a second one. */
function entryFileNames(dir: string, shape: Extract<ItemShape, { form: "file" }>): string[] {
  const names = fileNames(dir, shape.extension);
  return shape.alsoRead === undefined ? names : [...names, ...fileNames(dir, shape.alsoRead)].sort();
}

/** The folders directly under a layer's folder, skipping archive and dot/underscore folders. */
function folderNames(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => !name.startsWith("_") && !name.startsWith(".") && isDirectory(join(dir, name)))
      .sort();
  } catch {
    return [];
  }
}

/** The candidate names of a layer: its folders (an item or a retired marker) and, for file items, its files. */
function itemNames(dir: string, shape: ItemShape): string[] {
  if (shape.form === "folder") return folderNames(dir);
  const files = fileNames(dir, shape.extension).map((name) => name.slice(0, -shape.extension.length));
  return [...new Set([...folderNames(dir), ...files])].sort();
}

/** The folder and the file that make up an item named name in a layer's folder. */
function itemPaths(layerPath: string, name: string, shape: ItemShape): { dir: string; file: string } {
  if (shape.form === "file") return { dir: layerPath, file: join(layerPath, `${name}${shape.extension}`) };
  const dir = join(layerPath, name);
  return { dir, file: shape.file === undefined ? dir : join(dir, shape.file) };
}

function readMarker(path: string): { date: string; reason: string } {
  try {
    const parsed = parseYaml(readInstallText(path)) as Record<string, unknown> | null;
    return { date: String(parsed?.["retired-on"] ?? ""), reason: String(parsed?.["reason"] ?? "") };
  } catch {
    return { date: "", reason: "" };
  }
}

/**
 * Resolve a kind of named items across its layers: each name once with the layer that wins and the
 * layers it replaces, the names a workspace marks retired, and the names two workspaces hold.
 */
export function resolveNamedItems(instance: LoadedInstance, engineDir: string, kind: LayerKind = "skills"): ResolvedItems {
  return resolveLayers(layersOf(instance, engineDir, kind), settledOf(instance, kind), kind);
}

const settledOf = (instance: LoadedInstance, kind: LayerKind): SettledClash[] =>
  (instance.settledClashes ?? []).filter((record) => record.kind === kind);

/** Resolve named items over layers given in reading order (resolveNamedItems for a whole instance), with the operator's settled choices. */
export function resolveLayers(layers: readonly Layer[], settled: readonly SettledClash[] = [], kind: LayerKind = "skills"): ResolvedItems {
  const shape = KINDS[kind].item!;
  const winners = new Map<string, ResolvedItem>();
  const retired = new Map<string, RetiredItem>();
  const holders = new Map<string, string[]>();

  for (const layer of layers) {
    for (const name of itemNames(layer.path, shape)) {
      const marker = join(layer.path, name, RETIRED_MARKER);
      if (layer.workspace !== undefined && existsSync(marker)) {
        retired.set(name, { name, workspace: layer.workspace, ...readMarker(marker), marker });
        winners.delete(name);
        continue;
      }
      const { dir, file } = itemPaths(layer.path, name, shape);
      if (!existsSync(file)) continue;
      const previous = winners.get(name);
      retired.delete(name);
      winners.set(name, {
        name,
        layer: layer.name,
        ...(layer.workspace === undefined ? {} : { workspace: layer.workspace }),
        dir,
        file,
        replaces: previous === undefined ? [] : [...previous.replaces, previous.layer],
      });
      if (layer.workspace !== undefined) holders.set(name, [...(holders.get(name) ?? []), layer.workspace]);
    }
  }

  const byName = (left: { name: string }, right: { name: string }) => left.name.localeCompare(right.name);
  const staleSettled = settled.filter((record) => !holders.get(record.name)?.includes(record.winner));
  const clashes = [...holders.entries()]
    .filter(([, workspaces]) => workspaces.length > 1)
    .map(([name, workspaces]): LayerClash => {
      const record = settled.find((candidate) => candidate.name === name && workspaces.includes(candidate.winner));
      const unsettled = winners.get(name);
      if (record === undefined || unsettled === undefined) return { name, workspaces, winner: workspaces[workspaces.length - 1] };
      const { dir, file } = itemPaths(layers.find((layer) => layer.workspace === record.winner)!.path, name, shape);
      winners.set(name, {
        ...unsettled,
        layer: record.winner,
        workspace: record.winner,
        dir,
        file,
        replaces: [...unsettled.replaces, unsettled.layer].filter((layerName) => layerName !== record.winner),
      });
      return { name, workspaces, winner: record.winner, settled: true };
    })
    .sort(byName);
  return {
    items: [...winners.values()].sort(byName),
    retired: [...retired.values()].sort(byName),
    clashes,
    ...(staleSettled.length === 0 ? {} : { staleSettled }),
  };
}

export interface LayerWriteTarget {
  /** The conventions file or the skills folder a new item goes into. */
  path: string;
  /** The workspace it belongs to; absent in legacy mode. */
  workspace?: string;
  /** Why that workspace; absent in legacy mode. */
  reason?: WriteReason;
}

/**
 * Where a new item of a kind is written: in the workspace the personal files' write target rule picks
 * (a named workspace, else the project's, else the default), or the root's own place in legacy mode.
 */
export function layerWriteTarget(instance: LoadedInstance, kind: LayerKind, scope: WriteScope = {}): LayerWriteTarget {
  if (instance.mode === "legacy") return { path: layersOf(instance, instance.rootDir, kind)[0].path };
  const target = writeTarget(instance, scope);
  const workspace = workspaceByName(instance, target.locations.workspace);
  return { path: join(workspace.dir, KINDS[kind].workspaceName), workspace: workspace.name, reason: target.reason };
}

/** Refuse a write into an engine folder of its own. Legacy mode, and an engine that is the root, write where they always did. */
export function assertNotInEngine(instance: LoadedInstance, engineDir: string, path: string, action: string): void {
  if (instance.mode === "legacy" || engineDir === instance.rootDir) return;
  const inside = relative(engineDir, path);
  if (inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) throw new Error(engineReadOnly(engineDir, action));
}

/** The workspaces, in instance order, whose folder of a kind holds an item of that name. */
export function workspacesHolding(instance: LoadedInstance, kind: LayerKind, name: string): string[] {
  const shape = KINDS[kind].item!;
  return instance.workspaces
    .filter((candidate) => existsSync(itemPaths(join(candidate.dir, KINDS[kind].workspaceName), name, shape).file))
    .map((candidate) => candidate.name);
}

/** Creating an item whose name another workspace already holds, without replace:true. */
export class LayerClashError extends Error {
  readonly clash: LayerClash;
  constructor(kind: LayerKind, clash: LayerClash, holders: string[], target: string) {
    const held = holders.map((name) => `"${name}"`).join(", ");
    super(
      `The ${kind === "skills" ? "skill" : "item"} "${clash.name}" is already held by workspace ${held}, so creating it in "${target}" is refused. ` +
        `Write it into ${held} instead (pass workspace), choose another name, or pass replace:true to accept the replacement ` +
        `(the workspace listed later in instance.yaml wins until you settle it with settle-clash {"kind":"${kind}","name":"${clash.name}","winner":"<workspace>","approved":true}).`,
    );
    this.name = "LayerClashError";
    this.clash = clash;
  }
}

/**
 * Check a name before an item is created in a workspace. Another workspace holding it is a clash:
 * refused with the ways out, or returned for the result to carry when replace is true. An engine item
 * of the same name is a replacement, not a clash.
 */
export function checkNameFree(instance: LoadedInstance, kind: LayerKind, name: string, workspace: string, replace = false): LayerClash | undefined {
  if (instance.mode === "legacy") return undefined;
  const held = workspacesHolding(instance, kind, name);
  const holding = instance.workspaces.map((candidate) => candidate.name).filter((candidate) => candidate === workspace || held.includes(candidate));
  if (holding.length < 2) return undefined;
  const record = (instance.settledClashes ?? []).find((candidate) => candidate.kind === kind && candidate.name === name && holding.includes(candidate.winner));
  const clash: LayerClash = record === undefined ? { name, workspaces: holding, winner: holding[holding.length - 1] } : { name, workspaces: holding, winner: record.winner, settled: true };
  if (!replace && record === undefined) throw new LayerClashError(kind, clash, holding.filter((candidate) => candidate !== workspace), workspace);
  return clash;
}

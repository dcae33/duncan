import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { INSTANCE_FILE, parseInstanceFile } from "../workspaces/instance.js";

/**
 * The engine state of an instance: the engine version it last upgraded to and the ids of the
 * migrations already applied. It lives in the optional `engine` block of instance.yaml, which is
 * instance-owned data, so a patch merged from the product never overwrites it.
 *
 * An instance with no engine block, or a legacy install with no instance.yaml at all, reads as the
 * last version before the first release (0.9.0) with nothing applied. That is what makes the first
 * upgrade of an old install work: it looks like 0.9.0 and every migration is pending.
 *
 * Config-free like the other workspace modules: the root arrives as an argument. Reading never
 * writes. Writing edits the YAML document in place, so every other field, comment and the order of
 * the file survive, and the result is validated with the instance schema before it replaces the file.
 */

/** The engine version of an install that predates the first release and recorded nothing. */
export const BASELINE_ENGINE_VERSION = "0.9.0";

export interface EngineState {
  /** The engine version the instance last upgraded to. */
  version: string;
  /** Ids of the applied migrations, in the order they were applied. */
  migrations: string[];
}

/** The state of an instance that has recorded nothing. */
export function baselineState(): EngineState {
  return { version: BASELINE_ENGINE_VERSION, migrations: [] };
}

/**
 * The recorded engine state. A missing instance.yaml or a missing engine block reads as the
 * baseline; a present but invalid instance.yaml throws an InstanceError, because reading it as the
 * baseline would hide a broken file and let an upgrade run on a guess. A block that holds only one
 * of the two fields fills the other with its default.
 */
export function readEngineState(rootDir: string): EngineState {
  const path = join(rootDir, INSTANCE_FILE);
  if (!existsSync(path)) return baselineState();
  const file = parseInstanceFile(readFileSync(path, "utf-8"));
  return {
    version: file.engine?.version ?? BASELINE_ENGINE_VERSION,
    migrations: [...(file.engine?.migrations ?? [])],
  };
}

/**
 * Record the engine state in instance.yaml. The file must exist: a legacy install has none, and
 * creating it needs a workspace, which only a migration or workspace-init can decide. Every field
 * other than engine.version and engine.migrations is left as it was.
 */
export function writeEngineState(rootDir: string, state: EngineState): void {
  const path = join(rootDir, INSTANCE_FILE);
  if (!existsSync(path)) {
    throw new Error(`${INSTANCE_FILE} does not exist under ${rootDir}: the engine state is recorded in it, so create a workspace first (workspace-init)`);
  }
  const original = readFileSync(path, "utf-8");
  parseInstanceFile(original);
  const document = parseDocument(original);
  document.setIn(["engine", "version"], state.version);
  document.setIn(["engine", "migrations"], document.createNode([...state.migrations]));
  const text = String(document);
  // Never replace the file with something the engine would refuse to load.
  parseInstanceFile(text);
  if (text === original) return;
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, text, "utf-8");
  renameSync(temporary, path);
}

/** Record one applied migration id, once. The version is left as it was. */
export function recordMigration(rootDir: string, id: string): EngineState {
  const current = readEngineState(rootDir);
  if (current.migrations.includes(id)) return current;
  const next = { ...current, migrations: [...current.migrations, id] };
  writeEngineState(rootDir, next);
  return next;
}

import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The install's settings file: config.json beside instance.yaml, or in the engine's mcp-server folder
 * where the engine is the root (see loadSettings in config-root.ts). Config-free like its neighbours:
 * the paths arrive as arguments. Nothing here writes.
 */

export const SETTINGS_FILE = "config.json";

/** The key that holds the operator's choices for names two workspaces hold. */
export const SETTLED_CLASHES_KEY = "settledClashes";

/** The operator's choice for a name two workspaces hold: the workspace whose item wins whatever the order in instance.yaml. */
export interface SettledClash {
  kind: string;
  name: string;
  winner: string;
}

/** A settings file's keys; a missing, unreadable or non-object file gives none, so the defaults apply. */
export function readSettingsFile(path: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The records of the root's settings file; a malformed entry is left out rather than failing every command. */
export function readSettledClashes(rootDir: string): SettledClash[] {
  const records = readSettingsFile(join(rootDir, SETTINGS_FILE))[SETTLED_CLASHES_KEY];
  if (!Array.isArray(records)) return [];
  return records.flatMap((record: unknown) => {
    const { kind, name, winner } = (typeof record === "object" && record !== null ? record : {}) as Record<string, unknown>;
    return typeof kind === "string" && typeof name === "string" && typeof winner === "string" ? [{ kind, name, winner }] : [];
  });
}

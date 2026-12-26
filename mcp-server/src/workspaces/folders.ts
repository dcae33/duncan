import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { readInstallText } from "../utils/plain-read.js";

/** The mounted workspaces' folders as a hook reads them: without the checks of the whole instance, which take longer than the rest of its work. */

export const LEGACY_PLACE = "main";

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** Each mounted workspace's folder, from the instance's list; with no instance file, the legacy root's personal folder. */
export function workspaceFolders(rootDir: string): { place: string; dir: string; legacy: boolean }[] {
  let text: string;
  try {
    text = readFileSync(join(rootDir, "instance.yaml"), "utf-8");
  } catch {
    return [{ place: LEGACY_PLACE, dir: join(rootDir, "assistant"), legacy: true }];
  }
  let rows: unknown;
  try {
    rows = record(parseYaml(text))?.workspaces;
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    const name = record(row)?.name;
    const path = record(row)?.path;
    if (typeof name !== "string" || typeof path !== "string" || path.startsWith("/") || path.split("/").includes("..")) return [];
    return [{ place: name, dir: join(rootDir, path), legacy: false }];
  });
}

/** How far a workspace's data may travel, as its own file says. */
export function boundaryOf(dir: string): "never-leaves" | "may-sync" | undefined {
  try {
    const found = /^boundary:\s*["']?(never-leaves|may-sync)\b/m.exec(readInstallText(join(dir, "workspace.yaml")))?.[1];
    return found as "never-leaves" | "may-sync" | undefined;
  } catch {
    return undefined;
  }
}

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

/**
 * Whether the sessions an install starts run inside the sandbox: a file of its own at the install's
 * root, which a person changes by hand and an agent is denied. Absent means sandboxed. A file that says
 * neither word is a problem named to the person, and is never taken for open.
 */

export const SANDBOX_SETTING_FILE = "session-sandbox.yaml";

export const SANDBOX_STATES = ["sandboxed", "open"] as const;
export type SandboxState = (typeof SANDBOX_STATES)[number];

export type SandboxSettingReading = { state: SandboxState; path: string } | { state: "wrong"; path: string; problems: string[] };

export const sandboxSettingPath = (rootDir: string): string => join(rootDir, SANDBOX_SETTING_FILE);

const FIELD = "sessions";

/** What the file says, or the problems with it; a missing file is sandboxed. */
export function readSandboxSetting(rootDir: string): SandboxSettingReading {
  const path = sandboxSettingPath(rootDir);
  if (!existsSync(path)) return { state: "sandboxed", path };
  const wrong = (problem: string): SandboxSettingReading => ({ state: "wrong", path, problems: [`${path}: ${problem}`] });
  let content: unknown;
  try {
    content = parseYaml(readFileSync(path, "utf-8"));
  } catch {
    return wrong("cannot be read as YAML");
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) return wrong(`must hold the one line ${FIELD}: sandboxed, or ${FIELD}: open`);
  const strangers = Object.keys(content).filter((field) => field !== FIELD);
  if (strangers.length > 0) return { state: "wrong", path, problems: strangers.map((field) => `${path}: ${field}: does not belong here`) };
  const value = (content as Record<string, unknown>)[FIELD];
  // A value is never repeated: a person may have pasted something else in its place.
  if (!SANDBOX_STATES.includes(value as SandboxState)) return wrong(`${FIELD}: must be sandboxed or open`);
  return { state: value as SandboxState, path };
}

/** The permission rules that keep an agent from changing the setting, wherever the install is. */
export const SANDBOX_SETTING_DENIALS: readonly string[] = [`Edit(**/${SANDBOX_SETTING_FILE})`, `Write(**/${SANDBOX_SETTING_FILE})`, `Bash(*${SANDBOX_SETTING_FILE}*)`];

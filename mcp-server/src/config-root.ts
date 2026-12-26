import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { RulesPlaces } from "./rules/load.js";
import { INSTANCE_FILE, type LoadedInstance } from "./workspaces/instance.js";
import { SETTINGS_FILE, readSettingsFile } from "./workspaces/settings.js";
import { defaultWorkspace, mountedWorkspaces, type MountedWorkspace } from "./workspaces/resolve.js";

/**
 * The repository root's resolution order, kept apart from config.ts so it can be tested: config.ts
 * reads its own location through import.meta, which the test transform cannot load.
 *
 * DUNCAN_ROOT comes first. A built CLI otherwise resolves its root from where it sits, so a
 * second checkout's CLI can never read another tree; the variable lets one process run a new
 * command against a different repository root without editing a tracked file. A value is used only
 * when it names a directory carrying a root marker (CLAUDE.md, .ai, instance.yaml or domains/), as the
 * upward walk requires; a set value that fails is reported once on stderr and falls back to rootDir in
 * config.json, then the upward walk, so a typo never silently reads the wrong tree or an empty one.
 */

export const ROOT_OVERRIDE_ENV = "DUNCAN_ROOT";

export const ROOT_MARKERS = ["CLAUDE.md", ".ai", "domains", INSTANCE_FILE];

/** The folder under an install's root that holds one folder per engine version. */
export const ENGINE_FOLDER = "engine";

/** The folder at the root that holds the cloned codebases. */
export const CODEBASES_FOLDER = "codebases";

/** The engine folder a command file sits in: dist/cli.js lies two folders below it. */
export function commandEngineDir(commandPath: string): string {
  return resolve(dirname(commandPath), "..", "..");
}

export interface CommandEngine {
  /** The folder the running command sits in. */
  engineDir: string;
  /** Whether that folder lies directly in the root's engine folder. */
  inRootEngineFolder: boolean;
  /** The folder's own name, which in an install's engine folder is the version it must carry. */
  name: string;
}

/** Where a command sits, read from its own location because instance.yaml records the engine in use, not the one being run. */
export function commandEngine(commandPath: string, rootDir: string): CommandEngine {
  const engineDir = commandEngineDir(commandPath);
  return {
    engineDir,
    inRootEngineFolder: dirname(engineDir) === join(resolve(rootDir), ENGINE_FOLDER),
    name: basename(engineDir),
  };
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The override's directory, or why it cannot be used. */
function usableRoot(value: string): { root: string } | { reason: string } {
  const candidate = resolve(value.trim());
  if (!isDirectory(candidate)) return { reason: `${candidate} is not an existing directory` };
  const marked = ROOT_MARKERS.some((marker) =>
    marker === "domains" ? isDirectory(join(candidate, marker)) : existsSync(join(candidate, marker)),
  );
  return marked ? { root: candidate } : { reason: `${candidate} has none of ${ROOT_MARKERS.join(", ")}` };
}

export function resolveRootDir(
  envValue: string | undefined,
  fileRootDir: string | null | undefined,
  detect: () => string,
  warn: (message: string) => void = (message) => process.stderr.write(`${message}\n`),
): string {
  if (typeof envValue === "string" && envValue.trim() !== "") {
    const override = usableRoot(envValue);
    if ("root" in override) return override.root;
    warn(`Warning: ignoring ${ROOT_OVERRIDE_ENV}: ${override.reason}; using the default root.`);
  }
  return fileRootDir ?? detect();
}

/**
 * Walk up from the given directory to the first folder holding CLAUDE.md, .ai or instance.yaml.
 * A release archive carries those markers itself, so a folder found at engine/{name}/ under a folder
 * holding instance.yaml is an install's engine, and the install is the root.
 */
export function detectRootDir(startDir: string): string {
  let current = resolve(startDir);
  const root = dirname(current) === current ? current : "/";

  while (current !== root) {
    if (
      existsSync(join(current, "CLAUDE.md")) ||
      existsSync(join(current, ".ai")) ||
      existsSync(join(current, INSTANCE_FILE))
    ) {
      const install = dirname(dirname(current));
      const isInstallEngine = basename(dirname(current)) === ENGINE_FOLDER && existsSync(join(install, INSTANCE_FILE));
      return isInstallEngine ? install : current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }

  throw new Error(
    "Could not detect the Duncan root. " +
      "Ensure the server runs from within the repository, " +
      "set DUNCAN_ROOT, or set rootDir in the engine's mcp-server/config.json."
  );
}

/**
 * The settings an install chooses. They live in config.json at the root; the engine's mcp-server file
 * adds its other keys only where the engine is the root, under the root's own. Its rootDir is not a
 * setting: it only helps find the root, so it is read apart by the caller and never returned here.
 */
export function loadSettings(rootDir: string): Record<string, unknown> {
  const engineFolder = join(rootDir, "mcp-server");
  const engineSettings = isDirectory(engineFolder) ? readSettingsFile(join(engineFolder, SETTINGS_FILE)) : {};
  const { rootDir: _fileRootDir, ...settings } = { ...engineSettings, ...readSettingsFile(join(rootDir, SETTINGS_FILE)) };
  return settings;
}

/** A settings file that is there and gives no settings at all, which loadSettings passes over in silence. */
export function unreadableSettingsFile(rootDir: string): string | undefined {
  return [join(rootDir, "mcp-server", SETTINGS_FILE), join(rootDir, SETTINGS_FILE)].find((path) => {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
      return typeof parsed !== "object" || parsed === null || Array.isArray(parsed);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT" && (error as NodeJS.ErrnoException).code !== "ENOTDIR";
    }
  });
}

/** The directories every command reads, derived from the root. */
export function rootDirs(rootDir: string, domain: string): { projectsDir: string; codebasesDir: string } {
  return {
    projectsDir: join(rootDir, "domains", domain, "projects"),
    codebasesDir: join(rootDir, CODEBASES_FOLDER),
  };
}

/**
 * The folder the engine's shipped files are read from, never written. A root holding mcp-server
 * carries the engine itself; an install keeps it in engine/{version}/, the version being the one
 * instance.yaml records.
 */
export function resolveEngineDir(instance: LoadedInstance): string {
  const { rootDir } = instance;
  if (isDirectory(join(rootDir, "mcp-server"))) return rootDir;
  const version = instance.engine?.version;
  const engineDir = join(rootDir, ENGINE_FOLDER, version ?? "{version}");
  if (version !== undefined && isDirectory(engineDir)) return engineDir;
  const reason = version === undefined ? `${INSTANCE_FILE} names no engine version` : "that folder does not exist";
  throw new Error(`Could not find the engine at ${engineDir}: the root has no mcp-server folder and ${reason}.`);
}

/** Where the rules of a loaded instance are read; a root whose engine cannot be found has no engine rules to add. */
export function placesOf(instance: LoadedInstance): RulesPlaces {
  try {
    return { rootDir: instance.rootDir, engineDir: resolveEngineDir(instance) };
  } catch {
    return { rootDir: instance.rootDir, engineDir: instance.rootDir };
  }
}

/**
 * What the loaded instance adds to the config: the instance itself, the mounted workspaces, and
 * `projectsDir` as the default workspace's projects folder, so call sites that only create projects
 * keep working. In legacy mode (no instance.yaml) that folder is exactly domains/{domain}/projects.
 * `codebasesDir` stays at the root: codebases are cloned per machine and never live in a workspace.
 */
export function instanceDirs(instance: LoadedInstance): {
  instance: LoadedInstance;
  workspaces: MountedWorkspace[];
  projectsDir: string;
} {
  return {
    instance,
    workspaces: mountedWorkspaces(instance),
    projectsDir: defaultWorkspace(instance).projectsDir,
  };
}

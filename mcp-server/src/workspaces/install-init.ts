import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { freshSetupState } from "../product/export.js";
import { MANIFEST_FILE, parseManifest } from "../product/manifest.js";
import { generateHostSettings, HOST_SETTINGS_FILE, HOST_SETTINGS_TEMPLATE } from "../self-improving/host-settings.js";
import { layPointersInCodebases } from "../rules/reach.js";
import { generateInitFiles, SUPPORTED_TOOLS } from "../self-improving/init-files.js";
import { CURSOR_COMMANDS_HOME, GEMINI_COMMANDS_HOME, SKILLS_WRAPPER_HOME, syncWrappers } from "../self-improving/skill-wrappers.js";
import { SETUP_STATE_PATH } from "../setup/state.js";
import { freshEngineState } from "../upgrade/run.js";
import { ENGINE_FOLDER } from "../config-root.js";
import { INSTANCE_FILE, loadInstance, serializeInstanceFile, type Boundary, type InstanceFile } from "./instance.js";
import { gitInitCommand, initWorkspace } from "./init.js";
import { resolveNamedItems } from "./layers.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Making a folder an install: the engine's own command, run from engine/{version}/ of a folder that
 * holds no instance.yaml, lays down everything the install owns at the root and writes nothing
 * inside the engine folder. Config-free: the engine folder arrives as an argument. It runs no git.
 */

export class InstallInitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InstallInitError";
  }
}

const DOMAIN = "it";
const CONFIG_TEMPLATE = "mcp-server/templates/product/config.json";
const GITIGNORE_TEMPLATE = "mcp-server/templates/product/gitignore";

export interface InstallInitInput {
  name: string;
  sphere: string;
  boundary: Boundary;
  description?: string;
}

export interface InstallInitResult {
  root: string;
  engineDir: string;
  version: string;
  workspace: string;
  /** Root files that were already there and are left as they were. */
  kept: string[];
  /** The command for the person to run to make the folder a repository: this call does not run it. */
  gitInit: string;
}

const NIGHT_RECORDS_IGNORE = "/assistant/night-shift/nights/";
const METRICS_SERIES_IGNORE = "/assistant/metrics/snapshots.jsonl";

/** The ignore lines an install adds to the engine's list: the engine folder and every file the generators write. */
function installIgnoreLines(): string[] {
  const generated = [
    ...SUPPORTED_TOOLS.map((tool) => tool.outputFile),
    HOST_SETTINGS_FILE,
    `${SKILLS_WRAPPER_HOME}/`,
    `${GEMINI_COMMANDS_HOME}/`,
    `${CURSOR_COMMANDS_HOME}/`,
  ];
  return [`/${ENGINE_FOLDER}/`, ...generated.map((path) => `/${path}`)];
}

/** The text of the ignore file an install gets: the engine's list and the install's own lines. */
export async function installIgnoreText(engineDir: string): Promise<string> {
  const ignore = await readFile(join(engineDir, GITIGNORE_TEMPLATE), "utf-8");
  return `${ignore.trimEnd()}\n\n# An install: the engine folder and what the generators write are rebuilt, never tracked.\n${installIgnoreLines().join("\n")}\n\n# The night shift's dated records are machine data like the other operational records; the standing jobs file beside them stays tracked.\n${NIGHT_RECORDS_IGNORE}\n\n# The metrics series is written each day on this machine, and an install's root keeps no history worth sharing.\n${METRICS_SERIES_IGNORE}\n`;
}

async function writeIfAbsent(path: string, text: string): Promise<boolean> {
  if (existsSync(path)) return false;
  await mkdir(dirname(path), { recursive: true });
  writePlain(path, text);
  return true;
}

/**
 * Lay the install down at the root for the workspaces given, which already exist as folders: the
 * instance file with the engine version and every shipped migration recorded, the root's config.json
 * and .gitignore, the folders the product ships empty, the setup state marked incomplete, and the
 * generated host files. A migrated instance brings its own setup state or has none, so the migration
 * leaves the fresh one out. Returns the root files it left alone because they were already there.
 */
export async function layInstall(rootDir: string, engineDir: string, version: string, workspaces: InstanceFile["workspaces"], defaultWorkspace: string, setupState = true): Promise<string[]> {
  const instance: InstanceFile = { version: 1, default: defaultWorkspace, workspaces, engine: freshEngineState(version) };
  writePlain(join(rootDir, INSTANCE_FILE), serializeInstanceFile(instance));

  const kept: string[] = [];
  const keepOrWrite = async (name: string, text: string): Promise<void> => {
    if (!(await writeIfAbsent(join(rootDir, name), text))) kept.push(name);
  };
  await keepOrWrite("config.json", await readFile(join(engineDir, CONFIG_TEMPLATE), "utf-8"));
  await keepOrWrite(".gitignore", await installIgnoreText(engineDir));

  // The projects folder of the domain is the one a workspace's own projects folder replaces.
  const replaced = `domains/${DOMAIN}/projects`;
  const manifest = parseManifest(await readFile(join(engineDir, MANIFEST_FILE), "utf-8"));
  for (const folder of manifest.shipsEmpty.filter((path) => path !== replaced)) {
    await writeIfAbsent(join(rootDir, folder, ".gitkeep"), "");
  }
  if (setupState) await writeIfAbsent(join(rootDir, SETUP_STATE_PATH), freshSetupState());

  await generateInitFiles(rootDir, engineDir);
  await generateHostSettings(rootDir, engineDir);
  const loaded = loadInstance(rootDir, DOMAIN);
  await syncWrappers(rootDir, engineDir, resolveNamedItems(loaded, engineDir, "skills"));
  return kept;
}

/** Make the folder two levels above the engine folder an install, with a first workspace. */
export async function installInit(engineDir: string, input: InstallInitInput): Promise<InstallInitResult> {
  const rootDir = dirname(dirname(engineDir));
  const version = (JSON.parse(readFileSync(join(engineDir, "mcp-server", "package.json"), "utf-8")) as { version: string }).version;
  if (basename(dirname(engineDir)) !== ENGINE_FOLDER || basename(engineDir) !== version) {
    throw new InstallInitError(`This command sits in ${engineDir}, not in ${ENGINE_FOLDER}/${version}/ of the folder to make an install. Unpack the archive into ${ENGINE_FOLDER}/${version}/ and run the command from there.`);
  }
  for (const name of [INSTANCE_FILE, "mcp-server"]) {
    if (existsSync(join(rootDir, name))) throw new InstallInitError(`${rootDir} already holds ${name}, so it is not made an install.`);
  }

  const created = await initWorkspace(rootDir, input, { domain: DOMAIN, engine: freshEngineState(version) });
  const kept = await layInstall(rootDir, engineDir, version, [{ name: created.name, path: created.path }], created.default);
  layPointersInCodebases(rootDir);
  return { root: rootDir, engineDir, version, workspace: created.name, kept, gitInit: gitInitCommand(rootDir) };
}

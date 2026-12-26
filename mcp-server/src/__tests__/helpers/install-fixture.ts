import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { freshEngineState } from "../../upgrade/run";
import { builtCommand } from "./built-command";

/**
 * An install with the engine in a folder of its own: instance.yaml and the instance's files at the
 * root, the engine's shipped parts copied from the tree under test into engine/{version}/, and nothing
 * of the engine at the root. The commands run against that root through the real CLI, and the engine
 * folder must hold the same files with the same content afterwards.
 */

export const mcpRoot = join(__dirname, "..", "..", "..");
export const treeRoot = join(mcpRoot, "..");
export const { version } = JSON.parse(readFileSync(join(mcpRoot, "package.json"), "utf-8")) as { version: string };
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

/** What the generators and the commands read from the engine, as the tree under test ships it. */
const SHIPPED = [
  "domains/it/playbooks",
  "domains/it/evals",
  "domains/it/personas",
  "domains/it/benchmarks",
  "domains/it/init-source.md",
  "domains/it/init-overrides",
  "domains/it/agent-rules.md",
  "domains/it/conventions.md",
  "domains/it/writing.md",
  "domains/it/rules",
  "domains/it/prompts",
  "mcp-server/TOOLS.md",
  "mcp-server/configs",
  "mcp-server/package.json",
  "mcp-server/templates/product",
  "mcp-server/dist-hooks",
  ".claude/hooks",
  "scripts/night-shift.sh",
  "UPGRADE.md",
];

/** Every entry under a folder with a hash of its content, or of its target for a link, without following links. */
export function fingerprint(dir: string, prefix = ""): string[] {
  const lines: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const relativePath = `${prefix}${name}`;
    const entry = lstatSync(path);
    if (entry.isSymbolicLink()) lines.push(`${relativePath} -> ${readlinkSync(path)}`);
    else if (entry.isDirectory()) lines.push(`${relativePath}/`, ...fingerprint(path, `${relativePath}/`));
    else lines.push(`${relativePath} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
  }
  return lines;
}

/** The operator's own settings in the environment, and the mark of an agent's session that runs the tests, which no command under test may read. */
export const AMBIENT_VARIABLES = ["DUNCAN_ROOT", "AI_NIGHT_SHIFT_DIR", "AI_NIGHT_WORK_DIR", "AI_NIGHT_CLOCK", "AI_HEAVY_JOBS_DIR", "AI_BENCHMARK_RUNS_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_CHILD_SESSION"];

export interface InstallFixture {
  base: string;
  root: string;
  /** The engine folder of the version under test; with an older version in use, the folder beside it that is not recorded yet. */
  engineDir: string;
  /** Only with an older version: its folder, recorded in instance.yaml and in use. */
  olderDir?: string;
  /** The environment a command of the install runs in, without the operator's own settings. */
  environment: () => NodeJS.ProcessEnv;
  /** A command through the CLI of the tree under test, rooted at the install, expected to succeed. */
  run: (command: string, input?: unknown) => any;
  /** The same, returning the raw result for a command expected to fail. */
  runRaw: (command: string, input?: unknown) => SpawnSyncReturns<string>;
  /** The built command inside the given engine folder, started with no root override, as the launcher starts it. */
  runBuiltRaw: (engineFolder: string, command: string, input?: unknown) => SpawnSyncReturns<string>;
  /** Copy the checkout's built command into each engine folder after the freshness check, which names a stale or missing build. */
  addBuiltCommand: () => Promise<void>;
  cleanup: () => Promise<void>;
}

export interface InstallOptions {
  /** An older version in use: the shipped parts are copied under this version too, with notes of its own, and instance.yaml records it with every migration of that version. */
  older?: string;
}

export interface InstallWorkspace {
  name: string;
  boundary?: "never-leaves" | "may-sync";
}

/** Build the install: the engine copied into engine/{version}/, each workspace mounted in the order given, the first one the default; the checkout's built command comes in only through addBuiltCommand, so a test that runs the source never depends on a build. */
export async function makeInstallFixture(prefix: string, workspaces: InstallWorkspace[] = [{ name: "main" }], options: InstallOptions = {}): Promise<InstallFixture> {
  const base = await mkdtemp(join(tmpdir(), prefix));
  const root = join(base, "install");
  const engineDir = join(root, "engine", version);
  const olderDir = options.older === undefined ? undefined : join(root, "engine", options.older);
  for (const path of SHIPPED) {
    await cp(join(treeRoot, path), join(engineDir, path), { recursive: true });
    if (olderDir !== undefined) await cp(join(treeRoot, path), join(olderDir, path), { recursive: true });
  }
  if (olderDir !== undefined && options.older !== undefined) {
    await writeFile(join(olderDir, "UPGRADE.md"), `# Upgrade notes\n\n## ${options.older}\n\nNotes of the older version.\n`, "utf-8");
    const packagePath = join(olderDir, "mcp-server", "package.json");
    const olderPackage = JSON.parse(readFileSync(packagePath, "utf-8")) as { version: string };
    await writeFile(packagePath, `${JSON.stringify({ ...olderPackage, version: options.older }, null, 2)}\n`, "utf-8");
  }

  for (const workspace of workspaces) {
    await mkdir(join(root, "workspaces", workspace.name, "memory"), { recursive: true });
    await writeFile(
      join(root, "workspaces", workspace.name, "workspace.yaml"),
      `name: ${workspace.name}\nsphere: ${workspace.name}\nboundary: ${workspace.boundary ?? "never-leaves"}\n`,
      "utf-8",
    );
  }
  const listed = workspaces.map((workspace) => `  - name: ${workspace.name}\n    path: workspaces/${workspace.name}\n`).join("");
  const recorded = options.older === undefined ? `  version: ${version}\n` : `  version: ${options.older}\n  migrations: [${freshEngineState(options.older).migrations.join(", ")}]\n`;
  await writeFile(join(root, "instance.yaml"), `version: 1\ndefault: ${workspaces[0].name}\nworkspaces:\n${listed}engine:\n${recorded}`, "utf-8");
  await mkdir(join(base, "home"), { recursive: true });

  const environment = (): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(base, "home"), XDG_CACHE_HOME: join(base, "cache"), NODE_OPTIONS: "" };
    for (const name of AMBIENT_VARIABLES) delete env[name];
    return env;
  };
  const runRaw = (command: string, input: unknown = {}): SpawnSyncReturns<string> =>
    spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...environment(), DUNCAN_ROOT: root },
      timeout: 90_000,
    });
  const run = (command: string, input: unknown = {}): any => {
    const result = runRaw(command, input);
    expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
    return JSON.parse(result.stdout);
  };

  const runBuiltRaw = (engineFolder: string, command: string, input: unknown = {}): SpawnSyncReturns<string> =>
    spawnSync("node", [join(engineFolder, "mcp-server", "dist", "cli.js"), command, JSON.stringify(input)], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: environment(),
      timeout: 90_000,
    });

  const addBuiltCommand = async (): Promise<void> => {
    builtCommand();
    for (const folder of [engineDir, ...(olderDir === undefined ? [] : [olderDir])]) {
      await cp(join(mcpRoot, "dist"), join(folder, "mcp-server", "dist"), { recursive: true });
      // The built command resolves its packages from beside it, as an unpacked release would.
      await symlink(join(mcpRoot, "node_modules"), join(folder, "mcp-server", "node_modules"));
    }
  };

  return { base, root, engineDir, ...(olderDir === undefined ? {} : { olderDir }), environment, run, runRaw, runBuiltRaw, addBuiltCommand, cleanup: () => rm(base, { recursive: true, force: true }) };
}

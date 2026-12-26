import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ENGINE_FOLDER, type CommandEngine } from "../config-root.js";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { sandboxStatusFrom, type SandboxStatus, type SandboxStatusOf } from "../setup/status.js";
import { INSTANCE_FILE, loadInstance } from "../workspaces/instance.js";
import type { LiveMentions } from "../workspaces/mount.js";
import type { StaleRecords } from "../workspaces/moved-mentions.js";
import { MIGRATIONS } from "./migrations/index.js";
import {
  compareVersions,
  isVersion,
  notesBetween,
  parseUpgradeNotes,
  pendingMigrations,
  planMigrations,
  runMigrations,
  skippedMigrations,
  type FailedMigration,
  type Migration,
  type PlannedMigration,
  type UpgradeNote,
} from "./registry.js";
import { readEngineState, recordMigration, writeEngineState, type EngineState } from "./state.js";

/**
 * The upgrade: compare the engine version of the working tree with the one the instance recorded,
 * and bring the instance's own files up to it.
 *
 * Equal versions with nothing pending is a clean report. A tree older than the recorded version is
 * refused (an upgrade only moves forward). A newer tree lists the pending migrations and the upgrade
 * notes of every version in between. A dry run, the default, writes nothing. With dryRun false the
 * migrations apply in order, each id is recorded as it finishes, and once all of them finished the
 * new version is recorded. It never runs git and never commits: the report carries the git command
 * that keeps a checkpoint branch (to run before applying) and the commit message to use afterwards,
 * except in an install whose root is no repository, where it names no git command at all.
 *
 * Config-free: root, domain and the working tree's version arrive as arguments.
 */

export const UPGRADE_NOTES_FILE = "UPGRADE.md";

/** What an applied upgrade of an install writes at the root from the new engine folder; given by the caller, so the upgrade itself needs no generator. */
export interface RootFiles {
  /** The kinds of root file the apply writes, one text each. */
  kinds: string[];
  /** The single files among them, relative to the root, which the list of live files that name the old engine folder leaves out. */
  files: string[];
  /** Write them. Paths are relative to the root. */
  write: () => Promise<{ written: string[]; removedWrappers: string[]; needsOperator: string[] }>;
}

export interface UpgradeInput {
  rootDir: string;
  domain: string;
  /** The engine version of the working tree (mcp-server/package.json). */
  engineVersion: string;
  /** Default true: report what would happen and write nothing. */
  dryRun?: boolean;
  /** The registry to run; default the engine's own. */
  migrations?: readonly Migration[];
  /** The text of UPGRADE.md; default the file the engine ships, when there is one. */
  notesText?: string;
  /** The engine folder, where UPGRADE.md ships; the root when absent. The engine state stays in the root's instance.yaml. */
  engineDir?: string;
  /** Where the command sits, set in an install only (a root that holds no engine of its own). The notes are then read from that folder, and a command that does not sit in engine/{version}/ of the root is refused. */
  command?: CommandEngine;
  /** In an install: the root files written after the version is recorded, and named by the dry run. */
  rootFiles?: RootFiles;
  /** The environment whose path finds bubblewrap; the process's own when absent. */
  environment?: NodeJS.ProcessEnv;
  /** Reads whether the install is full or a trial; without it the report says that nobody looked. */
  sandboxStatus?: SandboxStatusOf;
  /** What there is to tell of the description of a service that is in place, asked for the engine folder being taken; the sessions of the console know it. */
  service?: (engineDir: string) => string | undefined | Promise<string | undefined>;
}

export type UpgradeStatus =
  /** Same version, nothing pending. */
  | "current"
  /** Dry run with work to do. */
  | "pending"
  /** The tree is older than the recorded version. */
  | "refused"
  /** The migrations ran and the version is recorded. */
  | "applied"
  /** A migration failed; the ones before it are recorded, the version is not. */
  | "failed";

export interface UpgradeReport {
  status: UpgradeStatus;
  dryRun: boolean;
  /** The working tree's engine version. */
  engineVersion: string;
  /** The version the instance recorded (0.9.0 when it recorded none). */
  recordedVersion: string;
  /** One or two sentences for the operator. */
  message: string;
  /** Whether the install is full or a trial, as models-status says it, before anything is applied. */
  sandbox: UpgradeSandbox;
  /** What was pending when the run started, each with the operations it plans. */
  pending: PlannedMigration[];
  /** Recorded migrations this run did not repeat. */
  skipped: string[];
  /** The upgrade notes of every version after the recorded one, up to the working tree's. */
  notes: UpgradeNote[];
  /** The git command that keeps a checkpoint branch; run it before applying. */
  checkpoint?: string;
  /** Applied migrations. */
  applied: Array<{ id: string; version: string }>;
  /** The first migration that failed, and the ids that did not run after it. */
  failed?: FailedMigration & { notRun: string[] };
  /** What the applied migrations changed, and the files the upgrade itself wrote. */
  changed: string[];
  /** What only the operator can do, in order. */
  needsOperator: string[];
  /** Dry run in an install: the kinds of root file the apply writes. */
  willWrite?: string[];
  /** Applied run in an install: wrappers removed because the new version has no such skill. */
  removedWrappers?: string[];
  /** In an install: live files that name the old engine folder, each with its lines, the mention and the path that resolves now; none is rewritten. */
  stale?: LiveMentions[];
  /** Where stale is not empty: the line that shows the pointers and corrects them, run through the launcher. */
  correctWith?: string;
  /** In an install: the mentions in record folders (plans, decisions and the like), counted and never listed. */
  records?: StaleRecords[];
  /** A current answer in an install: each later version unpacked in the engine folder, with the command line that runs its upgrade. */
  newer?: Array<{ version: string; command: string }>;
  /** The commit message to use for the upgrade, once the operator has reviewed it. */
  commitMessage?: string;
}

/** The sandbox as models-status says it, and a finding on a trial. */
export interface UpgradeSandbox extends SandboxStatus {
  finding?: string;
}

/** Whether the install is full or a trial, in the words of models-status, with the finding for a trial and the old file left to the person. */
async function sandboxOf(input: UpgradeInput): Promise<{ sandbox: UpgradeSandbox; toDo: string[] }> {
  const status = await sandboxStatusFrom(input.sandboxStatus)(input.rootDir, input.environment ?? process.env);
  const finding = status.sessions === "sandboxed" || input.sandboxStatus === undefined ? undefined : `This install is a ${status.install}`;
  const toDo = [finding, status.oldSetting].filter((line) => line !== undefined);
  return { sandbox: { ...status, ...(finding === undefined ? {} : { finding }) }, toDo };
}

async function notesFor(input: UpgradeInput): Promise<UpgradeNote[]> {
  if (input.notesText !== undefined) return parseUpgradeNotes(input.notesText);
  const path = join(input.command?.engineDir ?? input.engineDir ?? input.rootDir, UPGRADE_NOTES_FILE);
  if (!existsSync(path)) return [];
  return parseUpgradeNotes(await readFile(path, "utf-8"));
}

/**
 * The engine state of an instance created today: the working tree's version with every migration
 * the registry ships up to that version recorded as applied, because a fresh instance has nothing
 * to migrate. workspace-init records it when it creates instance.yaml.
 */
export function freshEngineState(engineVersion: string, registry: readonly Migration[] = MIGRATIONS): EngineState {
  return {
    version: engineVersion,
    migrations: registry.filter((migration) => compareVersions(migration.version, engineVersion) <= 0).map((migration) => migration.id),
  };
}

/** The live files of the root, its mounted workspaces and the operator's own agent files that name an engine folder other than the one taken: the scope engine-paths reads, so the two lists agree. */
async function staleEngineMentions(input: UpgradeInput, exclude: ReadonlySet<string>): Promise<{ stale: LiveMentions[]; records: StaleRecords[] }> {
  // Loaded here: the reader reaches the configuration through the generators, which the upgrade itself does not need.
  const { liveFiles, rootEngineFiles, scanForMovedPaths } = await import("../workspaces/mount.js");
  const { mentionsInNote } = await import("../workspaces/engine-mentions.js");
  const { isNote, versionsMentioned } = await import("./engine-paths.js");
  const instance = loadInstance(input.rootDir, input.domain);
  const files = [...liveFiles(input.rootDir, instance.workspaces), ...rootEngineFiles(input.rootDir)];
  const others = await versionsMentioned(files, input.engineVersion);
  const table = new Map([...others].map((version) => [`${ENGINE_FOLDER}/${version}`, `${ENGINE_FOLDER}/${input.engineVersion}`]));
  const scan = await scanForMovedPaths(input.rootDir, table, table.size === 0 ? [] : files, { dated: true });
  const isInUse = (inside: string): boolean => existsSync(join(input.rootDir, ENGINE_FOLDER, input.engineVersion, inside));
  const stale: LiveMentions[] = [];
  for (const live of scan.files) {
    if (exclude.has(live.file)) continue;
    const path = join(input.rootDir, live.file);
    stale.push(isNote(instance.workspaces, path) ? { ...live, mentions: mentionsInNote(await readFile(path, "utf-8"), live.mentions, input.engineVersion, isInUse) } : live);
  }
  return { stale, records: scan.records };
}

/** The command line that shows the pointers (a dry run) and, with dryRun false, corrects them, and the sentence that tells the operator so. */
function correction(stale: LiveMentions[] | undefined): { correctWith?: string; needsOperator: string[] } {
  if (stale === undefined || stale.length === 0) return { needsOperator: [] };
  const correctWith = `./${LAUNCHER_FILE} engine-paths '{}'`;
  return {
    correctWith,
    needsOperator: [`The files in stale name the old engine folder. Show what would change with ${correctWith} (a dry run), and apply it on your word with ./${LAUNCHER_FILE} engine-paths '{"dryRun":false}'.`],
  };
}

/** What the operator is told of the old engine folder: it stays as it was, and the check that frees it is engine-paths. */
function oldFolderSentence(version: string, stale: LiveMentions[] | undefined): string {
  const nothingNames = stale !== undefined && stale.length === 0 ? " Nothing live names it now." : "";
  return `The old engine folder ${ENGINE_FOLDER}/${version} is left as it was and may be removed once engine-paths reports it free: ./${LAUNCHER_FILE} engine-paths '{}'.${nothingNames}`;
}

/** Later versions unpacked in the root's engine folder that hold a command, oldest first. */
function newerEngines(rootDir: string, recordedVersion: string): Array<{ version: string; command: string }> {
  const folder = join(rootDir, ENGINE_FOLDER);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => isVersion(name) && compareVersions(name, recordedVersion) > 0 && existsSync(join(folder, name, "mcp-server", "dist", "cli.js")))
    .sort(compareVersions)
    .map((version) => ({ version, command: `node ${ENGINE_FOLDER}/${version}/mcp-server/dist/cli.js upgrade '{}'` }));
}

/** Why an upgrade of an install may not run from this command, or null: afterwards the launcher looks for engine/{version}/, so the command has to sit there. */
function misplaced(command: CommandEngine, rootDir: string, engineVersion: string): string | null {
  const expected = join(rootDir, ENGINE_FOLDER, engineVersion);
  const how = `An upgrade of an install is run from the command inside ${expected}, so that the launcher finds the version it records. Unpack the release into that folder and run its command. Nothing was changed.`;
  if (!command.inRootEngineFolder) return `This command sits in ${command.engineDir}, which is not a folder of ${join(rootDir, ENGINE_FOLDER)}. ${how}`;
  if (command.name !== engineVersion) return `This command carries engine ${engineVersion} but sits in a folder named ${command.name}. ${how}`;
  return null;
}

export async function upgrade(input: UpgradeInput): Promise<UpgradeReport> {
  const dryRun = input.dryRun ?? true;
  const registry = input.migrations ?? MIGRATIONS;
  const context = { rootDir: input.rootDir, domain: input.domain };
  const state = readEngineState(input.rootDir);
  const { sandbox, toDo } = await sandboxOf(input);
  const ofService = await input.service?.(input.command?.engineDir ?? input.engineDir ?? input.rootDir);
  const serviceToDo = ofService === undefined ? [] : [ofService];
  const sandboxToDo = [...toDo, ...serviceToDo];
  const base: UpgradeReport = {
    status: "current",
    dryRun,
    engineVersion: input.engineVersion,
    recordedVersion: state.version,
    message: "",
    sandbox,
    pending: [],
    skipped: skippedMigrations(registry, state.migrations, input.engineVersion).map((migration) => migration.id),
    notes: [],
    applied: [],
    changed: [],
    needsOperator: serviceToDo,
  };

  const misplacedReason = input.command ? misplaced(input.command, input.rootDir, input.engineVersion) : null;
  if (misplacedReason !== null) return { ...base, status: "refused", message: misplacedReason };

  const order = compareVersions(input.engineVersion, state.version);
  if (order < 0) {
    return {
      ...base,
      status: "refused",
      message:
        `This instance was last upgraded to engine ${state.version}, but the working tree is engine ${input.engineVersion}. ` +
        (input.command
          ? "An upgrade only moves forward. Run it from the command of the version recorded or of a later one. "
          : "An upgrade only moves forward. Merge the newer product version into this branch, or switch to the branch that has it, and run upgrade again. ") +
        "An instance that recorded an engine number from before the first release (such as 1.2.0) is not upgraded in place: it moves into a new install through the migration of an instance into a new install. Nothing was changed.",
    };
  }

  const pending = pendingMigrations(registry, state.migrations, input.engineVersion);
  if (order === 0 && pending.length === 0) {
    const newer = input.command ? newerEngines(input.rootDir, state.version) : [];
    const message = `Engine ${input.engineVersion} is recorded and no migration is pending. Nothing to do.`;
    if (newer.length === 0) return { ...base, message };
    const later = newer.map((engine) => `${engine.version}: ${engine.command}`).join("; ");
    return { ...base, newer, message: `${message} A later version is unpacked in ${ENGINE_FOLDER}/. Run its own command to take it (it shows a dry run first; dryRun false applies): ${later}` };
  }

  const planned = await planMigrations(registry, context, state.migrations, input.engineVersion);
  const allNotes = await notesFor(input);
  // A newer tree reads every version in between. Equal versions with work pending (an earlier run
  // stopped) read the notes of the versions that introduced the pending migrations.
  const pendingVersions = new Set(pending.map((migration) => migration.version));
  const notes = order > 0 ? notesBetween(allNotes, state.version, input.engineVersion) : allNotes.filter((note) => pendingVersions.has(note.version));
  const hasGit = input.command === undefined || existsSync(join(input.rootDir, ".git"));
  const checkpoint = hasGit ? `git branch checkpoint/before-upgrade-${input.engineVersion}` : undefined;
  const commitMessage = hasGit ? `Upgrade to engine ${input.engineVersion}` : undefined;
  const willWrite = input.command && input.rootFiles ? input.rootFiles.kinds : undefined;
  const found = { ...base, pending: planned, notes, ...(checkpoint === undefined ? {} : { checkpoint }) };
  // Only an install that moves from an engine folder of its own has an old folder to name.
  const listsStale = input.command !== undefined && order > 0 && existsSync(join(input.rootDir, ENGINE_FOLDER, state.version));
  const moving = order > 0 ? `from ${state.version} to ${input.engineVersion}` : `to finish engine ${input.engineVersion}`;

  if (dryRun) {
    const mentions: { stale?: LiveMentions[]; records?: StaleRecords[] } = listsStale ? await staleEngineMentions(input, new Set(input.rootFiles?.files ?? [])) : {};
    const next = hasGit
      ? "keep a checkpoint branch with the checkpoint command (run it on a clean working tree), then run upgrade again with dryRun false."
      : "then run upgrade again with dryRun false.";
    const { correctWith, needsOperator: correcting } = correction(mentions.stale);
    return {
      ...found,
      ...(willWrite === undefined ? {} : { willWrite }),
      ...mentions,
      ...(correctWith === undefined ? {} : { correctWith }),
      needsOperator: [...sandboxToDo, ...correcting],
      status: "pending",
      message:
        `Dry run: upgrading ${moving} has ${pending.length} pending migration${pending.length === 1 ? "" : "s"}. Nothing was written. ` +
        `Read the upgrade notes${willWrite === undefined ? "" : " and the root files the apply writes"}, ${next}`,
    };
  }

  const result = await runMigrations(registry, context, {
    applied: state.migrations,
    engineVersion: input.engineVersion,
    record: (id) => {
      recordMigration(input.rootDir, id);
    },
  });
  const changed = result.applied.flatMap((item) => item.outcome.changed);
  const needsOperator = result.applied.flatMap((item) => item.outcome.needsOperator);
  const applied = result.applied.map((item) => ({ id: item.id, version: item.version }));

  if (result.failed) {
    return {
      ...found,
      status: "failed",
      applied,
      changed,
      needsOperator: [
        ...sandboxToDo,
        ...needsOperator,
        `Migration ${result.failed.id} failed: ${result.failed.message}`,
        "The ids recorded so far stay recorded and the engine version is not updated. Fix the cause and run upgrade again: it continues at the failed migration.",
      ],
      failed: { ...result.failed, notRun: result.notRun },
      message: `Migration ${result.failed.id} failed, so the upgrade stopped there. ${applied.length} migration${applied.length === 1 ? "" : "s"} before it applied and stay recorded.`,
    };
  }

  const follow: string[] = [];
  let removedWrappers: string[] | undefined;
  const recorded = existsSync(join(input.rootDir, INSTANCE_FILE));
  if (recorded) {
    writeEngineState(input.rootDir, { version: input.engineVersion, migrations: readEngineState(input.rootDir).migrations });
    changed.push(`${INSTANCE_FILE} (engine ${input.engineVersion} recorded)`);
  } else {
    follow.push(`${INSTANCE_FILE} does not exist, so engine ${input.engineVersion} could not be recorded. Create a workspace (workspace-init) and run upgrade again.`);
  }
  if (recorded && input.command && input.rootFiles) {
    try {
      const files = await input.rootFiles.write();
      changed.push(...files.written);
      removedWrappers = files.removedWrappers;
      follow.push(...files.needsOperator);
    } catch (error) {
      follow.push(`The root files could not be written: ${(error as Error).message} Run gen-init-files and sync-wrappers with the command of engine ${input.engineVersion}.`);
    }
  }
  const mentions: { stale?: LiveMentions[]; records?: StaleRecords[] } = listsStale && recorded ? await staleEngineMentions(input, new Set(changed)) : {};
  if (notes.length > 0) follow.push(`Read the upgrade notes for ${notes.map((note) => note.version).join(", ")} (in this report, and in ${UPGRADE_NOTES_FILE}) and do what they ask.`);
  if (input.command) {
    follow.push("Start a new agent session, so that the host loads the new hooks and init files.");
    if (order > 0 && existsSync(join(input.rootDir, ENGINE_FOLDER, state.version))) follow.push(oldFolderSentence(state.version, mentions.stale));
  }
  if (commitMessage !== undefined) follow.push(`Review the changes with git status and git diff, then commit them yourself with a message such as: ${commitMessage}`);

  const { correctWith, needsOperator: correcting } = correction(mentions.stale);
  return {
    ...found,
    ...mentions,
    ...(correctWith === undefined ? {} : { correctWith }),
    status: "applied",
    applied,
    changed,
    needsOperator: [...sandboxToDo, ...needsOperator, ...follow, ...correcting],
    ...(commitMessage === undefined ? {} : { commitMessage }),
    ...(removedWrappers === undefined ? {} : { removedWrappers }),
    message: `Upgraded ${moving}: ${applied.length} migration${applied.length === 1 ? "" : "s"} applied.${hasGit ? " Nothing was committed." : ""}`,
  };
}

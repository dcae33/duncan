import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { currentBootId } from "../heavy/registry.js";
import { HEAVY_JOBS_DIR_ENV } from "../heavy/settings.js";
import { removeLeftSessionFolders, sessionFolderPrefix } from "../models/session.js";
import { STARTED_SESSION_VARIABLE } from "../tests-for/send-back.js";
import { isFullDisk, replacePlain } from "../utils/plain-write.js";
import { interruption, killGroup, trackGroup, untrackGroup } from "../utils/process-group.js";
import { RUN_FILE, SESSION_FOLDERS_PARENT } from "../utils/session-folders.js";
import { bubblewrapCommand, makeEmptyFile } from "./bubblewrap.js";
import { sandboxEnvironment } from "./environment.js";
import { emptyInCopy, withHidden } from "./hidden.js";
import { describeSandbox, machineFacts, makeSandboxFolders, realPathOf } from "./rules.js";
import { installStanding, trialSentence } from "./setting.js";

/** A command of Duncan's own run in a sandbox of its own, made by the parts every session's is made of. It is no session. */

/** The command was not started, so nothing may be read from how it ended. */
export class SandboxNotBuilt extends Error {}

/** What the command sees beside the system, its programs and a temporary folder that is its home too. */
export interface CommandView {
  workingFolder: string;
  isReadOnly?: boolean;
  writable?: readonly string[];
  readable?: readonly string[];
  /** A copy of the runner's own, thrown away afterwards: its listed files are emptied in it. No other folder is written to for them. */
  ownCopy?: string;
  /** Variables beside the short list every session gets. */
  environment?: Record<string, string>;
  /** For a read of Duncan's own that has to see files of the secrets list as they are. */
  isShowingSecrets?: boolean;
}

export interface CommandRun {
  timeoutMs: number;
  pidFile?: string;
  output: (chunk: Buffer, stream: "stdout" | "stderr") => void;
}

export interface CommandEnd {
  /** Null when a signal ended the command. */
  exitCode: number | null;
  timedOut: boolean;
  spawnError?: string;
  /** The files of the runner's own copy that were empty to a command inside, for their names. */
  emptied?: readonly string[];
}

const HOME_INSIDE = "/tmp";

/** Says on a pipe of its own that the sandbox stands, then becomes the command. */
const STARTED = 'echo >&3; exec "$@" 3>&-';

interface Spawned {
  argv: string[];
  environment: NodeJS.ProcessEnv;
}

interface Inside extends Spawned {
  emptied: readonly string[];
}

function spawnCommand({ argv, environment }: Spawned, cwd: string, run: CommandRun, started?: () => void): Promise<CommandEnd> {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: environment,
      stdio: ["ignore", "pipe", "pipe", ...(started === undefined ? [] : (["pipe"] as const))],
      detached: true,
    });
    let timedOut = false;
    child.stdout?.on("data", (chunk: Buffer) => run.output(chunk, "stdout"));
    child.stderr?.on("data", (chunk: Buffer) => run.output(chunk, "stderr"));
    if (started !== undefined) child.stdio[3]?.on("data", started);

    const group = child.pid;
    if (group !== undefined) void trackGroup(group, run.pidFile);

    const timer = setTimeout(() => {
      timedOut = true;
      // The whole group: a test runner's children would otherwise hold the pipes open past the timeout.
      if (group !== undefined) void killGroup(group);
    }, run.timeoutMs);

    const finish = async (end: Omit<CommandEnd, "timedOut">): Promise<void> => {
      clearTimeout(timer);
      if (group !== undefined) await untrackGroup(group, run.pidFile);
      resolve({ ...end, timedOut });
    };
    child.on("error", (error) => void finish({ exitCode: null, spawnError: error.message }));
    child.on("close", (exitCode) => void finish({ exitCode }));
  });
}

/** The sandbox of one command, its own folder outside among what it is made of. */
async function commandInside(command: readonly string[], view: CommandView, own: string, program: string): Promise<Inside> {
  const environment = sandboxEnvironment({ starter: process.env, ...(view.environment === undefined ? {} : { job: view.environment }) });
  // A project's own tests must find no mark of a session.
  delete environment[STARTED_SESSION_VARIABLE];
  const description = describeSandbox(
    undefined,
    {
      workingFolder: view.workingFolder,
      writesWorkingFolder: view.isReadOnly !== true,
      ...(view.writable === undefined ? {} : { writable: view.writable }),
      ...(view.readable === undefined ? {} : { readable: view.readable }),
      withoutInstall: true,
      isCommand: true,
      sessionFolder: own,
      signIn: "subscription",
      environment,
    },
    machineFacts(process.env, HOME_INSIDE),
  );
  delete description.environment[HEAVY_JOBS_DIR_ENV];
  let emptied: string[] = [];
  const emptying = (found: string[]): string[] => {
    if (view.ownCopy === undefined) return found;
    const sifted = emptyInCopy(found, view.ownCopy);
    emptied = sifted.emptied;
    return sifted.laid;
  };
  const searched = view.isShowingSecrets === true ? description : withHidden(description, undefined, emptying);
  await makeSandboxFolders(searched);
  const written = searched.paths.filter((entry) => entry.access === "writable" && entry.from === undefined).map((entry) => entry.path);
  replacePlain(join(own, RUN_FILE), JSON.stringify({ written, repositories: [], boot: currentBootId() }));
  const made = bubblewrapCommand(searched, ["/bin/sh", "-c", STARTED, "sh", ...command], { program, emptyFile: makeEmptyFile(own) });
  return { argv: made.argv, environment: made.environment, emptied };
}

/** Run a command inside and wait for it and all it started to end. Where the sandbox cannot be built nothing runs. */
export async function runSandboxed(command: readonly string[], view: CommandView, run: CommandRun): Promise<CommandEnd> {
  const standing = installStanding();
  if (standing.kind === "trial") throw new SandboxNotBuilt(trialSentence(standing));
  await removeLeftSessionFolders();
  const own = await mkdtemp(join(SESSION_FOLDERS_PARENT, sessionFolderPrefix()));
  try {
    let inside: Inside;
    try {
      inside = await commandInside(command, view, own, String(standing.program));
    } catch (error) {
      // The machine's fault and not the sandbox's, so whoever asked goes on.
      if (isFullDisk(error)) throw error;
      throw new SandboxNotBuilt(`the sandbox could not be built: ${(error as Error).message}`);
    }
    // Nothing is awaited between this look and the group being tracked, so no stop falls between.
    if (interruption.requested) return { exitCode: null, timedOut: false };
    let isStarted = false;
    let complaint = "";
    const end = await spawnCommand(
      inside,
      realPathOf(view.workingFolder),
      {
        ...run,
        output: (chunk, stream) => {
          if (!isStarted && stream === "stderr" && complaint.length < 4096) complaint += chunk.toString("utf-8");
          run.output(chunk, stream);
        },
      },
      () => (isStarted = true),
    );
    const isStopped = end.timedOut || interruption.requested || (end.exitCode === null && end.spawnError === undefined);
    if (!isStarted && !isStopped) throw new SandboxNotBuilt(`the sandbox could not be built: ${end.spawnError ?? (complaint.trim().split("\n")[0] || `it ended with ${end.exitCode}`)}`);
    return { ...end, emptied: inside.emptied };
  } finally {
    // What cannot go now is cleared by a later start, once this process has ended.
    await rm(own, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The same command outside, with the starter's own environment: for the product's tests alone. */
export const runOpen = (command: readonly string[], workingFolder: string, run: CommandRun, environment: Record<string, string> = {}): Promise<CommandEnd> =>
  spawnCommand({ argv: [...command], environment: { ...process.env, ...environment } }, workingFolder, run);

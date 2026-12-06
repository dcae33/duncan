import { join } from "node:path";
import { LAUNCHER_FILE } from "../self-improving/launcher.js";
import { NightError } from "./paths.js";

/**
 * The scheduler entry, printed and never run. One Windows Task Scheduler task starts the runner inside
 * this WSL distribution at 00:55 every night, and nothing else; the operator runs the create command
 * once and the delete command to take it away. A night whose start was missed is never caught up.
 */

export const TASK_NAME = "duncan night shift";
export const TASK_START_TIME = "00:55";

/** schtasks refuses a /TR command longer than this. */
export const MAX_ACTION_LENGTH = 261;

/** The night script in the engine folder: where the engine is the root the task runs this one path, so the command stays short. */
export const LAUNCHER = join("scripts", "night-shift.sh");

export interface InstallContext {
  /** The config root. */
  rootDir: string;
  /** The engine folder, where the launcher lives; the root when absent. */
  engineDir?: string;
  environment: NodeJS.ProcessEnv;
}

export interface InstallCommands {
  create: string;
  delete: string;
  /** The action the task runs, whose length the scheduler caps. */
  action: string;
  note: string;
}

/** A path as one word for bash: single-quoted, so spaces survive. */
export const bashQuote = (path: string): string => `'${path.replace(/'/g, `'\\''`)}'`;

export function nightShiftInstall(context: InstallContext): InstallCommands {
  const distribution = context.environment.WSL_DISTRO_NAME;
  if (distribution === undefined || distribution.trim() === "") {
    throw new NightError("WSL_DISTRO_NAME is not set, so this does not look like a WSL shell. Run night-shift-install from inside the distribution the night should run in.");
  }
  // An install names the launcher at its root, which stays valid when the engine version changes; the night's start is its one word.
  const inInstall = context.engineDir !== undefined && context.engineDir !== context.rootDir;
  // Absolute, so it holds whatever folder the scheduler starts the task in.
  const launcher = inInstall ? join(context.rootDir, LAUNCHER_FILE) : join(context.engineDir ?? context.rootDir, LAUNCHER);
  for (const [name, value] of [["distribution name", distribution], ["launcher path", launcher]] as const) {
    if (value.includes('"')) throw new NightError(`The ${name} holds a double quote, which the scheduler command cannot carry: ${value}`);
  }

  const distributionArgument = /\s/.test(distribution) ? `\\"${distribution}\\"` : distribution;
  const action = `wsl.exe -d ${distributionArgument} -- bash -l ${bashQuote(launcher)}${inInstall ? " night" : ""}`;
  if (action.length > MAX_ACTION_LENGTH) {
    throw new NightError(
      `The scheduler caps a task's command at ${MAX_ACTION_LENGTH} characters and this one is ${action.length}: the launcher path ${launcher} is too long. ` +
        "Clone the repository to a shorter path, or give the distribution a shorter name.",
    );
  }
  return {
    create: `schtasks /Create /TN "${TASK_NAME}" /SC DAILY /ST ${TASK_START_TIME} /F /TR "${action}"`,
    delete: `schtasks /Delete /TN "${TASK_NAME}" /F`,
    action,
    note:
      "Nothing was run. Paste the create command into a Windows cmd prompt, not PowerShell, which escapes quotes differently and can break it, and the delete command to remove the task. " +
      "The task runs only while you are logged on to Windows, which is the Task Scheduler default, and the PC must not be asleep at 00:55. " +
      "The launcher appends the runner's output to nights/runner-launch.log under the night's records root, assistant/night-shift/ unless AI_NIGHT_SHIFT_DIR or nightShiftDir in the root's config.json names another. " +
      "The runner refuses to start outside 00:50 to 07:30, and a night missed because the PC was off is not caught up.",
  };
}

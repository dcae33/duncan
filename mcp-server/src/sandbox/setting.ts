import { INSTALL_LINE, checkSandbox } from "./bubblewrap.js";

/**
 * Whether an install is full or a trial, from the machine alone: full where it can build the sandbox,
 * a trial where it cannot. Nothing a person or an agent writes changes the answer.
 */

/** The file that, until 1.0.14, let a person run sessions outside the sandbox; it is no longer read, only named to the person who still has it. */
export const SANDBOX_SETTING_FILE = "session-sandbox.yaml";

/** The permission rules that guarded the old file until 1.0.14, which the generated settings of an install now lose. */
export const SANDBOX_SETTING_DENIALS: readonly string[] = [`Edit(**/${SANDBOX_SETTING_FILE})`, `Write(**/${SANDBOX_SETTING_FILE})`, `Bash(*${SANDBOX_SETTING_FILE}*)`];

/** A trial's line is the one that makes the install full, where the machine's check has one. */
export type InstallStanding = { kind: "full"; program?: string; version?: string } | { kind: "trial"; reason: string; fullLine?: string; found?: string; versionNeeded?: string };

export type TrialStanding = Extract<InstallStanding, { kind: "trial" }>;

export function installStanding(environment: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): InstallStanding {
  const check = checkSandbox(environment, platform);
  if (check.available) return { kind: "full", ...(check.program === undefined ? {} : { program: check.program }), ...(check.version === undefined ? {} : { version: check.version }) };
  // The check's line installs bubblewrap: it is the whole answer only on Linux where the program is missing; one that is there is named instead, with the version needed where it is too old.
  const isLinux = platform === "linux";
  return { kind: "trial", reason: check.reason ?? "the machine's check gave no reason", ...(isLinux && check.program === undefined ? { fullLine: check.installLine } : {}), ...(isLinux && check.program !== undefined ? { found: check.program } : {}), ...(check.versionNeeded === undefined ? {} : { versionNeeded: check.versionNeeded }) };
}

export const TRIAL_HAS = "the workflow: specs, plans and tasks with their closes and checks, memory, conventions, knowledge, the console's pages, heavy jobs and the tests of a change, and the night's jobs that start no model";

export const TRIAL_LACKS = "everything Duncan starts by itself, a model session: a review, a benchmark, the recall check, the night's model jobs, a compaction's check and the console's sessions";

/** What makes a trial full, with the machine's line for it where the check has one. */
export function becomingFull(standing: TrialStanding): string {
  if (standing.fullLine !== undefined) return `The install becomes full once bubblewrap is installed. Install bubblewrap with: ${standing.fullLine}`;
  if (standing.versionNeeded !== undefined) return `The install becomes full once bubblewrap ${standing.versionNeeded} or later is installed in place of the older one. On Debian and Ubuntu ${INSTALL_LINE} brings the version the system's packages hold; where that one is too old as well, a newer release of the system has it.`;
  if (standing.found !== undefined) return `The install becomes full once ${standing.found} can build a sandbox on this machine: put right what the check found.`;
  return "An install becomes full on Linux with bubblewrap installed.";
}

/** The one sentence with which a trial refuses every session. */
export const trialSentence = (standing: TrialStanding): string =>
  `This install is a trial of Duncan, since this machine cannot build the sandbox: ${standing.reason}. The workflow works here; what Duncan starts by itself, a model session, does not. ${becomingFull(standing)}`;

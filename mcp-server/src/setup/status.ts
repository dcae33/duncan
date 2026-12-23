import { join } from "node:path";
import { partNotUsed } from "../layers.js";
import { readSetupState, SETUP_STATE_PATH, type SetupState } from "./state.js";

/** What the next session would be, in the words the starter refuses a session in. */
export interface SandboxStatus {
  /** Full, or a trial with why, what it has and lacks, and what makes it full. */
  install: string;
  /** Whether this machine can build the sandbox: bubblewrap's version, or the reason it cannot with the line that installs it. */
  machine: string;
  /** What the next session would be. */
  sessions: string;
  /** Only where the file that ran sessions open until 1.0.14 is still there. */
  oldSetting?: string;
}

/** Reads that status; the runner's, so it is handed in. */
export type SandboxStatusOf = (rootDir: string, environment: NodeJS.ProcessEnv) => Promise<SandboxStatus>;

const NOT_LOOKED_AT = `not looked at: ${partNotUsed("models")}`;

/** The status of an engine that cannot start a session: it is said, since a silence would read as a full install. */
const withoutSessions: SandboxStatusOf = async () => ({ install: NOT_LOOKED_AT, machine: NOT_LOOKED_AT, sessions: NOT_LOOKED_AT });

/** The status as the runner reads it, or that nobody looked. */
export const sandboxStatusFrom = (handedIn: SandboxStatusOf | undefined): SandboxStatusOf => handedIn ?? withoutSessions;

/** The setup's state with whether the install is full or a trial, in the words of models-status. */
export type SetupStatus = SetupState & { install: string };

/** What `setup status` answers: the first run reads `install` here and says it once, in its first act. */
export async function setupStatus(rootDir: string, environment: NodeJS.ProcessEnv, sandboxStatus?: SandboxStatusOf): Promise<SetupStatus> {
  return { ...(await readSetupState(join(rootDir, SETUP_STATE_PATH))), install: (await sandboxStatusFrom(sandboxStatus)(rootDir, environment)).install };
}

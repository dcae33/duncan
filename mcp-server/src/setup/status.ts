import { join } from "node:path";
import { sandboxStatus } from "../models/status.js";
import { readSetupState, SETUP_STATE_PATH, type SetupState } from "./state.js";

/** The setup's state with whether the install is full or a trial, in the words of models-status. */
export type SetupStatus = SetupState & { install: string };

/** What `setup status` answers: the first run reads `install` here and says it once, in its first act. */
export async function setupStatus(rootDir: string, environment: NodeJS.ProcessEnv): Promise<SetupStatus> {
  return { ...(await readSetupState(join(rootDir, SETUP_STATE_PATH))), install: sandboxStatus(rootDir, environment).install };
}

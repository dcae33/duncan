import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { readModelSetting, type WorkspaceFolder } from "../workspaces/model-setting.js";
import { claudeAdapter } from "./claude-adapter.js";
import { CredentialError, readCredential } from "./credential.js";
import { holdFinding } from "./hold.js";
import { limitProblem } from "./spending.js";

/**
 * Whether a session of an install could start, as far as that can be seen without starting one: a
 * sign-in that has run out looks like any other.
 */

/** What is missing, and what the person does about it. */
export interface NotReady {
  missing: string;
  todo: string;
}

const SIGN_IN = "In this install's account, start the vendor's command line in a terminal and sign in there, or name a key of your own.";
const MEND = "Mend this in this install's account, then load this page again.";
const LIFT = "Look at it, then run models-setup again in this install's account to lift the hold, and load this page again.";
const INSTALL = "In this install's account, install it where the host finds it on its path, then load this page again.";

/** Whether the vendor's file of the sign-in is there and holds something. It is looked at and never opened. */
function hasSignInFile(environment: NodeJS.ProcessEnv): boolean {
  const { folderVariable, folderInHome, signIn } = claudeAdapter.files;
  const configured = environment[folderVariable];
  // As the sandbox takes it: a relative path names no folder.
  const folder = configured !== undefined && isAbsolute(configured) ? configured : join(environment.HOME || homedir(), folderInHome);
  try {
    const file = statSync(join(folder, signIn));
    return file.isFile() && file.size > 0;
  } catch {
    return false;
  }
}

/** Whether the program the host starts is there: a path as it is, a bare name by the host's own path. */
function hasProgram(program: string, environment: NodeJS.ProcessEnv): boolean {
  const named = isAbsolute(program) ? [program] : (environment.PATH ?? "").split(delimiter).filter((folder) => folder !== "").map((folder) => join(folder, program));
  return named.some((path) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${text.endsWith(".") ? "" : "."}`;

export function missingForASession(install: { rootDir: string; workspaces: readonly WorkspaceFolder[] }, environment: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, program: string = claudeAdapter.files.program): NotReady | undefined {
  const { setting, problems } = readModelSetting(install.rootDir, install.workspaces);
  if (setting === null) return { missing: sentence(`the model setting cannot be used: ${problems.join("; ")}`), todo: MEND };
  const held = holdFinding(install.rootDir);
  if (held !== undefined) return { missing: `Model sessions are on hold: ${held}`, todo: LIFT };
  if (!hasProgram(program, environment)) return { missing: "The vendor's command line is not on the path of this host.", todo: INSTALL };
  if (setting.signIn === "subscription") {
    // On macOS the vendor keeps the sign-in where it cannot be looked for.
    if (platform === "darwin" || hasSignInFile(environment)) return undefined;
    return { missing: "This install's account has no sign-in of the vendor's command line.", todo: SIGN_IN };
  }
  try {
    if (setting.credentialFile !== undefined) readCredential(setting.credentialFile, [install.rootDir, ...install.workspaces.map((workspace) => workspace.dir)]);
  } catch (error) {
    if (!(error instanceof CredentialError)) throw error;
    // The reader names the file, which a page does not.
    return { missing: error.message.replace(` ${String(setting.credentialFile)}`, ""), todo: MEND };
  }
  const limit = limitProblem(install.rootDir, setting.signIn);
  return limit === undefined ? undefined : { missing: sentence(limit), todo: MEND };
}

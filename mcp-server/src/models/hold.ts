import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The stop put on every model session when one was found signed in with something other than the
 * install's setting. It is machine data of the install and stays until the operator sets the models up again.
 */

export interface Hold {
  /** ISO time. */
  at: string;
  expected: string;
  found: string;
  /** Which run it was. */
  run: string;
}

export const holdPath = (rootDir: string): string => join(rootDir, "assistant", "models", "hold.json");

/** The holds of this process that could not be written yet: they hold here all the same. */
const unwritten = new Map<string, Hold>();

export function writeHold(rootDir: string, hold: Hold): void {
  unwritten.set(rootDir, hold);
  const path = holdPath(rootDir);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(hold, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
  unwritten.delete(rootDir);
}

const said = (hold: Hold): string => `on ${hold.at} the session ${hold.run} used ${hold.found} where ${hold.expected} was expected.`;

/** Why no session may start, in a line, or undefined when nothing holds them. A file that cannot be read holds as well. */
export function holdReason(rootDir: string): string | undefined {
  const path = holdPath(rootDir);
  const after = `Look at it, then run models-setup again to lift the hold in ${path}`;
  const kept = unwritten.get(rootDir);
  if (kept !== undefined) {
    try {
      // Once it is in its file, whoever sets the models up again can lift it.
      writeHold(rootDir, kept);
    } catch {
      return `${said(kept)} ${after}`;
    }
  }
  if (!existsSync(path)) return undefined;
  try {
    return `${said(JSON.parse(readFileSync(path, "utf-8")) as Hold)} ${after}`;
  } catch {
    return `a session was found with the wrong sign-in, and the record of it cannot be read. ${after}`;
  }
}

/** Whether there was a hold to lift. */
export function liftHold(rootDir: string): boolean {
  const path = holdPath(rootDir);
  const isHeld = existsSync(path);
  rmSync(path, { force: true });
  unwritten.delete(rootDir);
  return isHeld;
}

import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";

/**
 * The credential of a key or a gateway, read from the one file its owner keeps it in. A refusal names
 * the path and the reason and never any part of the content.
 */

export class CredentialError extends Error {}

/** What stands in a text where the credential was. */
export const HIDDEN_CREDENTIAL = "[credential]";

export interface Credential {
  value: string;
  /** The file itself, when the path given is a link to it. */
  realPath: string;
}

export const isInside = (folder: string, path: string): boolean => {
  const inside = relative(folder, path);
  return inside === "" || (!inside.startsWith("..") && !isAbsolute(inside));
};

function realPathOf(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** A file outside the folders given that this account owns and no other may read or write, whole; `refuse` words why not. */
export function readOwnedFile(path: string, outside: readonly string[], refuse: (why: string) => Error): { text: string; realPath: string } {
  const realPath = realPathOf(path);
  if (realPath === undefined) throw refuse("does not exist");
  if (outside.some((folder) => isInside(realPathOf(folder) ?? folder, realPath))) throw refuse("is inside the install or a workspace; keep it outside both");

  let descriptor: number | undefined;
  try {
    // Without the second flag the opening of a named pipe waits for a writer that may never come.
    descriptor = openSync(realPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    const stats = fstatSync(descriptor);
    if (!stats.isFile()) throw refuse("is not a file");
    if ((stats.mode & 0o066) !== 0 || stats.uid !== process.getuid?.()) throw refuse("may be read or written by another user of this machine; make it yours alone with chmod 600");
    return { text: readFileSync(descriptor, "utf-8"), realPath };
  } catch (error) {
    // A fault of the system carries a code; a refusal of this function does not.
    throw (error as NodeJS.ErrnoException).code === undefined ? error : refuse("cannot be read");
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** The one line of such a file, without the newline that ends it. */
export function readOwnedLine(path: string, outside: readonly string[], refuse: (why: string) => Error): { value: string; realPath: string } {
  const { text, realPath } = readOwnedFile(path, outside, refuse);
  const value = text.replace(/\r?\n$/, "");
  if (value.trim() === "") throw refuse("is empty");
  if (/[\r\n]/.test(value)) throw refuse("holds more than one line");
  return { value, realPath };
}

/** The credential in a file, which must be outside the folders given: the install and its workspaces. */
export function readCredential(path: string, outside: readonly string[]): Credential {
  return readOwnedLine(path, outside, (why) => new CredentialError(`The credential file ${path} ${why}.`));
}

/** The text with the credential replaced, also where a JSON string spells it differently. */
export function hideCredential(text: string, credential: string): string {
  return [credential, JSON.stringify(credential).slice(1, -1)].reduce((hidden, spelling) => hidden.split(spelling).join(HIDDEN_CREDENTIAL), text);
}

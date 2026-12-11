import { closeSync, fstatSync, openSync, readFileSync, realpathSync } from "node:fs";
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

const isInside = (folder: string, path: string): boolean => {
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

/** The credential in a file, which must be outside the folders given: the install and its workspaces. */
export function readCredential(path: string, outside: readonly string[]): Credential {
  const refuse = (why: string): CredentialError => new CredentialError(`The credential file ${path} ${why}.`);
  const realPath = realPathOf(path);
  if (realPath === undefined) throw refuse("does not exist");
  if (outside.some((folder) => isInside(realPathOf(folder) ?? folder, realPath))) throw refuse("is inside the install or a workspace; keep it outside both");

  let text: string;
  let descriptor: number | undefined;
  try {
    descriptor = openSync(realPath, "r");
    const stats = fstatSync(descriptor);
    if (!stats.isFile()) throw refuse("is not a file");
    if ((stats.mode & 0o066) !== 0 || stats.uid !== process.getuid?.()) throw refuse("may be read or written by another user of this machine; make it yours alone with chmod 600");
    text = readFileSync(descriptor, "utf-8");
  } catch (error) {
    throw error instanceof CredentialError ? error : refuse("cannot be read");
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }

  const value = text.replace(/\r?\n$/, "");
  if (value.trim() === "") throw refuse("is empty");
  if (/[\r\n]/.test(value)) throw refuse("holds more than one line");
  return { value, realPath };
}

/** The text with the credential replaced, also where a JSON string spells it differently. */
export function hideCredential(text: string, credential: string): string {
  return [credential, JSON.stringify(credential).slice(1, -1)].reduce((hidden, spelling) => hidden.split(spelling).join(HIDDEN_CREDENTIAL), text);
}

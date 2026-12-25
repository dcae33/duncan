import { accessSync, constants, lstatSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { readModelSetting } from "../workspaces/model-setting.js";
import { isSecretFileName } from "../secrets/list.js";
import { hiddenTargets } from "./bubblewrap.js";
import { accessOf, holdFolders, realPathOf, type SandboxDescription, type SandboxInstall } from "./rules.js";

/**
 * The files a sandboxed session sees that it must not read: every file in a visible folder whose name
 * is on the list of secrets files, and the credential file of the model setting. The whole list holds
 * here, whatever a person lifted on their own instance: lifting is for their own sessions. Names are
 * read, never contents, and no link is followed out of a folder.
 */

/** Git's own folder: its names are git's (a branch can be named like a key file), and hiding one would break the repository. */
const SKIPPED_FOLDERS = new Set([".git"]);

/** The system's folders are not walked: their files are root's, the certificates there carry listed names and are needed, and a private key there is closed to a user. */
const SYSTEM_PREFIXES = ["/usr", "/etc", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

function isEnterable(folder: string): boolean {
  try {
    accessSync(folder, constants.X_OK);
    return statSync(folder).isDirectory();
  } catch {
    return false;
  }
}

/** Each listed file under a folder, as the session sees it: the folder outside is read, and every name is given at its inside place. */
function walk(outside: string, inside: string, otherEntries: ReadonlySet<string>, found: string[]): void {
  let entries;
  try {
    entries = readdirSync(outside, { withFileTypes: true });
  } catch {
    // Its files can still be read by name, so the folder is hidden whole.
    if (isEnterable(outside)) found.push(inside);
    return;
  }
  for (const entry of entries) {
    const insidePath = join(inside, entry.name);
    // Another entry of the description is laid here and walked on its own.
    if (otherEntries.has(insidePath)) continue;
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) walk(join(outside, entry.name), insidePath, otherEntries, found);
    } else if (isSecretFileName(entry.name)) {
      found.push(insidePath);
    }
  }
}

/** The listed files a description lets a session see, and the credential file wherever it is seen. */
export function findHidden(description: SandboxDescription, credentialFile?: string): string[] {
  const found: string[] = [];
  // A folder laid on itself is walked with what holds it.
  const entries = description.paths.filter((entry) => entry.pin === undefined);
  const laid = new Set(entries.map((entry) => entry.path));
  for (const entry of entries) {
    if (SYSTEM_PREFIXES.some((prefix) => isWithin(entry.path, prefix))) continue;
    const outside = entry.from ?? entry.path;
    let isFolder: boolean;
    try {
      isFolder = lstatSync(outside).isDirectory();
    } catch {
      continue;
    }
    if (isFolder) walk(outside, entry.path, new Set([...laid].filter((path) => path !== entry.path && isWithin(path, entry.path))), found);
    else if (isSecretFileName(basename(entry.path))) found.push(entry.path);
  }
  if (credentialFile !== undefined) {
    for (const path of new Set([resolve(credentialFile), realPathOf(credentialFile)])) {
      if (accessOf({ ...description, hidden: [] }, path) !== "absent") found.push(path);
    }
  }
  return [...new Set(found)].sort();
}

/** The description with its hidden files, the credential file taken from the install's model setting. */
export function withHidden(description: SandboxDescription, install: SandboxInstall | undefined): SandboxDescription {
  const credentialFile = install === undefined ? undefined : readModelSetting(install.rootDir, install.workspaces).setting?.credentialFile;
  const found = { ...description, hidden: findHidden(description, credentialFile) };
  return holdFolders(found, [...found.hidden, ...hiddenTargets(found)]);
}

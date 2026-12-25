import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../utils/run-git.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { RULES_FOLDER } from "./load.js";
import { CONVENTIONS, MEMORY, noteRefusal, type MoveFault, type Underway } from "./move-changes.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The check a note of a move under way passes before anything is put back from it. A move begins only
 * after all it changes is committed, so each text the note says a file had is the text HEAD holds.
 */

const REPORTS = "reports";

/** One of the five kinds of file a move writes, from the workspace's folder, in its plain form: memory/CORE.md is one of memory/*.md. */
export function isMoveFile(file: string): boolean {
  if (file.includes("\\")) return false;
  const parts = file.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return false;
  const name = parts[parts.length - 1];
  if (!name.endsWith(".md")) return false;
  if (file === CONVENTIONS) return true;
  if (parts.length === 2) return parts[0] === MEMORY || parts[0] === REPORTS;
  return parts.length === 3 && parts[0] === MEMORY && parts[1] === RULES_FOLDER;
}

/** Whether a part of the path below the workspace's resolved folder, the file included, is a link. */
function passesLink(folder: string, file: string): boolean {
  let path = realpathSync(folder);
  for (const part of file.split("/")) {
    path = join(path, part);
    try {
      if (lstatSync(path).isSymbolicLink()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** The ids under which git may hold a text for that path: with the repository's own handling of line ends, and as it stands, since git leaves the CRLF of a file that was committed with it. */
async function storedIds(folder: string, file: string, text: string): Promise<string[]> {
  const scratch = mkdtempSync(join(tmpdir(), "duncan-move-note-"));
  try {
    const textFile = join(scratch, "text");
    writePlain(textFile, text);
    const ids = await Promise.all([git(folder, ["hash-object", `--path=${file}`, textFile]), git(folder, ["hash-object", "--no-filters", textFile])]);
    return ids.map((id) => id.trim());
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const idInHead = (folder: string, file: string): Promise<string | undefined> =>
  git(folder, ["rev-parse", "--verify", "--quiet", `HEAD:./${file}`]).then((id) => id.trim(), () => undefined);

/** The first reason not to put back from the note, or nothing when every change passes; it writes nothing. */
export async function noteFault(note: Underway, instance: LoadedInstance): Promise<MoveFault | undefined> {
  const workspace = instance.workspaces.find(({ name }) => name === note.workspace);
  if (workspace === undefined) return noteRefusal(`names the workspace ${note.workspace}, which is not mounted`);
  const folder = workspace.personalDir;
  for (const { file } of note.changes) {
    if (!isMoveFile(file) || passesLink(folder, file)) return noteRefusal(`names ${file}, a file no move writes`);
  }
  const head = await git(folder, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "");
  if (head.trim() === "") return noteRefusal(`speaks of the workspace ${note.workspace}, whose repository has no commit, so no text it names is held by HEAD`);
  for (const { file, was } of note.changes) {
    const inHead = await idInHead(folder, file);
    const isHeld = was === undefined ? inHead === undefined : inHead !== undefined && (await storedIds(folder, file, was)).includes(inHead);
    if (!isHeld) return noteRefusal(`names ${file} with a text the HEAD of the workspace ${note.workspace} does not hold`);
  }
  return undefined;
}

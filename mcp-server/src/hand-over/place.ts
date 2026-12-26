import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fchmodSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { isFormId } from "./forms.js";

/** The folder two installs share: what of it is taken, and how a form is written there whole or not at all. */

export type Side = "requests" | "results";

/** A folder or a file that is not taken, with what to do. */
export class PlaceError extends Error {}

const stateOf = (path: string): Stats | undefined => lstatSync(path, { throwIfNoEntry: false });

/** Refuse a folder that another account could reach, or that is not where it says it is. The answer says what could not be checked. */
export function checkFolder(folder: string, platform: NodeJS.Platform = process.platform): { note?: string } {
  const state = statSync(folder, { throwIfNoEntry: false });
  if (state === undefined) throw new PlaceError(`The folder ${folder} is not there. Make it, or correct the path in config.json.`);
  if (!state.isDirectory()) throw new PlaceError(`${folder} is not a folder. Name a folder in config.json.`);
  const real = realpathSync(folder);
  if (real !== resolve(folder)) throw new PlaceError(`${folder} is a link or lies behind one. Write the real path in config.json: ${real}`);
  const sides = (["requests", "results"] as const).map((side) => join(folder, side));
  for (const path of sides) {
    const side = stateOf(path);
    if (side !== undefined && !side.isDirectory()) throw new PlaceError(`${path} is a link or no folder. Take it away; a folder of that name is made at the next hand-over.`);
  }
  if (platform === "win32") return { note: `On Windows it cannot be checked who else may read ${folder}.` };
  for (const path of [folder, ...sides]) {
    const mode = stateOf(path)?.mode;
    if (mode !== undefined && (mode & 0o007) !== 0) throw new PlaceError(`Every account of this machine may reach ${path}. Take the right of others away: chmod o-rwx ${path}. A Windows drive seen from WSL cannot be closed this way.`);
  }
  return {};
}

/** The steps of one write, handed in so that a stop can be played after each. */
export interface WriteSteps {
  open(path: string): number;
  write(file: number, bytes: Buffer): void;
  /** The group may read and others not, whatever the umask. */
  closeToOthers(file: number): void;
  flush(file: number): void;
  close(file: number): void;
  /** A hard link fails when the name is taken, where a rename would write over it. */
  link(from: string, to: string): void;
  remove(path: string): void;
}

export const FILE_STEPS: WriteSteps = {
  open: (path) => openSync(path, "wx", 0o600),
  write: (file, bytes) => writeFileSync(file, bytes),
  closeToOthers: (file) => fchmodSync(file, 0o640),
  flush: (file) => fsyncSync(file),
  close: (file) => closeSync(file),
  link: (from, to) => linkSync(from, to),
  remove: (path) => rmSync(path, { force: true }),
};

const NO_HARD_LINKS = new Set(["EPERM", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV"]);

export const formFile = (folder: string, side: Side, id: string): string => join(folder, side, `${id}.json`);

/** `there` means the same bytes stood at the name already, which counts as handed over. */
export function writeForm(folder: string, side: Side, id: string, text: string, steps: WriteSteps = FILE_STEPS): "written" | "there" {
  if (!isFormId(id)) throw new PlaceError("A form is written under its id, and this is none.");
  checkFolder(folder);
  const into = join(folder, side);
  if (stateOf(into) === undefined) {
    mkdirSync(into, { recursive: true });
    // What the shared folder gives its group, its parts give too.
    chmodSync(into, (statSync(folder).mode & 0o2070) | 0o700);
  }
  for (const name of readdirSync(into)) if (name.startsWith(`.${id}.`) && name.endsWith(".part")) steps.remove(join(into, name));
  const path = formFile(folder, side, id);
  const bytes = Buffer.from(text, "utf-8");
  const beside = join(into, `.${id}.${randomBytes(6).toString("hex")}.part`);
  const file = steps.open(beside);
  try {
    try {
      steps.write(file, bytes);
      steps.closeToOthers(file);
      steps.flush(file);
    } finally {
      steps.close(file);
    }
    try {
      steps.link(beside, path);
      return "written";
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== undefined && NO_HARD_LINKS.has(code)) throw new PlaceError(`The file system of ${folder} takes no hard links, without which a file cannot be written whole or not at all. Share a folder of another file system.`);
      if (code !== "EEXIST") throw error;
      if (stateOf(path)?.isFile() === true && readFileSync(path).equals(bytes)) return "there";
      throw new PlaceError(`${path} is there already and holds something else. It is left as it is.`);
    }
  } finally {
    steps.remove(beside);
  }
}

/** The ids of the forms of one side, a half-written one never among them. */
export function listForms(folder: string, side: Side): string[] {
  let names: string[];
  try {
    names = readdirSync(join(folder, side));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => name.endsWith(".json") && isFormId(name.slice(0, -5))).map((name) => name.slice(0, -5)).sort();
}

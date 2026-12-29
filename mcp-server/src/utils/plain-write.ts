import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { appendFile, open, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

/**
 * How a program outside a session writes at a path a session can write. The last part of the path is
 * never followed: a link that stands there is taken away and a plain file made in its place, and what
 * it led to is not touched. The check and the opening are one step, since a session may be running.
 */

export class NotPlainPlace extends Error {
  constructor(readonly path: string) {
    super(`${path} is not a plain place to write to, so nothing is written there`);
  }
}

export const isFullDisk = (error: unknown): boolean => ["ENOSPC", "EDQUOT"].includes((error as NodeJS.ErrnoException).code ?? "");

export interface PlainPlace {
  /** The folder the file has to really lie in: a folder on the way that leads out of it is refused, and one that is missing is made. */
  within?: string;
  mode?: number;
}

export interface Written extends PlainPlace {
  /** On the disk before the call returns. */
  flush?: boolean;
}

export interface Replaced extends Written {
  /** The mode is given exactly, whatever the umask. */
  exactMode?: boolean;
  /** A word in the name of the file beside, by which what a stop leaves behind is known. */
  mark?: string;
  /** Asked between the writing and the rename; what it throws leaves the file as it was. */
  ready?: () => void;
}

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** The path as it may be written, with the folders on the way from `within` looked at one by one. */
function inPlace(path: string, within: string | undefined): string {
  if (within === undefined) return path;
  const top = realpathSync(within);
  const parts = relative(resolve(within), resolve(path)).split(sep);
  if (parts[0] === "..") throw new NotPlainPlace(path);
  let folder = top;
  for (const part of parts.slice(0, -1)) {
    const next = join(folder, part);
    const found = lstatSync(next, { throwIfNoEntry: false });
    if (found === undefined) mkdirSync(next);
    folder = found?.isSymbolicLink() === true ? realpathSync(next) : next;
    if (!isWithin(folder, top) || lstatSync(folder).isDirectory() !== true) throw new NotPlainPlace(path);
  }
  return join(folder, basename(path));
}

const NEVER_FOLLOWED = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** What an open answers for a link, a pipe nobody reads and a folder. */
const NOT_PLAIN_CODES = new Set(["ELOOP", "EMLINK", "ENXIO", "EISDIR"]);

/** Take away what is no plain file at the path, so that one can be made there; a folder stays. */
function clearAway(path: string): void {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (found?.isDirectory() === true) throw new NotPlainPlace(path);
  if (found === undefined || found.isFile()) return;
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function openPlain(path: string, flags: number, mode: number): number {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      const descriptor = openSync(path, flags | NEVER_FOLLOWED, mode);
      if (fstatSync(descriptor).isFile()) return descriptor;
      closeSync(descriptor);
    } catch (error) {
      if (!NOT_PLAIN_CODES.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
    clearAway(path);
  }
  throw new NotPlainPlace(path);
}

function put(path: string, content: string | Uint8Array, flags: number, place: Written): void {
  const descriptor = openPlain(inPlace(path, place.within), flags, place.mode ?? 0o666);
  try {
    writeFileSync(descriptor, content);
    if (place.flush === true) fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Write a file whole. */
export function writePlain(path: string, content: string | Uint8Array, place: PlainPlace = {}): void {
  put(path, content, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, place);
}

/** Add to the end of a file, which is made when it is not there. */
export function appendPlain(path: string, content: string | Uint8Array, place: Written = {}): void {
  put(path, content, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND, place);
}

/** As appendPlain, for a caller that must not hold the process while a large batch is written. */
export async function appendPlainLater(path: string, content: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    let file: FileHandle | undefined;
    try {
      file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | NEVER_FOLLOWED);
      if ((await file.stat()).isFile()) return await appendFile(file, content, "utf-8");
    } catch (error) {
      if (!NOT_PLAIN_CODES.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
    } finally {
      await file?.close();
    }
    clearAway(path);
  }
  throw new NotPlainPlace(path);
}

/** Write a new file beside and rename it over the path, so that no reader sees half of it. The new file is made so that nothing can stand there before. */
export function replacePlain(path: string, content: string | Uint8Array, place: Replaced = {}): void {
  const target = inPlace(path, place.within);
  const beside = `${target}.${process.pid}.${randomBytes(4).toString("hex")}${place.mark === undefined ? "" : `.${place.mark}`}.tmp`;
  try {
    const descriptor = openSync(beside, "wx", place.mode ?? 0o666);
    try {
      if (place.exactMode === true && place.mode !== undefined) fchmodSync(descriptor, place.mode);
      writeFileSync(descriptor, content);
      if (place.flush === true) fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    place.ready?.();
    renameSync(beside, target);
  } finally {
    rmSync(beside, { force: true });
  }
}

import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

/**
 * How a program outside a session reads a file a session can write, before it may wait for anything: a
 * pipe, a socket, a device and a file of no sane size are not read.
 */

export class NotPlainFile extends Error {
  readonly code = "NOTPLAIN";
  constructor(readonly path: string) {
    super(`${path} is not a plain file of a size that is read`);
  }
}

export const LARGEST_READ_BYTES = 1024 * 1024;

export interface PlainRead {
  follow?: boolean;
  /** The most that is read; a file with more past `from` is not read at all. */
  limit?: number;
  /** Where the read starts; past the end it starts at the beginning. */
  from?: number;
}

export function readPlainBytes(path: string, { follow = false, limit = LARGEST_READ_BYTES, from = 0 }: PlainRead = {}): { bytes: Buffer; start: number } {
  const file = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (follow ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const found = fstatSync(file);
    const start = from > found.size ? 0 : from;
    if (!found.isFile() || found.size - start > limit) throw new NotPlainFile(path);
    const bytes = Buffer.alloc(found.size - start);
    let read = 0;
    while (read < bytes.length) {
      const taken = readSync(file, bytes, read, bytes.length - read, start + read);
      if (taken === 0) break;
      read += taken;
    }
    return { bytes: bytes.subarray(0, read), start };
  } finally {
    closeSync(file);
  }
}

export const readPlain = (path: string, how: PlainRead = {}): string => readPlainBytes(path, how).bytes.toString("utf-8");

export const LARGEST_INSTALL_TEXT_BYTES = 64 * LARGEST_READ_BYTES;

/** A text of the install, such as a workspace's: a session may have written it, so a pipe is refused; a link is the person's way to keep it elsewhere. */
export const readInstallText = (path: string): string => readPlain(path, { follow: true, limit: LARGEST_INSTALL_TEXT_BYTES });

/** For a caller that shares its file with another command: the reading stays a step of its own, as with the readers of utils/files. */
export const readInstallTextLater = async (path: string): Promise<string> => readInstallText(path);

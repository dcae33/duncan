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

export function readPlain(path: string, { follow = false, limit = LARGEST_READ_BYTES }: { follow?: boolean; limit?: number } = {}): string {
  const file = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (follow ? 0 : (constants.O_NOFOLLOW ?? 0)));
  try {
    const found = fstatSync(file);
    if (!found.isFile() || found.size > limit) throw new NotPlainFile(path);
    const bytes = Buffer.alloc(found.size);
    let read = 0;
    while (read < bytes.length) {
      const taken = readSync(file, bytes, read, bytes.length - read, read);
      if (taken === 0) break;
      read += taken;
    }
    return bytes.toString("utf-8", 0, read);
  } finally {
    closeSync(file);
  }
}

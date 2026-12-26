import { closeSync, constants, fchmodSync, fstatSync, ftruncateSync, openSync, readSync, writeSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readlink, symlink } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { interruption } from "../utils/process-group.js";

/**
 * The copy of what a session left, made outside: names are bytes, no link is followed, nothing is waited
 * for, and it has a bound of size, of files and of time, which an ordinary project with its installed
 * packages stays well under.
 */

/** The runner was interrupted: the run is recorded as interrupted, not graded. */
export class InterruptedError extends Error {}

/** The copy was given up, so the work cannot be graded. */
export class CopyPastBound extends Error {}

export interface CopyLimits {
  /** What the files take or claim, the larger of the two for each. */
  bytes: number;
  entries: number;
  ms: number;
}

export const COPY_LIMITS: CopyLimits = { bytes: 2 * 1024 ** 3, entries: 200_000, ms: 120_000 };

/** What is left of the limits' time, and what was copied under them so far. */
export interface CopyBudget {
  until: number;
  bytes: number;
  entries: number;
}

export const budgetOf = (limits: CopyLimits): CopyBudget => ({ until: Date.now() + limits.ms, bytes: 0, entries: 0 });

export interface Copied {
  /** What is not in the copy, in words; absent when it is whole. */
  leftOut?: string;
  /** Links by a whole path into what was copied: where each stands in the copy, and what it has to say to lead there. */
  ownLinks: [Buffer, Buffer][];
}

const CHUNK_BYTES = 1024 * 1024;
const ENTRIES_BETWEEN_TURNS = 100;
const SLASH = Buffer.from("/");

const within = (folder: Buffer, name: Buffer): Buffer => Buffer.concat([folder, SLASH, name]);

/** Copies that are given one budget share the limits. */
export async function copyPlain(from: string, to: string, { withLinks = true, limits = COPY_LIMITS, budget = budgetOf(limits) }: { withLinks?: boolean; limits?: CopyLimits; budget?: CopyBudget } = {}): Promise<Copied> {
  const chunk = Buffer.alloc(CHUNK_BYTES);
  const zeros = Buffer.alloc(CHUNK_BYTES);
  const copied: Copied = { ownLinks: [] };
  const roots = [...new Set([from, realpathSync(from)])].map((root) => Buffer.from(`${root}/`));

  /** Lets a stop be heard, and ends a copy that is past its time or stopped. */
  const goOn = async (): Promise<void> => {
    await new Promise((turn) => setImmediate(turn));
    look();
  };
  const look = (): void => {
    if (interruption.requested) throw new InterruptedError();
    if (Date.now() > budget.until) throw new CopyPastBound(`copying the run folder did not end within ${limits.ms / 1000} seconds`);
  };

  const copyFile = async (source: Buffer, target: Buffer): Promise<void> => {
    const input = openSync(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const found = fstatSync(input);
      if (!found.isFile()) return;
      budget.bytes += Math.max(found.size, (found.blocks ?? 0) * 512);
      if (budget.bytes > limits.bytes) throw new CopyPastBound(`the run folder is larger than ${Number((limits.bytes / 1024 ** 3).toPrecision(2))} GB, counting what its files take or claim`);
      const output = openSync(target, "w", 0o600);
      try {
        for (let at = 0; at < found.size; ) {
          const read = readSync(input, chunk, 0, CHUNK_BYTES, at);
          if (read === 0) break;
          // A stretch of zeros is left as a hole.
          if (!chunk.subarray(0, read).equals(zeros.subarray(0, read))) for (let done = 0; done < read; ) done += writeSync(output, chunk, done, read - done, at + done);
          at += read;
          if (read === CHUNK_BYTES) await goOn();
        }
        ftruncateSync(output, found.size);
        fchmodSync(output, found.mode & 0o7777);
      } finally {
        closeSync(output);
      }
    } finally {
      closeSync(input);
    }
  };

  const visit = async (source: Buffer, target: Buffer): Promise<void> => {
    look();
    try {
      const found = await lstat(source);
      budget.entries += 1;
      if (budget.entries > limits.entries) throw new CopyPastBound(`the run folder holds more than ${limits.entries} files and folders`);
      if (budget.entries % ENTRIES_BETWEEN_TURNS === 0) await goOn();
      if (found.isSymbolicLink()) {
        if (!withLinks) return;
        const said = await readlink(source, { encoding: "buffer" });
        const root = roots.find((candidate) => said.subarray(0, candidate.length).equals(candidate));
        if (root !== undefined) copied.ownLinks.push([target, Buffer.concat([Buffer.from(`${to}/`), said.subarray(root.length)])]);
        await symlink(said, target);
      } else if (found.isDirectory()) {
        // The sessions are gone, so work in a folder they closed to its owner is opened and graded. This is no link.
        if ((found.mode & 0o500) !== 0o500) await chmod(source, (found.mode & 0o7777) | 0o700).catch(() => undefined);
        const names = await readdir(source, { encoding: "buffer" });
        await mkdir(target, { recursive: true });
        for (const name of names) await visit(within(source, name), within(target, name));
        // Always open to its owner, so that it can be written and removed.
        await chmod(target, (found.mode & 0o7777) | 0o700);
      } else if (found.isFile()) {
        await copyFile(source, target);
      }
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "EACCES" || code === "EPERM") copied.leftOut = "part of the run folder is closed to reading and was left out";
      else if (code === "ENAMETOOLONG") copied.leftOut = "part of the run folder is nested deeper than a path can name and was left out";
      else throw error;
    }
  };

  await mkdir(dirname(to), { recursive: true });
  await visit(Buffer.from(from), Buffer.from(to));
  return copied;
}

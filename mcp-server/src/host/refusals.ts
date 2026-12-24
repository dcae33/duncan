import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceOwnedFile } from "./devices.js";

/**
 * Refused tries, kept as machine data: the hour, the address they came from and how many, never what
 * was tried. Held in memory and written at most once a second, so a flood does not become a flood of
 * writes, and bounded, so many addresses do not fill the disk.
 */

const ADDRESSES_PER_HOUR = 32;
const ADDRESSES_UNSEEN = 8;
const HOURS_KEPT = 24 * 30;
const WRITE_AFTER_MS = 1000;
/** Where the tries of the addresses over the bound are counted together. */
const OTHERS = "others";

interface Held {
  version: 1;
  hours: Record<string, Record<string, number>>;
  /** Since the person last looked. */
  unseen: { count: number; addresses: string[] };
}

export interface RefusalLog {
  note: (address: string | undefined) => void;
  unseen: () => { count: number; addresses: string[] };
  seen: () => void;
  close: () => void;
}

export function createRefusalLog(rootDir: string, now: () => Date = () => new Date()): RefusalLog {
  const path = join(rootDir, "assistant", "host", "refusals.json");
  let held: Held = { version: 1, hours: {}, unseen: { count: 0, addresses: [] } };
  try {
    const read = JSON.parse(readFileSync(path, "utf-8")) as Held;
    if (read.version === 1 && typeof read.hours === "object" && Array.isArray(read.unseen?.addresses)) held = read;
  } catch {
    // None yet, or a damaged one, which holds nothing that could be lost but a count.
  }
  let timer: NodeJS.Timeout | undefined;
  const write = (): void => {
    clearTimeout(timer);
    timer = undefined;
    try {
      mkdirSync(join(rootDir, "assistant", "host"), { recursive: true });
      replaceOwnedFile(path, held);
    } catch {
      // A count that cannot be kept stops nothing.
    }
  };
  const writeSoon = (): void => {
    timer ??= setTimeout(write, WRITE_AFTER_MS).unref();
  };
  return {
    note: (address) => {
      const from = address ?? "unknown";
      const hour = now().toISOString().slice(0, 13);
      const counts = (held.hours[hour] ??= {});
      const counted = Object.hasOwn(counts, from) || Object.keys(counts).length < ADDRESSES_PER_HOUR ? from : OTHERS;
      counts[counted] = (counts[counted] ?? 0) + 1;
      for (const old of Object.keys(held.hours).sort().slice(0, -HOURS_KEPT)) delete held.hours[old];
      held.unseen.count += 1;
      if (!held.unseen.addresses.includes(from) && held.unseen.addresses.length < ADDRESSES_UNSEEN) held.unseen.addresses.push(from);
      writeSoon();
    },
    unseen: () => ({ count: held.unseen.count, addresses: [...held.unseen.addresses] }),
    seen: () => {
      if (held.unseen.count === 0) return;
      held.unseen = { count: 0, addresses: [] };
      write();
    },
    close: () => {
      if (timer !== undefined) write();
    },
  };
}

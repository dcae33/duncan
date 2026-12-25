import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { currentBootId } from "../heavy/registry.js";
import { readPlain } from "./plain-read.js";

/**
 * The folder a sandboxed run has on the machine while it goes: its name says who started it, and the record in
 * it what the run writes and what is held for it. The starter writes both; whoever runs outside reads them.
 */

export const SESSION_FOLDERS_PARENT = "/var/tmp";

export const SESSION_FOLDER_PREFIX = "duncan-session-";

/** `{"written": [folder], "repositories": [folder], "whole": [folder], "boot": mark}`, there before the sandbox is built. */
export const RUN_FILE = "run.json";

/** The account a folder belongs to. */
export type OwnerOf = (folder: string) => number;

/**
 * Whose a run folder is, the one look every reader of them takes. "unknown", where the system does not say, is
 * never read as no run being there. The tests tell it another owner.
 */
export function whoseFolder(folder: string, ownerOf: OwnerOf = (path) => lstatSync(path).uid): "own" | "another" | "gone" | "unknown" {
  try {
    return ownerOf(folder) === process.getuid?.() ? "own" : "another";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "gone" : "unknown";
  }
}

/** A process's start time in the kernel's own ticks: with its number it tells a process from another that took the number later. */
export function startTimeOf(processNumber: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${processNumber}/stat`, "utf-8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

/** The kernel's name for the process-number space of this process, which a starter in another one cannot be judged from. */
export const processSpaceOf = (): string | undefined => {
  try {
    return /\d+/.exec(readlinkSync("/proc/self/ns/pid"))?.[0];
  } catch {
    return undefined;
  }
};

/** False too where the record or the system says no start. */
function isOfEarlierStart(folder: string): boolean {
  try {
    const { boot } = JSON.parse(readPlain(join(folder, RUN_FILE))) as { boot?: unknown };
    const now = currentBootId();
    return typeof boot === "string" && now !== null && boot !== now;
  } catch {
    return false;
  }
}

/**
 * Whether a session folder's starter is gone with no doubt: its record is of an earlier start of the system, or the
 * name's process space is this one and no process of the name's number started at the name's time.
 */
export function isStarterGone(parent: string, name: string): boolean {
  if (!name.startsWith(SESSION_FOLDER_PREFIX)) return false;
  if (isOfEarlierStart(join(parent, name))) return true;
  const space = processSpaceOf();
  if (space === undefined) return false;
  const match = new RegExp(`^${SESSION_FOLDER_PREFIX}${space}-(\\d+)-(\\d+)-[A-Za-z0-9]{6}$`).exec(name);
  if (match === null) return false;
  const started = startTimeOf(Number(match[1]));
  if (started === match[2]) return false;
  // A process that is there but cannot be read is not judged gone; one with another start time took the number later.
  return started !== undefined || !existsSync(`/proc/${match[1]}`);
}

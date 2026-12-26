import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { SECRET_INSTALL_FOLDERS } from "../secrets/list.js";
import { TABLE_OLD_AFTER_DAYS } from "./choices.js";
import { isFormId } from "./forms.js";
import type { MaskTable } from "./mask.js";

/**
 * The table of each request, from its stand-ins back to the values, in the asker's install. It is
 * packed: a session that searches the install for a stand-in would otherwise be shown the name beside it.
 */

export const HAND_OVER_FOLDER = SECRET_INSTALL_FOLDERS[0].replace(/\/$/, "");
export const TABLES_FOLDER = `${HAND_OVER_FOLDER}/tables`;

/** A table never handed over goes when its saved proposal does. */
const NEVER_HANDED_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface HandOverTable extends MaskTable {
  receiver: string;
  madeOn: string;
  /** Absent until the person's yes has put the request at the receiver. */
  handedOn?: string;
  /** The folder it was put in, which alone its result is taken from. */
  folder?: string;
}

const fileOf = (rootDir: string, id: string): string => join(rootDir, TABLES_FOLDER, id);

export function writeTable(rootDir: string, id: string, table: HandOverTable): void {
  if (!isFormId(id)) throw new Error("a table is named by the id of its request");
  mkdirSync(join(rootDir, TABLES_FOLDER), { recursive: true, mode: 0o700 });
  // Its own, since an install made earlier gets no new ignore file by an upgrade.
  const ignore = join(rootDir, HAND_OVER_FOLDER, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n", "utf-8");
  const beside = `${fileOf(rootDir, id)}.${process.pid}.tmp`;
  writeFileSync(beside, gzipSync(JSON.stringify(table)), { mode: 0o600 });
  chmodSync(beside, 0o600);
  renameSync(beside, fileOf(rootDir, id));
}

export function readTable(rootDir: string, id: string): HandOverTable | undefined {
  if (!isFormId(id)) return undefined;
  let packed: Buffer;
  try {
    packed = readFileSync(fileOf(rootDir, id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return JSON.parse(gunzipSync(packed).toString("utf-8")) as HandOverTable;
}

export function deleteTable(rootDir: string, id: string): void {
  if (isFormId(id)) rmSync(fileOf(rootDir, id), { force: true });
}

/** Delete what was never handed over and has had its time, and name what was handed over too long ago: that goes on the person's word. */
export function tidyTables(rootDir: string, now: number = Date.now()): { deleted: string[]; past: string[] } {
  const tidied: { deleted: string[]; past: string[] } = { deleted: [], past: [] };
  let ids: string[];
  try {
    ids = readdirSync(join(rootDir, TABLES_FOLDER)).filter(isFormId).sort();
  } catch {
    return tidied;
  }
  for (const id of ids) {
    let table: HandOverTable | undefined;
    try {
      table = readTable(rootDir, id);
    } catch {
      continue;
    }
    if (table === undefined) continue;
    if (table.handedOn === undefined) {
      if (now - Date.parse(table.madeOn) <= NEVER_HANDED_DAYS * DAY_MS) continue;
      deleteTable(rootDir, id);
      tidied.deleted.push(id);
    } else if (now - Date.parse(table.handedOn) > TABLE_OLD_AFTER_DAYS * DAY_MS) tidied.past.push(id);
  }
  return tidied;
}

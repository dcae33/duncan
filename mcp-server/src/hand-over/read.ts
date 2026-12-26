import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { signNumber, UNSEEN } from "../utils/unseen-signs.js";
import { LIMITS, type Read } from "./forms.js";
import { formFile, type Side } from "./place.js";

/** Reading a form another account wrote: no link followed, measured first, and shown without what steers a terminal. */

export function readFrom<Form extends { id: string }>(folder: string, side: Side, id: string, reader: (text: string) => Read<Form>): Read<Form> {
  let file: number;
  try {
    // Without waiting, so that a pipe put in a file's place does not hold the command.
    file = openSync(formFile(folder, side, id), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return { ok: false, fault: code === "ELOOP" ? "it is a link, which is not followed" : code === "ENOENT" ? "it is not there" : `it cannot be opened (${code})` };
  }
  try {
    const state = fstatSync(file);
    if (!state.isFile()) return { ok: false, fault: "it is no ordinary file" };
    if (state.size > LIMITS.file) return { ok: false, fault: `the file is over ${LIMITS.file} bytes` };
    const read = reader(readFileSync(file, "utf-8"));
    return read.ok && read.form.id !== id ? { ok: false, fault: "the id in it is not the name of its file" } : read;
  } finally {
    closeSync(file);
  }
}

export const signsShown = (text: string): string => text.replace(/\r\n/g, "\n").replace(UNSEEN, (sign) => `\u27e8${signNumber(sign)}\u27e9`);

/** Every text of a value with its unseen signs shown by their number. */
export function shownSafely<Value>(value: Value): Value {
  if (typeof value === "string") return signsShown(value) as Value;
  if (Array.isArray(value)) return value.map(shownSafely) as Value;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, shownSafely(held)])) as Value;
}

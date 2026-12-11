import { existsSync } from "node:fs";
import { basename } from "node:path";

type FilePromises = typeof import("node:fs/promises");

/**
 * Notes the release folders this process makes in the system's temporary folder, and gives a check for
 * those still there. Other workers make folders of the same names, so counting them all would race.
 */
export function watchReleaseFolders(): () => string[] {
  const files = jest.requireActual<FilePromises>("node:fs/promises") as { mkdtemp: FilePromises["mkdtemp"] };
  const original = files.mkdtemp as (prefix: string) => Promise<string>;
  const made: string[] = [];
  files.mkdtemp = (async (prefix: string) => {
    const folder = await original(prefix);
    if (/^duncan-(release|smoke)-/.test(basename(folder))) made.push(folder);
    return folder;
  }) as FilePromises["mkdtemp"];
  return () => {
    files.mkdtemp = original as FilePromises["mkdtemp"];
    if (made.length === 0) throw new Error("no release folder was seen being made, so nothing was checked");
    return made.filter((folder) => existsSync(folder));
  };
}

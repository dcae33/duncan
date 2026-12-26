import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/**
 * The folders of an install no session reads, the third kind of entry of the list of secrets files.
 * They stand in a module of their own, which the hook of the rules can load before a file read
 * without loading the list's other readers.
 */
export const SECRET_INSTALL_FOLDERS: readonly string[] = ["assistant/hand-over/"];

/** The real path of a path that may not be there yet: that of the nearest folder above it that is, and the rest. */
export function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const above = dirname(path);
    return above === path ? path : join(realOf(above), basename(path));
  }
}

const isWithin = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`);

/** The folder of the list a path leads into, by its path from the root, whole or through a link. */
export function secretFolderReached(path: string, cwd: string, rootDir: string, home: string = homedir()): string | undefined {
  if (path === "") return undefined;
  // A file tool may name the folder it works in, or the whole disk, through the process.
  const direct = path.replace(/^\/proc\/[^/]+\/root(?=\/)/, "").replace(/^\/proc\/[^/]+\/cwd(?=\/|$)/, () => cwd);
  const written = direct.startsWith("~/") ? join(home, direct.slice(2)) : direct;
  const asked = [resolve(cwd, written), resolve(rootDir, written)].flatMap((whole) => [whole, realOf(whole)]);
  return SECRET_INSTALL_FOLDERS.find((entry) => {
    const folder = resolve(rootDir, entry);
    return [folder, realOf(folder)].some((held) => asked.some((one) => isWithin(one, held)));
  });
}

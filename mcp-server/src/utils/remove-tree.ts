import { execFile } from "node:child_process";
import { lstat, rm, unlink } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Take away a tree a session or a grader wrote in, also one nested past the longest path, with odd names or with closed folders. */
export async function removeTree(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true });
  } catch {
    // chmod -R follows a link it is given by name.
    if ((await lstat(path).catch(() => undefined))?.isSymbolicLink() === true) return unlink(path);
    // The system's own programs walk folder by folder; no link is followed by either.
    await run("chmod", ["-R", "u+rwX", "--", path]).catch(() => undefined);
    await run("rm", ["-rf", "--", path]);
  }
}

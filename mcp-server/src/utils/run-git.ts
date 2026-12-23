import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

function gitEnvironment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...rest } = process.env;
  return { ...rest, GIT_OPTIONAL_LOCKS: "0", ...extra };
}

/** Run git in a folder and give its output; a failure is thrown. knowledge/git.ts holds the reader that answers null instead. */
export async function git(dir: string, args: string[], extra: NodeJS.ProcessEnv = {}): Promise<string> {
  const { stdout } = await run("git", args, { cwd: dir, env: gitEnvironment(extra), maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

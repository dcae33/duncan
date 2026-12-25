import { ownGit, type OwnGitOptions } from "./own-git.js";

/** Run git in a folder and give its output; a failure is thrown. knowledge/git.ts holds the reader that answers null instead. */
export async function git(dir: string, args: string[], extra: NodeJS.ProcessEnv = {}, options: Pick<OwnGitOptions, "makes" | "checks" | "fetch"> = {}): Promise<string> {
  return ownGit(dir, args, { ...options, env: extra });
}

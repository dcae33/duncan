import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { type CopiesContext, isWithin, workingCopyOf } from "../tests-for/copies.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { findProject } from "../workspaces/resolve.js";

/**
 * Whose a folder a job runs in is: of a workspace's own folder, of a project's code under codebases,
 * or of a working copy of it. Null for none of these, undefined where it cannot be told, which shows
 * nothing to anybody.
 */
export function workspaceFinder(instance: LoadedInstance, context: CopiesContext): (folder: string) => Promise<string | null | undefined> {
  return async (folder) => {
    try {
      const real = await realpath(folder);
      const own = instance.workspaces.find((workspace) => isWithin(workspace.dir, real));
      if (own !== undefined) return own.name;
      const project = isWithin(context.codebasesDir, real) ? relative(context.codebasesDir, real).split(/[\\/]/)[0] : (await workingCopyOf(real, context))?.project;
      return project === undefined || project === "" ? null : (findProject(instance, project)?.workspace ?? null);
    } catch {
      return undefined;
    }
  };
}

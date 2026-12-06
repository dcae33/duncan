/**
 * Which project a mark belongs to.
 *
 * The proxy fronts whatever dev server it is pointed at, and a dev server does not know which
 * project it is. So a mark used to arrive carrying a URL and nothing else, and the first real one
 * had to be carried to its project's todos by hand — the kind of manual step that quietly ends a
 * channel, because the operator stops trusting that pointing at something is enough.
 *
 * The fix is to make the proxy refuse to start without an alias. Not to guess it from the target
 * port, not to default to the last one used: a guessed attribution is worse than an absent one,
 * since a mark filed under the wrong project is a mark nobody will find and nobody knows is lost.
 *
 * The projects directory is the authority — a directory with a `project.md` in it is a project, the
 * same rule the read-only commands apply — so there is no second list to keep in step with it.
 *
 * The path arrives as an argument for the reason the store gives: the config module is unloadable
 * under the test transform, and a rule that can only be exercised by running the whole thing is a
 * rule that is not exercised.
 */

import { access, readdir } from "node:fs/promises";
import { join } from "node:path";

/** A project alias that is not one. Carries the valid list, because the list is the useful half. */
export class ProjectError extends Error {}

/** Every alias this repo answers to, sorted. */
export async function projectAliases(projectsDirs: string | readonly string[]): Promise<string[]> {
  const aliases: string[] = [];
  // One projects folder in legacy mode, one per mounted workspace otherwise.
  for (const projectsDir of typeof projectsDirs === "string" ? [projectsDirs] : projectsDirs) {
    let entries;
    try {
      entries = await readdir(projectsDir, { withFileTypes: true });
    } catch {
      // No projects directory is a repo with no projects, which is a state to report rather than throw on.
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        await access(join(projectsDir, entry.name, "project.md"));
        aliases.push(entry.name);
      } catch {
        // A directory without a project.md is not a project.
      }
    }
  }
  return [...new Set(aliases)].sort();
}

/**
 * Turn an operator-supplied alias into one this repo has, or refuse naming every alias it does have.
 *
 * The list is in the refusal on purpose. An operator who typed the wrong alias is one keystroke from
 * the right one, and a bare "unknown project" makes them go and look it up.
 */
export async function resolveProject(projectsDirs: string | readonly string[], alias: unknown): Promise<string> {
  const known = await projectAliases(projectsDirs);
  const named = typeof alias === "string" ? alias.trim() : "";

  if (named === "") {
    throw new ProjectError(`Missing required: project — which project these marks belong to. This repo has: ${nameThem(known)}`);
  }
  if (!known.includes(named)) {
    throw new ProjectError(`Unknown project "${named}". This repo has: ${nameThem(known)}`);
  }
  return named;
}

function nameThem(known: string[]): string {
  return known.length === 0 ? "no projects at all, so there is nothing to mark against yet" : known.join(", ");
}

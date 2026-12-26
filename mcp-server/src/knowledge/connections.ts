import { resolve } from "node:path";
import type { Boundary } from "../workspaces/instance.js";
import { projectNamesIn } from "../workspaces/resolve.js";
import type { Connection } from "./page.js";

/**
 * Which connections of a page may be told, and what is wrong with them. The search, validate, a
 * proposal, the graph and the console all ask here, so that none of them lets out a name that
 * another holds back.
 */

/** A workspace as far as connections go. */
export interface ConnectionFolder {
  readonly projectsDir: string;
  readonly boundary?: Boundary;
}

/**
 * A page that never leaves may name anything. A page that may be synced names a project only when
 * every workspace holding it may be synced too, so a project nobody holds is held back as well.
 */
export function mayBeTold(page: Boundary, holders: readonly (Boundary | undefined)[]): boolean {
  return page === "never-leaves" || (holders.length > 0 && holders.every((kind) => kind === "may-sync"));
}

export interface Reach {
  /** Whether the install holds a project under exactly this name. */
  holds(project: string): boolean;
  /** Whether a page of the workspace with this projects folder may name the project. */
  mayTell(pageProjectsDir: string, project: string): boolean;
}

/** `workspaces` absent is an install without them, which never leaves. */
export function reachOf(projectsDir: string, workspaces?: readonly ConnectionFolder[]): Reach {
  let holders: Map<string, (Boundary | undefined)[]> | undefined;
  const holdersOf = (project: string): (Boundary | undefined)[] => {
    if (holders === undefined) {
      holders = new Map();
      for (const folder of workspaces ?? [{ projectsDir }]) {
        for (const name of projectNamesIn(folder.projectsDir)) holders.set(name, [...(holders.get(name) ?? []), folder.boundary]);
      }
    }
    return holders.get(project) ?? [];
  };
  const kindOfPage = (pageProjectsDir: string): Boundary => {
    if (workspaces === undefined) return "never-leaves";
    return workspaces.find((folder) => resolve(folder.projectsDir) === resolve(pageProjectsDir))?.boundary ?? "may-sync";
  };
  return {
    holds: (project) => holdersOf(project).length > 0,
    mayTell: (pageProjectsDir, project) => mayBeTold(kindOfPage(pageProjectsDir), holdersOf(project)),
  };
}

/** What a reader of the page may be told, in the page's order. */
export function toldConnections(reach: Reach, pageProjectsDir: string, connections: readonly Connection[] = []): { project: string; how: string }[] {
  return connections.filter(({ project }) => reach.mayTell(pageProjectsDir, project)).map(({ project, how }) => ({ project, how }));
}

export interface ConnectionFinding {
  identifier: string;
  message: string;
}

/** One finding at most for each entry. A name is quoted only where it may be told. */
export function connectionFindings(reach: Reach, pageProjectsDir: string, pageProject: string, connections: readonly Connection[] = []): ConnectionFinding[] {
  const firstNamed = new Map<string, number>();
  return connections.flatMap(({ project, entry }): ConnectionFinding[] => {
    const found = (said: string): ConnectionFinding[] => [{ identifier: `connects[${entry}]`, message: `Connection ${entry} ${said}` }];
    if (!reach.mayTell(pageProjectsDir, project)) {
      return found("leads from a workspace that may be synced to a project of one that never leaves, or to no project of this install. It is told nowhere.");
    }
    const earlier = firstNamed.get(project);
    if (earlier === undefined) firstNamed.set(project, entry);
    if (!reach.holds(project)) return found(`names ${JSON.stringify(project)}, which is no project of this install.`);
    if (project === pageProject) return found("names the page's own project.");
    return earlier === undefined ? [] : found(`names the project that connection ${earlier} names already.`);
  });
}

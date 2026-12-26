import { listProjects, type ProjectRef } from "../workspaces/resolve.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import { neverLeavesAmong, workspacesOfText } from "./allowed.js";
import { maskTexts, remaining } from "./mask.js";
import { findNames, readingsOf, type Lists } from "./names.js";
import { capitalisedInside } from "./capitalised.js";
import type { HandOverContent } from "./shown.js";

/**
 * Everything the question says beside the file. It is made from the file's texts, the lists and the
 * marks alone, so that the keeping makes it again and refuses what was shown otherwise.
 */

export interface Stated {
  form: HandOverContent["form"];
  masked: boolean;
  project: ProjectRef;
  /** The texts as the file holds them. */
  texts: readonly string[];
  /** The same with every value back, by which the project names and the paths are looked for. */
  originals: readonly string[];
  sources: readonly string[];
  lists: Lists;
  noLists: boolean;
}

export type Statements = Pick<HandOverContent, "left" | "kept" | "inside" | "capitalised" | "standing" | "stayed" | "workspaces" | "neverLeaves" | "namedProjects" | "noLists">;

/** The projects of never-leaves workspaces whose name stands in a text. */
function projectsNamed(instance: LoadedInstance, project: ProjectRef, texts: readonly string[]): string[] {
  const read = texts.map((text) => readingsOf(text).slice(-1)[0].text).join("\n");
  const marked = new Set(neverLeavesAmong(instance, instance.workspaces.map((workspace) => workspace.name)));
  const names = { names: [] as Lists["names"], stay: [] };
  return listProjects(instance)
    .filter((ref) => !(ref.project === project.project && ref.workspace === project.workspace))
    .filter((ref) => marked.has(ref.workspace) && findNames(read, { ...names, names: [{ name: ref.project, parts: false }] }).found.length > 0)
    .map((ref) => `${ref.project} (${ref.workspace})`);
}

export function statementsOf({ masked, project, texts, originals, sources, lists, noLists }: Stated, instance: LoadedInstance): Statements {
  const still = remaining(texts, lists);
  const workspaces = workspacesOfText(instance, project.workspace, sources);
  const standing = masked ? [] : [...new Set(Object.values(maskTexts(texts, lists, () => 0).table.values))];
  // What stands in an unmasked text under one heading is not said again under another.
  const digits = (value: string): string => value.replace(/\D/g, "");
  const said = standing.map(digits);
  return {
    left: still.left.filter((group) => !said.some((value) => value.includes(digits(group)))),
    kept: masked ? still.kept : [],
    inside: still.inside,
    capitalised: capitalisedInside(texts, masked ? lists.stay : [...lists.stay, ...lists.names.map((entry) => entry.name)]),
    standing,
    stayed: lists.stay.filter((word) => texts.some((text) => findNames(text, { names: [{ name: word, parts: false }], stay: [] }).found.length > 0)),
    workspaces,
    neverLeaves: neverLeavesAmong(instance, workspaces),
    namedProjects: projectsNamed(instance, project, originals),
    noLists,
  };
}

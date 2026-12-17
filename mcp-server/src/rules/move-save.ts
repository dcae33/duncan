import { resolve } from "node:path";
import { movePlaces, savedAnswer, type KeepPlaces, type SavedAnswer } from "./keep.js";
import { moveBackOf } from "./move-keep.js";
import { moveGroupOf } from "./move.js";
import { ProposalFault } from "./proposals.js";

/** The saving of one group of a move, or of its taking back, for the person's yes; nothing is written into the memory. */

/** The fields a saving takes, each a text; the last may be left out where it is marked so. */
function textsIn(data: unknown, command: string, needed: string[], optional: string[] = []): Record<string, string> {
  const given = typeof data === "object" && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
  const fields = [...needed, ...optional];
  const isRight = Object.keys(given).every((field) => fields.includes(field)) && fields.every((field) => (given[field] === undefined && optional.includes(field)) || (typeof given[field] === "string" && given[field].trim() !== ""));
  if (!isRight) throw new ProposalFault(`${command} takes ${needed.join(" and ")}${optional.length === 0 ? "" : `, and ${optional.join(" and ")} where it is wanted`}, each as a text, and nothing else.`);
  return given as Record<string, string>;
}

/** Check the plan and save one of its groups, with the text the person is shown. */
export async function saveMoveGroup(data: unknown, places: KeepPlaces): Promise<SavedAnswer> {
  const { plan, group } = textsIn(data, "rules-move-save", ["plan", "group"]);
  const input = await moveGroupOf(resolve(plan), group, places.instance, movePlaces(places));
  return savedAnswer({ kind: "rules-move", input }, places);
}

/** Save the taking back of a kept group, or of a move that stopped halfway. */
export async function saveMoveBack(data: unknown, places: KeepPlaces): Promise<SavedAnswer> {
  const { group, workspace } = textsIn(data, "rules-move-back", ["group"], ["workspace"]);
  return savedAnswer({ kind: "rules-move-back", input: await moveBackOf(group, workspace, movePlaces(places)) }, places);
}

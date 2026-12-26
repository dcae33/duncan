import { z } from "zod";
import { KINDS, type Kind } from "./mask.js";

/**
 * What a saved hand-over holds, and the text the person is shown of it. The text is made from the
 * content alone, so that the question before a step needs neither the setting nor the disk.
 */

const count = z.number().int().nonnegative();
const words = z.array(z.string());

const content = z.strictObject({
  form: z.enum(["request", "result"]),
  id: z.string(),
  /** The project the work is of, whose lists and workspace count. */
  project: z.string(),
  /** The other side by name, and the folder of the place shared with it. */
  receiver: z.string(),
  folder: z.string(),
  masked: z.boolean(),
  file: z.string(),
  /** The file's text as it will be written. */
  text: z.string(),
  counts: z.strictObject(Object.fromEntries(KINDS.map((kind) => [kind, count])) as Record<Kind, typeof count>),
  left: words,
  kept: words,
  /** Words that hold a listed name and were not replaced. */
  inside: words,
  capitalised: words,
  /** Values of this install's own lists that stand in a result, which is not masked. */
  standing: words,
  /** The workspaces the text comes from: the project's, and those its pieces lie in. */
  workspaces: words,
  /** Those among them marked never-leaves. */
  neverLeaves: words,
  /** Words of the second list that stand in the text. */
  stayed: words,
  /** Projects of never-leaves workspaces whose name stands in the text. */
  namedProjects: words,
  noLists: z.boolean(),
});

export type HandOverContent = z.output<typeof content>;

export const readHandOverContent = (data: unknown): { content: HandOverContent } | { fault: string } => {
  const read = content.safeParse(data);
  return read.success ? { content: read.data } : { fault: read.error.issues.map((issue) => issue.path.join(".")).join(", ") };
};

const COUNTED: Record<Kind, [string, string]> = {
  PERSON: ["name", "names"],
  EMAIL: ["e-mail address", "e-mail addresses"],
  PHONE: ["telephone number", "telephone numbers"],
  ACCOUNT: ["account number", "account numbers"],
  LINK: ["web address", "web addresses"],
};

/** How many groups of digits the question names before it says how many more there are. */
const GROUPS_NAMED = 20;

function maskedLines(held: HandOverContent): string[] {
  const { masked, receiver, counts, noLists, capitalised, left, kept, inside, stayed, form, standing } = held;
  const unlisted = capitalised.length === 0 ? [] : [`Capitalised words on no list, inside a sentence: ${capitalised.join(", ")}.`];
  const noList = noLists ? ["No list of names was found, so no name was looked for."] : [];
  const rest = [
    ...(inside.length === 0 ? [] : [`A listed name stands inside these words and was not replaced: ${inside.join(", ")}.`]),
    ...(stayed.length === 0 ? [] : [`Words you told Duncan to leave that stand in it: ${stayed.join(", ")}.`]),
    ...unlisted,
    ...(left.length === 0 ? [] : [`Other groups of six digits or more, left as they are: ${left.slice(0, GROUPS_NAMED).join("; ")}${left.length > GROUPS_NAMED ? `; and ${left.length - GROUPS_NAMED} more` : ""}.`]),
  ];
  if (form === "result" || !masked) {
    return [
      form === "result" ? "A result is not masked: the one who asked could not read it." : `The setting in config.json marks ${receiver} as your own, so nothing was masked.`,
      ...noList,
      ...(standing.length === 0 ? [] : [`Listed names and other values that masking looks for stand in it: ${standing.join(", ")}.`]),
      ...rest,
    ];
  }
  const found = KINDS.filter((kind) => counts[kind] > 0).map((kind) => `${counts[kind]} ${COUNTED[kind][counts[kind] === 1 ? 0 : 1]}`);
  return [
    found.length === 0 ? "Nothing was found to mask." : `Masked, each value counted once: ${found.join(", ")}.`,
    ...noList,
    ...(kept.length === 0 ? [] : [`A listed name was left, since you told Duncan to leave: ${kept.join(", ")}.`]),
    "A name that nobody listed can still stand in it.",
    ...rest,
  ];
}

/** Where the text comes from, which the code cannot check. */
function originLines({ project, workspaces, neverLeaves, namedProjects, form }: HandOverContent): string[] {
  const [own, ...others] = workspaces;
  const comes = (workspace: string): string => `This text comes from the workspace ${workspace}, which is marked never-leaves`;
  return [
    ...(own === undefined ? [] : [neverLeaves.includes(own) ? `${comes(own)}: the project ${project} is of it.` : `The project is ${project}, of the workspace ${own}, which is marked may-sync.`]),
    ...others.map((workspace) => (neverLeaves.includes(workspace) ? `${comes(workspace)}: a source names it.` : `A source names the workspace ${workspace}, which is marked may-sync.`)),
    `The project${form === "request" ? " and the sources are" : " is"} what the session gave, and nothing checks ${form === "request" ? "them" : "it"}.`,
    ...(namedProjects.length === 0 ? [] : [`The text names projects of workspaces that never leave: ${namedProjects.join(", ")}.`]),
  ];
}

export function shownText(held: HandOverContent): string {
  return [
    held.form === "request" ? `Hand this request to ${held.receiver}.` : `Give this result back to ${held.receiver}.`,
    `It will stand in the folder ${held.folder} as ${held.file}.`,
    ...originLines(held),
    "",
    "The file, whole:",
    held.text,
    ...maskedLines(held),
  ].join("\n");
}

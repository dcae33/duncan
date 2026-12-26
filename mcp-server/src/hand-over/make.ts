import { randomInt } from "node:crypto";
import { accessSync, constants, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";
import { QUESTION_LIMIT } from "../rules/decide.js";
import { savedAnswer, type KeepPlaces, type SavedAnswer } from "../rules/keep.js";
import { dropProposal, readProposal } from "../rules/proposals.js";
import { issueLines } from "../utils/errors.js";
import { writePlain } from "../utils/plain-write.js";
import { signNumber, UNSEEN } from "../utils/unseen-signs.js";
import { findProject, projectNotFound, type ProjectRef } from "../workspaces/resolve.js";
import { refuseUnallowed, workspacesOfText } from "./allowed.js";
import { ASKER_NAME_MASKED, OWN_RECEIVER_UNMASKED } from "./choices.js";
import { FORM_VERSION, newId, readRequest, writeRequest, type Request } from "./forms.js";
import { KINDS, maskTexts, secretsIn, type Kind, type Masked } from "./mask.js";
import { NAME_LIST_FILE, readLists, type ListFile, type Lists } from "./names.js";
import { checkFolder } from "./place.js";
import { readHandOverSetting, type Receiver } from "./settings.js";
import { shownText, type HandOverContent } from "./shown.js";
import { statementsOf } from "./statements.js";
import { deleteTable, tidyTables, writeTable } from "./table.js";

/** Making a request: read, checked, masked, saved for the person's yes. Nothing leaves here. */

export class HandOverRefusal extends Error {}

const said = z.string({ error: "a text is needed" });

const input = z.strictObject({
  receiver: said,
  project: said,
  wanted: said,
  done: said,
  pieces: z.array(z.strictObject({ text: said, source: said, writtenBy: z.enum(["asker", "other"]) })).default([]),
  allowed: z.enum(["answer-only", "work-with-a-yes"]),
  /** Names the person saw in the text shown, which go onto the project's list. */
  pointedOut: z.array(z.string().trim().min(1)).default([]),
  /** The proposal this one is made in place of, which is taken away with its table. */
  instead: z.string().optional(),
});

type Input = z.output<typeof input>;

/** What the wrapper of the question and its command line need beside the text. */
const QUESTION_MARGIN = 2000;

export function refuseOwnSession(rootDir: string): void {
  try {
    accessSync(rootDir, constants.W_OK);
  } catch {
    throw new HandOverRefusal("This session cannot write in the install, and the shared folder is not there for it: a hand-over is made in a session you open yourself.");
  }
}

export function projectOf(places: KeepPlaces, name: string): ProjectRef {
  const project = findProject(places.instance, name);
  if (project === null) throw new HandOverRefusal(projectNotFound(name, places.instance.workspaces));
  return project;
}

/** The names of every mounted workspace count; the words that stay only those of the project and its workspace. */
export function listFiles(places: KeepPlaces, project: ProjectRef): ListFile[] {
  return [
    ...places.instance.workspaces.map((workspace) => ({ path: join(workspace.personalDir, NAME_LIST_FILE), keeps: workspace.name === project.workspace })),
    { path: join(project.dir, NAME_LIST_FILE), keeps: true },
  ];
}

/** A name the person pointed out goes to the project's list with no second question, since it only masks more. */
function addNames(projectDir: string, names: string[]): void {
  if (names.length === 0) return;
  const path = join(projectDir, NAME_LIST_FILE);
  // A link a session left there is not read into the list; the write takes it away.
  const document = parseDocument(lstatSync(path, { throwIfNoEntry: false })?.isFile() === true ? readFileSync(path, "utf-8") : "");
  if (document.errors.length > 0) throw new HandOverRefusal(`${path} is not YAML; mend it and make the request again.`);
  const held = (document.toJS() as { names?: unknown[] } | null)?.names;
  for (const name of names) {
    if (held?.includes(name)) continue;
    if (Array.isArray(held)) document.addIn(["names"], name);
    else document.set("names", names);
    if (!Array.isArray(held)) break;
  }
  writePlain(path, document.toString(), { within: projectDir });
}

export const textsOf = (request: Pick<Request, "wanted" | "done" | "pieces">): { place: string; text: string }[] => [
  { place: "what is wanted", text: request.wanted },
  { place: "what done would look like", text: request.done },
  ...request.pieces.flatMap((piece, at) => [
    { place: `piece ${at + 1}`, text: piece.text },
    { place: `the source of piece ${at + 1}`, text: piece.source },
  ]),
];

/** What the list of unseen signs lets through and does not leave: a selector of a Mongolian letter. */
const STILL_HIDDEN = /[\u180b-\u180d\u180f]/;

/** A sign nobody sees hides a name from masking and from the person alike; half a character would be written as other bytes. */
export function refuseUnseen(texts: readonly { place: string; text: string }[]): void {
  for (const { place, text } of texts) {
    const half = /\p{Cs}/u.exec(text);
    if (half) throw new HandOverRefusal(`${place} holds half of a character (${signNumber(half[0])}), which a file cannot hold as it is shown. Take it out.`);
    const seen = text.replace(/\r\n/g, "\n");
    const sign = seen.match(UNSEEN)?.[0] ?? STILL_HIDDEN.exec(seen)?.[0];
    if (sign !== undefined) throw new HandOverRefusal(`${place} holds a sign nobody sees (${signNumber(sign)}), which would hide a name from masking and from you. Take it out.`);
  }
}

const IDEOGRAPHIC_SELECTOR = /(?<=\p{Script=Han})[\ufe00-\ufe02\u{e0100}-\u{e01ef}]/gu;
/** A few choose the shape of a name; behind each sign of a text they can carry a sentence nobody sees. */
const SELECTORS_AT_MOST = 3;

export function refuseSelectors(texts: readonly { text: string }[]): void {
  const count = texts.reduce((total, { text }) => total + (text.match(IDEOGRAPHIC_SELECTOR)?.length ?? 0), 0);
  if (count > SELECTORS_AT_MOST) throw new HandOverRefusal(`${count} signs carry a selector that is not drawn, and more than ${SELECTORS_AT_MOST} can hide a sentence. Take them out.`);
}

export function refuseSecrets(texts: readonly { place: string; text: string }[]): void {
  const found = secretsIn(texts);
  if (found.length === 0) return;
  throw new HandOverRefusal(`A secret does not leave: ${found.map(({ place, line, kind }) => `${kind} in ${place}, line ${line}`).join("; ")}. Take it out.`);
}

interface Prepared {
  request: Request;
  masked: Masked | undefined;
  lists: Lists;
  noLists: boolean;
}

export async function listsOf(places: KeepPlaces, project: ProjectRef): Promise<{ lists: Lists; noLists: boolean }> {
  const files = listFiles(places, project);
  const read = await readLists(files);
  return { lists: { names: read.names, stay: read.stay }, noLists: read.missing.length === files.length };
}

async function prepared(given: Input, receiver: Receiver, asker: string, places: KeepPlaces, project: ProjectRef, now: number): Promise<Prepared> {
  const request: Request = {
    version: FORM_VERSION,
    id: newId(),
    asker,
    at: new Date(now).toISOString(),
    wanted: given.wanted,
    done: given.done,
    pieces: given.pieces,
    allowed: given.allowed,
  };
  const texts = textsOf(request);
  refuseUnseen(texts);
  refuseSelectors(texts);
  refuseSecrets(texts);
  const read = await listsOf(places, project);
  const lists: Lists = { names: [...read.lists.names, ...(ASKER_NAME_MASKED ? [{ name: asker, parts: true }] : [])], stay: read.lists.stay };
  if (receiver.own && OWN_RECEIVER_UNMASKED) return { request, masked: undefined, lists, noLists: read.noLists };
  const masked = maskTexts([...texts.map(({ text }) => text), ...(ASKER_NAME_MASKED ? [asker] : [])], lists, (bound) => randomInt(bound));
  const [wanted, done, ...rest] = masked.texts;
  return {
    request: {
      ...request,
      ...(ASKER_NAME_MASKED ? { asker: rest.pop() as string } : {}),
      wanted,
      done,
      pieces: request.pieces.map((piece, at) => ({ ...piece, text: rest[2 * at], source: rest[2 * at + 1] })),
    },
    masked,
    lists,
    noLists: read.noLists,
  };
}

export const noCounts = (): Record<Kind, number> => Object.fromEntries(KINDS.map((kind) => [kind, 0])) as Record<Kind, number>;

export function refuseTooLong(content: HandOverContent): void {
  const size = shownText(content).length;
  if (size <= QUESTION_LIMIT - QUESTION_MARGIN) return;
  throw new HandOverRefusal(`The question would be ${size} characters, and ${QUESTION_LIMIT - QUESTION_MARGIN} is what one can carry whole. Leave out pieces, or parts of them, and hand those over in a request of their own.`);
}

/** The proposal that is made again, taken away with the table it made. */
export function takeAway(rootDir: string, name: string): void {
  const former = readProposal(rootDir, name);
  if (former.content.kind !== "hand-over" || former.keptAt !== undefined) return;
  deleteTable(rootDir, former.content.input.id);
  dropProposal(rootDir, name);
}

export interface HandOverAnswer extends SavedAnswer {
  /** Tables of requests handed over long ago, which go on the person's word. */
  past?: string[];
}

export async function makeHandOver(data: unknown, places: KeepPlaces, now: number = Date.now()): Promise<HandOverAnswer> {
  const read = input.safeParse(data);
  if (!read.success) throw new HandOverRefusal(`Invalid hand-over input: ${issueLines(read.error).join("; ")}`);
  const given = read.data;
  const setting = readHandOverSetting(places.rootDir);
  const receiver = setting.receivers.find((entry) => entry.name === given.receiver);
  if (receiver === undefined) throw new HandOverRefusal(`No receiver is named ${given.receiver} (named: ${setting.receivers.map((entry) => entry.name).join(", ") || "none"}).`);
  const project = projectOf(places, given.project);
  refuseOwnSession(places.rootDir);
  checkFolder(receiver.folder);
  const workspaces = workspacesOfText(places.instance, project.workspace, given.pieces.map((piece) => piece.source));
  refuseUnallowed(places.instance, workspaces, receiver.name, receiver.folder);
  if (given.instead !== undefined) readProposal(places.rootDir, given.instead);
  addNames(project.dir, given.pointedOut);

  const { request, masked, lists, noLists } = await prepared(given, receiver, setting.name, places, project, now);
  const text = writeRequest(request);
  const checked = readRequest(text);
  if (!checked.ok) throw new HandOverRefusal(`The request would not be taken: ${checked.fault}.`);
  const content: HandOverContent = {
    form: "request",
    id: request.id,
    project: project.project,
    receiver: receiver.name,
    folder: receiver.folder,
    masked: masked !== undefined,
    file: `requests/${request.id}.json`,
    text,
    counts: masked?.counts ?? noCounts(),
    ...statementsOf(
      {
        form: "request",
        masked: masked !== undefined,
        project,
        texts: textsOf(request).map((one) => one.text),
        originals: [given.wanted, given.done, ...given.pieces.flatMap((piece) => [piece.text, piece.source])],
        sources: given.pieces.map((piece) => piece.source),
        lists,
        noLists,
      },
      places.instance,
    ),
  };
  refuseTooLong(content);

  const { past } = tidyTables(places.rootDir, now);
  writeTable(places.rootDir, request.id, { ...(masked?.table ?? { values: {}, ownShapes: [] }), receiver: receiver.name, madeOn: request.at });
  let answer: SavedAnswer;
  try {
    answer = savedAnswer({ kind: "hand-over", input: content }, places);
  } catch (error) {
    deleteTable(places.rootDir, request.id);
    throw error;
  }
  if (given.instead !== undefined) takeAway(places.rootDir, given.instead);
  return { ...answer, ...(past.length === 0 ? {} : { past }) };
}

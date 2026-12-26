import type { KeepPlaces } from "../rules/keep.js";
import { refuseUnallowed, workspacesOfText } from "./allowed.js";
import { ASKER_NAME_MASKED, OWN_RECEIVER_UNMASKED } from "./choices.js";
import { readRequest, readResult, writeRequest, writeResult } from "./forms.js";
import { resultTexts } from "./receive.js";
import { listsOf, noCounts, projectOf, refuseSecrets, refuseSelectors, refuseUnseen, textsOf } from "./make.js";
import { KINDS, secondLook, unmask, type Kind } from "./mask.js";
import { writeForm } from "./place.js";
import { readHandOverSetting } from "./settings.js";
import type { HandOverContent } from "./shown.js";
import { statementsOf, type Statements } from "./statements.js";
import { readTable, writeTable, type HandOverTable } from "./table.js";

/**
 * The keeping of a hand-over, on the person's yes. The mark says only that the content is the one that
 * was shown, and a script can write a proposal with a fitting mark, so all of it is looked at again.
 */

const AGAIN = "Make it again with hand-over and show the person its new text.";

const refuse = (what: string): never => {
  throw new Error(`Nothing was written: ${what}. ${AGAIN}`);
};

const sameList = (one: readonly string[], other: readonly string[]): boolean => JSON.stringify(one) === JSON.stringify(other);

/** Every statement of the question made again as things are now; one that differs was not true of what was shown. */
function lookAtStatements(held: HandOverContent, now: Statements): void {
  for (const [field, value] of Object.entries(now)) {
    const shown = held[field as keyof Statements];
    if (Array.isArray(value) ? sameList(value, shown as string[]) : value === shown) continue;
    refuse(field === "neverLeaves" || field === "workspaces" ? "the workspace's mark is not what the question said" : `the question's ${field} is not what holds now`);
  }
}

/** A result is not masked and has no table; the rest is looked at as for a request. */
async function keepResult(held: HandOverContent, places: KeepPlaces): Promise<{ written: string }> {
  const source = readHandOverSetting(places.rootDir).takesFrom.find((entry) => entry.name === held.receiver);
  if (source === undefined) return refuse(`this install takes nothing from ${held.receiver} any more`);
  if (source.folder !== held.folder) refuse(`the folder of ${held.receiver} is now ${source.folder}, and ${held.folder} was shown`);
  const read = readResult(held.text);
  if (!read.ok) return refuse(`the text is no result (${read.fault})`);
  if (writeResult(read.form) !== held.text) refuse("the text is not as the product writes a result");
  if (read.form.id !== held.id || held.file !== `results/${held.id}.json` || held.masked) refuse("the file's name, the id in it and what the question said do not agree");
  if (KINDS.some((kind) => held.counts[kind] !== 0)) refuse("the counts do not agree");
  const texts = resultTexts(read.form);
  refuseUnseen(texts);
  refuseSecrets(texts);
  const project = projectOf(places, held.project);
  refuseUnallowed(places.instance, [project.workspace], held.receiver, held.folder);
  const { lists, noLists } = await listsOf(places, project);
  const all = texts.map((one) => one.text);
  lookAtStatements(held, statementsOf({ form: "result", masked: false, project, texts: all, originals: all, sources: [], lists, noLists }, places.instance));
  writeForm(source.folder, "results", held.id, held.text);
  return { written: `${source.folder}/${held.file}` };
}

const countsOf = (table: HandOverTable): Record<Kind, number> => {
  const counts = noCounts();
  for (const standIn of Object.keys(table.values)) {
    const kind = KINDS.find((one) => standIn.startsWith(`${one}_`));
    if (kind !== undefined) counts[kind] += 1;
  }
  return counts;
};

/** A request is looked at as it was at the making, against the lists, the table and the setting as they are now. */
async function lookAtRequest(held: HandOverContent, own: boolean, asker: string, places: KeepPlaces): Promise<HandOverTable> {
  const read = readRequest(held.text);
  if (!read.ok) return refuse(`the text is no request (${read.fault})`);
  const request = read.form;
  if (writeRequest(request) !== held.text) refuse("the text is not as the product writes a request");
  if (request.id !== held.id || held.file !== `requests/${held.id}.json`) refuse("the file's name and the id in it do not agree");
  if (!ASKER_NAME_MASKED && request.asker !== asker) refuse(`the asker's name is not the one of the setting, ${asker}`);
  const project = projectOf(places, held.project);
  const texts = [...textsOf(request), { place: "the asker's name", text: request.asker }];
  refuseUnseen(texts);
  refuseSelectors(texts);
  refuseSecrets(texts);
  if (held.masked === (own && OWN_RECEIVER_UNMASKED)) refuse("whether it is masked does not agree with the setting of the receiver");
  const table = readTable(places.rootDir, held.id);
  if (table === undefined || table.receiver !== held.receiver) return refuse("the table of this request is gone or is another receiver's");
  const counts = countsOf(table);
  if (KINDS.some((kind) => counts[kind] !== held.counts[kind])) refuse("the counts do not agree with the table");

  const listed = await listsOf(places, project);
  const lists = { names: [...listed.lists.names, ...(ASKER_NAME_MASKED ? [{ name: request.asker, parts: true }] : [])], stay: listed.lists.stay };
  if (held.masked) {
    for (const { place, text } of texts.slice(0, ASKER_NAME_MASKED ? undefined : -1)) {
      if (secondLook(text, lists).length > 0) refuse(`${place} holds what the lists and the kinds as they are now would mask`);
    }
  }
  const back = (text: string): string => unmask(text, table).text;
  const sources = request.pieces.map((piece) => back(piece.source));
  refuseUnallowed(places.instance, workspacesOfText(places.instance, project.workspace, sources), held.receiver, held.folder);
  const shown = textsOf(request).map((one) => one.text);
  lookAtStatements(held, statementsOf({ form: "request", masked: held.masked, project, texts: shown, originals: shown.map(back), sources, lists, noLists: listed.noLists }, places.instance));
  return table;
}

export async function keepHandOver(held: HandOverContent, places: KeepPlaces, now: number = Date.now()): Promise<{ written: string }> {
  if (held.form === "result") return keepResult(held, places);
  const setting = readHandOverSetting(places.rootDir);
  const receiver = setting.receivers.find((entry) => entry.name === held.receiver);
  if (receiver === undefined) return refuse(`no receiver is named ${held.receiver} any more`);
  if (receiver.folder !== held.folder) refuse(`the folder of ${held.receiver} is now ${receiver.folder}, and ${held.folder} was shown`);
  const table = await lookAtRequest(held, receiver.own, setting.name, places);
  writeForm(receiver.folder, "requests", held.id, held.text);
  writeTable(places.rootDir, held.id, { ...table, handedOn: table.handedOn ?? new Date(now).toISOString(), folder: receiver.folder });
  return { written: `${receiver.folder}/${held.file}` };
}

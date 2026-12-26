import { z } from "zod";
import { savedAnswer, type KeepPlaces } from "../rules/keep.js";
import { issueLines } from "../utils/errors.js";
import { refuseUnallowed } from "./allowed.js";
import { FORM_VERSION, readRequest, readResult, writeResult, type Request, type Result } from "./forms.js";
import { HandOverRefusal, listsOf, noCounts, projectOf, refuseOwnSession, refuseSecrets, refuseTooLong, refuseUnseen, takeAway, type HandOverAnswer } from "./make.js";
import { checkFolder, listForms } from "./place.js";
import { readFrom, shownSafely } from "./read.js";
import { readHandOverSetting, type Source } from "./settings.js";
import type { HandOverContent } from "./shown.js";
import { statementsOf } from "./statements.js";

/** The receiver's side: the requests of the places this install takes from, and a result for one of them. */

const inInput = z.strictObject({ from: z.string().optional(), id: z.string().optional() });

function sourceNamed(rootDir: string, name: string): Source {
  const { takesFrom } = readHandOverSetting(rootDir);
  const source = takesFrom.find((entry) => entry.name === name);
  if (source === undefined) throw new HandOverRefusal(`This install takes nothing from ${name} (takesFrom: ${takesFrom.map((entry) => entry.name).join(", ") || "none"}).`);
  return source;
}

export interface Listed {
  from: string;
  folder: string;
  requests: Pick<Request, "id" | "asker" | "at" | "wanted" | "allowed">[];
  /** Files that are no request, each with why. */
  bad: { file: string; fault: string }[];
  fault?: string;
}

function listOf({ name, folder }: Source): Listed {
  const listed: Listed = { from: name, folder, requests: [], bad: [] };
  try {
    checkFolder(folder);
    for (const id of listForms(folder, "requests")) {
      const read = readFrom(folder, "requests", id, readRequest);
      if (read.ok) listed.requests.push({ id, asker: read.form.asker, at: read.form.at, wanted: read.form.wanted.split("\n")[0].slice(0, 200), allowed: read.form.allowed });
      else listed.bad.push({ file: `requests/${id}.json`, fault: read.fault });
    }
  } catch (error) {
    listed.fault = (error as Error).message;
  }
  return listed;
}

function requestOf(source: Source, id: string): Request {
  checkFolder(source.folder);
  if (!listForms(source.folder, "requests").includes(id)) throw new HandOverRefusal(`${source.name} has no request ${id} in ${source.folder}.`);
  const read = readFrom(source.folder, "requests", id, readRequest);
  if (!read.ok) throw new HandOverRefusal(`The request ${id} is not taken: ${read.fault}.`);
  return read.form;
}

/** Without an id every request is listed; with one it is shown whole. */
export function handOverIn(data: unknown, rootDir: string): { places: Listed[] } | { from: string; request: Request } {
  const read = inInput.safeParse(data ?? {});
  if (!read.success) throw new HandOverRefusal(`Invalid hand-over-in input: ${issueLines(read.error).join("; ")}`);
  const { from, id } = read.data;
  if (id !== undefined) {
    if (from === undefined) throw new HandOverRefusal("hand-over-in shows one request by from and id.");
    return shownSafely({ from, request: requestOf(sourceNamed(rootDir, from), id) });
  }
  const sources = from === undefined ? readHandOverSetting(rootDir).takesFrom : [sourceNamed(rootDir, from)];
  return shownSafely({ places: sources.map(listOf) });
}

const answerInput = z.strictObject({
  from: z.string(),
  id: z.string(),
  project: z.string({ error: "the project the work was done in is needed" }),
  outcome: z.enum(["done", "refused", "needs-an-answer", "failed"]),
  text: z.string(),
  files: z.array(z.string()).default([]),
  doneOutside: z.string().optional(),
  instead: z.string().optional(),
});

export const resultTexts = (result: Result): { place: string; text: string }[] => [
  { place: "the text", text: result.text },
  ...result.files.map((text, at) => ({ place: `file name ${at + 1}`, text })),
  ...(result.doneOutside === undefined ? [] : [{ place: "what was done outside", text: result.doneOutside }]),
];

/** A result leaves this install as a request does: written by a session that had read another's text, so the person sees it first. */
export async function handOverAnswer(data: unknown, places: KeepPlaces): Promise<HandOverAnswer> {
  const read = answerInput.safeParse(data);
  if (!read.success) throw new HandOverRefusal(`Invalid hand-over-answer input: ${issueLines(read.error).join("; ")}`);
  const { from, id, project: projectName, instead, ...given } = read.data;
  const source = sourceNamed(places.rootDir, from);
  const project = projectOf(places, projectName);
  refuseOwnSession(places.rootDir);
  requestOf(source, id);
  refuseUnallowed(places.instance, [project.workspace], source.name, source.folder);

  const result: Result = { version: FORM_VERSION, id, ...given };
  const texts = resultTexts(result);
  refuseUnseen(texts);
  refuseSecrets(texts);
  const text = writeResult(result);
  const checked = readResult(text);
  if (!checked.ok) throw new HandOverRefusal(`The result would not be taken: ${checked.fault}.`);

  const { lists, noLists } = await listsOf(places, project);
  const all = texts.map((one) => one.text);
  const content: HandOverContent = {
    form: "result",
    id,
    project: project.project,
    receiver: source.name,
    folder: source.folder,
    masked: false,
    file: `results/${id}.json`,
    text,
    counts: noCounts(),
    ...statementsOf({ form: "result", masked: false, project, texts: all, originals: all, sources: [], lists, noLists }, places.instance),
  };
  refuseTooLong(content);
  const answer = savedAnswer({ kind: "hand-over", input: content }, places);
  if (instead !== undefined) takeAway(places.rootDir, instead);
  return answer;
}

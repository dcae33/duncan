import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readPlain } from "../utils/plain-read.js";

/**
 * What a session asks the person and what the person answers, as files in two folders of the session's
 * own: the approval tool inside the sandbox writes a request in the one it may write, and the host
 * outside writes the answer in the other, which stays read-only inside. Both sides read and write them
 * here and nowhere else. A file is written beside and linked to its name, so a reader never sees half of
 * one and a second writer finds the first one's file there.
 */

export const ASKED_FOLDER = "asked";
export const ANSWERS_FOLDER = "answers";

/** The two folders of a session, in its folder under the host's records. */
export const askingFoldersOf = (sessionFolder: string): { asked: string; answers: string } => ({ asked: join(sessionFolder, ASKED_FOLDER), answers: join(sessionFolder, ANSWERS_FOLDER) });

/** The command line's own tool for questions, which reaches the approval tool as any other step. */
export const QUESTION_TOOL = "AskUserQuestion";

/** Above this the whole of a request cannot be shown to the person, and what is not shown is not approved. */
export const LONGEST_SHOWN_BYTES = 64 * 1024;

/** Several choices of one question, as the command line wants them in one answer. */
export const CHOICES_JOINER = ", ";

/** The identifier the command line gives the use of a tool, which names both files: nothing else can name a file outside the folder. */
const STEP_ID = /^[A-Za-z0-9_-]{1,128}$/;

export const isStepId = (id: string): boolean => STEP_ID.test(id);

const FILE_SUFFIX = ".json";

const requestSchema = z.strictObject({
  format: z.literal(1),
  id: z.string().regex(STEP_ID),
  tool: z.string().min(1),
  input: z.record(z.string(), z.unknown()),
  at: z.string(),
});
export type StepRequest = z.infer<typeof requestSchema>;

const optionSchema = z.object({ label: z.string(), description: z.string().optional() });
export const questionSchema = z.object({ question: z.string().min(1), header: z.string().optional(), options: z.array(optionSchema), multiSelect: z.boolean().optional() });
export type AskedQuestion = z.infer<typeof questionSchema>;
const questionsSchema = z.object({ questions: z.array(questionSchema).min(1) });

export const stepAnswerSchema = z.discriminatedUnion("decision", [
  z.strictObject({ format: z.literal(1), id: z.string().regex(STEP_ID), at: z.string(), decision: z.literal("allow"), input: z.record(z.string(), z.unknown()) }),
  z.strictObject({ format: z.literal(1), id: z.string().regex(STEP_ID), at: z.string(), decision: z.literal("refuse"), words: z.string().optional() }),
  z.strictObject({ format: z.literal(1), id: z.string().regex(STEP_ID), at: z.string(), decision: z.literal("answer"), questions: z.array(questionSchema), answers: z.record(z.string(), z.string()) }),
]);
export type StepAnswer = z.infer<typeof stepAnswerSchema>;

/** What the person decided, without the identifier and the time, which the writer adds. */
export type Decision = { decision: "allow"; input: Record<string, unknown> } | { decision: "refuse"; words?: string } | { decision: "answer"; questions: AskedQuestion[]; answers: Record<string, string> };

export type ReadRequest = { request: StepRequest } | { refused: string };

export class StepIdError extends Error {}

function fileOf(folder: string, id: string): string {
  if (!isStepId(id)) throw new StepIdError(`${JSON.stringify(id)} is not the identifier of a step, so no file is named by it`);
  return join(folder, `${id}${FILE_SUFFIX}`);
}

/** Written beside and linked to its name, which fails when the name is taken: the file there stays whole and first. */
function writeOnce(path: string, value: unknown): boolean {
  const next = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.next`;
  writeFileSync(next, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
  try {
    linkSync(next, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    rmSync(next, { force: true });
  }
}

/** The approval tool's side: write what is asked. False when a request of that identifier is there already. */
export function writeRequest(folder: string, given: { id: string; tool: string; input: Record<string, unknown>; at?: Date }): boolean {
  const path = fileOf(folder, given.id);
  mkdirSync(folder, { recursive: true });
  return writeOnce(path, { format: 1, id: given.id, tool: given.tool, input: given.input, at: (given.at ?? new Date()).toISOString() } satisfies StepRequest);
}

/** What the plain reading answers for a pipe, a folder or a file too large, and an open for a link and a socket. */
const NOT_PLAIN_CODES = new Set(["NOTPLAIN", "ELOOP", "EMLINK", "ENXIO"]);

function readJson(path: string): { value: unknown } | { refused: string } | undefined {
  let text: string;
  try {
    // A session writes the folder it asks in, so nothing there is waited for or followed.
    text = readPlain(path);
  } catch (error) {
    return NOT_PLAIN_CODES.has((error as NodeJS.ErrnoException).code ?? "") ? { refused: "it is not a plain file of a size the host reads" } : undefined;
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { refused: "it is not JSON, or not all of it" };
  }
}

/** A request as the host reads it: undefined while there is none, refused with its reason when it is not of the form. */
export function readRequest(folder: string, id: string): ReadRequest | undefined {
  if (!isStepId(id)) return { refused: `its identifier ${JSON.stringify(id)} cannot name a file` };
  const read = readJson(fileOf(folder, id));
  if (read === undefined || "refused" in read) return read;
  const checked = requestSchema.safeParse(read.value);
  if (!checked.success) return { refused: "it is not a request of the form the host reads" };
  if (checked.data.id !== id) return { refused: "it names another step than its file" };
  return { request: checked.data };
}

/** The identifiers of the files in the folder that are not being written, in the order of their names; a name that cannot be an identifier is given as it is, for the reader to refuse. */
export function requestNames(folder: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(FILE_SUFFIX))
    .map((name) => name.slice(0, -FILE_SUFFIX.length))
    .sort();
}

/** The questions of a request for the command line's tool for questions, or undefined when it is not one or not of that form. */
export function questionsOf(request: StepRequest): AskedQuestion[] | undefined {
  if (request.tool !== QUESTION_TOOL) return undefined;
  const checked = questionsSchema.safeParse(request.input);
  return checked.success ? checked.data.questions : undefined;
}

/** Whether the whole of the request is more than a page shows. */
export const isTooLongToShow = (request: Pick<StepRequest, "tool" | "input">): boolean => Buffer.byteLength(JSON.stringify({ tool: request.tool, input: request.input })) > LONGEST_SHOWN_BYTES;

export type WriteAnswer = { written: StepAnswer } | { answeredAlready: StepAnswer };

/** The host's side: write the person's answer, once. A second writer is told the answer that is there. */
export function writeAnswer(folder: string, id: string, decision: Decision, at: Date = new Date()): WriteAnswer {
  const path = fileOf(folder, id);
  mkdirSync(folder, { recursive: true });
  const answer = stepAnswerSchema.parse({ format: 1, id, at: at.toISOString(), ...decision });
  if (writeOnce(path, answer)) return { written: answer };
  const present = readAnswer(folder, id);
  if (present === undefined) throw new Error(`the answer to ${id} is there and cannot be read`);
  return { answeredAlready: present };
}

/** The answer to a step, once it is there whole and of the form; undefined before. */
export function readAnswer(folder: string, id: string): StepAnswer | undefined {
  if (!isStepId(id)) return undefined;
  const read = readJson(fileOf(folder, id));
  if (read === undefined || "refused" in read) return undefined;
  const checked = stepAnswerSchema.safeParse(read.value);
  return checked.success && checked.data.id === id ? checked.data : undefined;
}

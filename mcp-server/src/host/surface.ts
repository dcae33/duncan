import { z } from "zod";
import { MODEL_CLASSES } from "../utils/model-classes.js";
import { stepAnswerSchema } from "./asking.js";
import { heldStepSchema, sessionRecordSchema, waitingMessageSchema } from "./sessions.js";

/**
 * What a program that runs the host is promised, stated once: each address, what it takes and what it
 * answers. The server reads its requests by these forms. The number is raised when something here is
 * taken away, renamed, given another meaning or newly required; what is added joins the parts instead.
 */

export const SURFACE_VERSION = 1;
export const SURFACE_PARTS = ["names", "reach", "caps", "costs", "line"];

const sessionId = z.string().min(1);
const words = z.string().optional();
// A message of spaces alone is none: the agent's program would refuse it in its own words.
const written = z.string().regex(/\S/);
const questionAnswer = z.union([z.strictObject({ choices: z.array(z.string()) }), z.strictObject({ words: z.string() })]);
const folders = z.array(z.string()).optional();
export const reachSchema = z.strictObject({ read: folders, write: folders });
export const NOT_A_REACH = 'A reach is {"read": [full paths], "write": [full paths]}; a list may be left out, and nothing else is taken. No session was started.';
export const NO_REACH_HERE = "A reach is named when a session is started: a question takes none, and neither does a message. Nothing was done.";
// Taken as it comes, so that a name of a wrong form is refused as such and not as a body of a wrong form.
const name = z.unknown().optional();
// Taken as it comes too, so that a wrong one is refused in the words of a cap.
const capUsd = z.unknown().optional();

const started = z.object({ session: sessionRecordSchema });
const taken = z.object({ message: waitingMessageSchema, waits: z.boolean() });
const answered = z.object({ answered: stepAnswerSchema, session: z.string(), step: heldStepSchema });

const NAME_OF_A_START = "whom it is for, which may be left out";
const NAME_OF_AN_ACT = "the name the session was started for, left out where it has none";
const CAP_OF_A_RUN = "the most this run may spend in dollars, which may be left out";

/** A write: the form of its body, the sentence that says the form, what its name is for, and what it answers. */
function write<T>(body: z.ZodType<T>, says: string, nameIs: string, answers: z.ZodType, takes: { cap?: true } = {}): { body: z.ZodType<T>; says: string; nameIs: string; answers: z.ZodType; cap?: true } {
  return { body, says, nameIs, answers, ...takes };
}

/** Each is a POST of /api/ and its name here, with a JSON body. */
export const WRITES = {
  "session-start": write(
    z.strictObject({ project: z.string().nullable(), words: written, modelClass: z.string().optional(), name, reach: reachSchema.optional(), capUsd }),
    `{"project": the name of a project or null, "words": what is wanted, "modelClass": one of ${MODEL_CLASSES.join(", ")}, which may be left out}`,
    NAME_OF_A_START,
    started,
    { cap: true },
  ),
  "session-ask": write(z.strictObject({ words: written, name, capUsd }), '{"words": what you want to know}', NAME_OF_A_START, started, { cap: true }),
  "session-send": write(z.strictObject({ session: sessionId, text: written, name, capUsd }), '{"session": its identifier, "text": the message}', NAME_OF_AN_ACT, taken, { cap: true }),
  "session-take-back": write(z.strictObject({ session: sessionId, message: z.string().min(1), name }), '{"session": its identifier, "message": the identifier of the waiting message}', NAME_OF_AN_ACT, z.object({ takenBack: z.string() })),
  "session-stop": write(z.strictObject({ session: sessionId, name }), '{"session": its identifier}', NAME_OF_AN_ACT, z.object({ stopped: z.literal(true), sentence: z.string() })),
  "session-go-on": write(z.strictObject({ session: sessionId, name, capUsd }), '{"session": its identifier}', NAME_OF_AN_ACT, taken, { cap: true }),
  "session-answer-step": write(
    z.strictObject({ session: sessionId, step: z.string().min(1), decision: z.enum(["allow", "refuse"]), words, name }),
    '{"session": its identifier, "step": the identifier of the step, "decision": "allow" or "refuse", "words": for the agent, with a refusal only}',
    NAME_OF_AN_ACT,
    answered,
  ),
  "session-answer-question": write(
    z.union([
      z.strictObject({ session: sessionId, step: z.string().min(1), decision: z.literal("answer"), answers: z.record(z.string(), questionAnswer), name }),
      z.strictObject({ session: sessionId, step: z.string().min(1), decision: z.literal("refuse"), words, name }),
    ]),
    '{"session": its identifier, "step": the identifier of the question, "decision": "answer" with "answers" (for each question, {"choices": [labels]} or {"words": your own}), or "refuse" with "words" for the agent}',
    NAME_OF_AN_ACT,
    answered,
  ),
};
export type WriteCommand = keyof typeof WRITES;

/** The sentence that says a write's form; a program reads it, so on its host the name and the cap are said too. */
export function formSentence(command: WriteCommand, isForProgram: boolean): string {
  const { says, nameIs, cap } = WRITES[command];
  if (!isForProgram) return says;
  return `${says.slice(0, -1)}, ${cap === true ? `"capUsd": ${CAP_OF_A_RUN}, ` : ""}"name": ${nameIs}}`;
}

const sessionEvent = z.union([z.object({ run: z.number(), at: z.string(), line: z.string() }), z.object({ run: z.number(), at: z.string(), host: z.string() })]);
const placed = { place: z.number(), event: sessionEvent };

/** A read: its path, with {id} for a session's identifier, whether it takes a name, the other entries of its query, and what it answers. */
export interface SurfaceRead {
  path: string;
  takesName: boolean;
  query: readonly string[];
  answers: z.ZodType;
}

/** Each is a GET; the stream answers events of the kinds named here, each with its data. */
export const READS = {
  list: { path: "/host/sessions", takesName: true, query: [], answers: z.object({ sessions: z.array(sessionRecordSchema), hidden: z.array(z.object({ folder: z.string(), reason: z.string() })).optional() }) },
  session: { path: "/host/sessions/{id}", takesName: true, query: [], answers: sessionRecordSchema },
  events: { path: "/host/sessions/{id}/events", takesName: true, query: ["after"], answers: z.object({ events: z.array(z.object(placed)), last: z.number() }) },
  stream: { path: "/host/sessions/{id}/stream", takesName: true, query: ["after"], answers: z.object({ line: z.object({ id: z.number(), data: sessionEvent }), state: sessionRecordSchema, ping: z.object({}) }) },
  waiting: { path: "/host/waiting", takesName: true, query: [], answers: z.object({ count: z.number(), oldest: z.string().nullable() }) },
  surface: { path: "/host/surface", takesName: false, query: [], answers: z.object({ version: z.number(), parts: z.array(z.string()) }) },
} satisfies Record<string, SurfaceRead>;

/** A refusal in data; a read of a session that is not there answers 404 with plain words instead. */
export const REFUSAL = z.object({ error: z.string() });

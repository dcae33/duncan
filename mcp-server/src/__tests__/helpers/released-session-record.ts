import { z } from "zod";
import { questionSchema } from "../../host/asking";
import { RUN_ENDS, SESSION_STATES } from "../../host/sessions";
import { MODEL_CLASSES } from "../../utils/model-classes";

/** The record's form as the release before names reads it, cut from that release's source and left as it was. */

const SESSION_ID = /^[0-9a-f]{32}$/;

const waitingMessageSchema = z.object({ id: z.string(), text: z.string(), at: z.string(), by: z.literal("host").optional() });

const tokensSchema = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheCreation: z.number() });

/** The run that is going: its number, and the host and the process group it runs in, so a later host can tell whether it is left. */
const runningSchema = z.object({
  number: z.number(),
  startedAt: z.string(),
  host: z.object({ pid: z.number(), processStarted: z.string().nullable(), pidSpace: z.string().nullable(), boot: z.string().nullable().optional() }),
  group: z.object({ pid: z.number(), processStarted: z.string().nullable() }).optional(),
});

/** A step the session asks the person about, held while the run waits for the answer; a question's are read out of its input. */
const heldSchema = z.object({ id: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()), at: z.string(), run: z.number(), questions: z.array(questionSchema).optional() });

const recordSchema = z.object({
  /** A question is written in a format of its own, which a host of a release before does not take for a session's: it hides it, and never goes on there as a session that writes. */
  format: z.union([z.literal(1), z.literal(2)]),
  /** Set when the record is made and never changed: a question only reads. Nothing for a session. */
  kind: z.literal("question").optional(),
  id: z.string().regex(SESSION_ID),
  project: z.string().nullable(),
  firstWords: z.string(),
  /** The paired device that started the session, which is how the use from a phone is counted. */
  device: z.object({ id: z.string(), name: z.string() }).optional(),
  /** The class of model every run of the session asks for, written at its start; a session from before has none and names no model. */
  modelClass: z.enum(MODEL_CLASSES).optional(),
  state: z.enum(SESSION_STATES),
  startedAt: z.string(),
  changedAt: z.string(),
  /** The identifier the CLI gave the conversation, from the first event that carried one. */
  conversation: z.string().nullable(),
  /** Set when a message started the conversation anew, since there was no earlier conversation to continue. */
  conversationNote: z.string().optional(),
  waiting: z.array(waitingMessageSchema),
  /** Where the session stands in the host's line, while it waits its turn: 1 is next. */
  place: z.number().optional(),
  runs: z.number(),
  tokens: tokensSchema,
  costUsd: z.number(),
  /** The last total its conversation reported: the CLI reports a continued conversation's cost since it began. */
  conversationCostUsd: z.number().optional(),
  lastEnd: z.object({ how: z.enum(RUN_ENDS), at: z.string(), reason: z.string().optional() }).optional(),
  lastLine: z.string().optional(),
  running: runningSchema.optional(),
  /** What the session asks the person and waits for, in the order it came. */
  held: z.array(heldSchema).optional(),
  /** The steps that waited for the person when the run was interrupted, which were not taken, for the message that goes on. */
  waited: z.array(z.string()).optional(),
  /** Set while the session is interrupted because its run lost the connection to the model. */
  lostConnection: z.literal(true).optional(),
}).refine((record) => (record.format === 2) === (record.kind === "question"));

export { recordSchema as releasedRecordSchema };

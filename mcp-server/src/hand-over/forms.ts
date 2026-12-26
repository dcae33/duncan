import { randomBytes } from "node:crypto";
import { z } from "zod";

/** The two forms of a hand-over, a request and its result, as two installs exchange them. */

export const FORM_VERSION = 1;

/** A file in bytes, a piece in characters, and the number of pieces. */
export const LIMITS = { file: 1024 * 1024, piece: 200_000, pieces: 50 } as const;

export const newId = (): string => randomBytes(16).toString("hex");

export const isFormId = (id: string): boolean => /^[a-z0-9]{1,64}$/.test(id);

// A text stands in the file as the list of its lines, so that the person who is shown the file can read it.
const text = z
  .array(z.string().refine((line) => !line.includes("\n"), "a line holds no line end"))
  .min(1)
  .transform((lines) => lines.join("\n"));

const id = z.string().refine(isFormId, "small letters and digits only");

const plainName = z.string().refine((name) => name !== "" && name !== "." && !/[\\/]|\.\./.test(name), "a plain file name, without a slash, a backslash or two dots");

const piece = z.strictObject({
  text: text.refine((value) => value.length <= LIMITS.piece, `at most ${LIMITS.piece} characters`),
  source: z.string(),
  writtenBy: z.enum(["asker", "other"]),
});

const request = z.strictObject({
  version: z.literal(FORM_VERSION),
  id,
  asker: z.string().min(1),
  at: z.iso.datetime({ offset: true }),
  wanted: text,
  done: text,
  pieces: z.array(piece).max(LIMITS.pieces, `at most ${LIMITS.pieces} pieces`),
  allowed: z.enum(["answer-only", "work-with-a-yes"]),
});

const result = z.strictObject({
  version: z.literal(FORM_VERSION),
  id,
  outcome: z.enum(["done", "refused", "needs-an-answer", "failed"]),
  text,
  files: z.array(plainName),
  doneOutside: text.optional(),
});

export type Request = z.output<typeof request>;
export type Result = z.output<typeof result>;
export type Piece = Request["pieces"][number];
export type Read<Form> = { ok: true; form: Form } | { ok: false; fault: string };

function faultOf(issue: z.core.$ZodIssue): string {
  const field = issue.path.join(".");
  if (issue.code === "unrecognized_keys") return `unknown field "${issue.keys[0].slice(0, 60)}"${field ? ` in ${field}` : ""}`;
  if (issue.code === "custom" || issue.code === "too_big") return `${field}: ${issue.message}`;
  if (issue.code === "invalid_value") return `${field}: one of ${issue.values.join(", ")}`;
  if (issue.code === "invalid_format") return `${field}: a time such as 2026-01-31T12:00:00Z`;
  return `${field}: missing, or not of the kind this form takes`;
}

function read<Schema extends z.ZodType>(schema: Schema, file: string): Read<z.output<Schema>> {
  if (Buffer.byteLength(file, "utf-8") > LIMITS.file) return { ok: false, fault: `the file is over ${LIMITS.file} bytes` };
  let value: unknown;
  try {
    value = JSON.parse(file);
  } catch {
    // The parser's own message quotes the file.
    return { ok: false, fault: "the file is not JSON" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, fault: "the file holds no JSON object" };
  // Before the fields: a newer form has some this one does not know.
  const { version } = value as { version?: unknown };
  if (typeof version === "number" && version > FORM_VERSION) {
    return { ok: false, fault: `the file is of version ${version}, newer than version ${FORM_VERSION} that this install reads; upgrade this install` };
  }
  if (version !== FORM_VERSION) return { ok: false, fault: `version: missing or not ${FORM_VERSION}` };
  const parsed = schema.safeParse(value);
  return parsed.success ? { ok: true, form: parsed.data } : { ok: false, fault: faultOf(parsed.error.issues[0]) };
}

export const readRequest = (file: string): Read<Request> => read(request, file);
export const readResult = (file: string): Read<Result> => read(result, file);

const lines = (value: string): string[] => value.split("\n");
const written = (form: object): string => `${JSON.stringify(form, null, 2)}\n`;

export function writeRequest(form: Request): string {
  return written({
    ...form,
    wanted: lines(form.wanted),
    done: lines(form.done),
    pieces: form.pieces.map((one) => ({ ...one, text: lines(one.text) })),
  });
}

export function writeResult(form: Result): string {
  return written({ ...form, text: lines(form.text), ...(form.doneOutside === undefined ? {} : { doneOutside: lines(form.doneOutside) }) });
}

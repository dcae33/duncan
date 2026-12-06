import { parse } from "yaml";
import { z } from "zod";
import { issueLines } from "../benchmark/pillars.js";

/**
 * The night shift's operator-authored files, all strict: a field the schema does not know is refused
 * by name, so a typo never silently becomes a default. Phase 1 queues benchmark rounds and runs free
 * jobs; any other kind of job is refused by name.
 */

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a lowercase slug (letters, digits, hyphens)");

const isoTime = z.string().refine((value) => !Number.isNaN(Date.parse(value)), "must be an ISO time");

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date as YYYY-MM-DD");

export const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

export const MAX_TIMEOUT_MINUTES = 120;
export const DEFAULT_TIMEOUT_MINUTES = 30;

export const QUEUE_KINDS = ["benchmark"] as const;

export const queueEntrySchema = z.strictObject({
  id: slug,
  kind: z.string().superRefine((kind, context) => {
    if (!(QUEUE_KINDS as readonly string[]).includes(kind)) {
      context.addIssue({
        code: "custom",
        message: `kind "${kind}" is refused: the night shift of this version queues only ${QUEUE_KINDS.join(", ")}; a codebase grant or an overnight task is not supported`,
      });
    }
  }),
  planId: z.string().regex(/^[\w-]+$/, "must be a benchmark plan id"),
  queuedAt: isoTime,
  note: z.string().min(1).optional(),
});

export type QueueEntry = z.infer<typeof queueEntrySchema>;

/** A command that starts a model, or names the benchmark runner, is not a free job. */
function refuseModelCommand(command: string[], context: z.RefinementCtx): void {
  const program = command[0]?.split(/[\\/]/).pop() ?? "";
  if (program === "claude") {
    context.addIssue({ code: "custom", path: [0], message: 'a standing job is free and never starts a model: "claude" is refused' });
  }
  const named = command.findIndex((argument) => argument.includes("benchmark-run"));
  if (named !== -1) {
    context.addIssue({ code: "custom", path: [named], message: 'a standing job is free and never starts a benchmark round: "benchmark-run" is refused' });
  }
  const evaluation = command.findIndex((argument) => argument.includes("memory-recall-eval"));
  if (evaluation !== -1) {
    context.addIssue({ code: "custom", path: [evaluation], message: 'a standing job is free and the recall eval spends usage: "memory-recall-eval" is refused' });
  }
}

const standingJobSchema = z.strictObject({
  id: slug,
  /** An argv, never a shell string. */
  command: z.array(z.string().min(1)).min(1, "must be an argv with at least the program").superRefine(refuseModelCommand),
  /** Relative to the config root. */
  cwd: z
    .string()
    .min(1)
    .refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), "must be relative to the config root and stay inside it"),
  timeoutMinutes: z.number().int().min(1).max(MAX_TIMEOUT_MINUTES).default(DEFAULT_TIMEOUT_MINUTES),
  days: z.array(z.enum(WEEKDAYS)).min(1).optional(),
});

export type StandingJob = z.infer<typeof standingJobSchema>;

const standingSchema = z
  .strictObject({ jobs: z.array(standingJobSchema) })
  .refine((file) => new Set(file.jobs.map((job) => job.id)).size === file.jobs.length, { path: ["jobs"], message: "job ids must be unique" });

export type Standing = z.infer<typeof standingSchema>;

const skipSchema = z.strictObject({ date: localDate, reason: z.string().min(1).optional(), setAt: isoTime });

export type SkipFile = z.infer<typeof skipSchema>;

const overrideSchema = z.strictObject({ ceiling: z.number().min(0).max(1), setAt: isoTime });

export type WeeklyOverride = z.infer<typeof overrideSchema>;

export interface Parsed<Item> {
  item?: Item;
  problems: string[];
}

function parseFile<Item>(schema: z.ZodType<Item>, text: string, fileName: string): Parsed<Item> {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return { problems: [`${fileName}: not valid YAML: ${(error as Error).message}`] };
  }
  const result = schema.safeParse(data);
  if (!result.success) return { problems: issueLines(result.error).map((line) => `${fileName}: ${line}`) };
  return { item: result.data, problems: [] };
}

/** A queue entry, whose id must equal its file name as a benchmark task's does. */
export function parseQueueEntry(text: string, fileName: string): Parsed<QueueEntry> {
  const parsed = parseFile(queueEntrySchema, text, fileName);
  const stem = fileName.replace(/\.ya?ml$/, "");
  if (parsed.item !== undefined && parsed.item.id !== stem) {
    return { problems: [`${fileName}: id "${parsed.item.id}" must equal the file name "${stem}"`] };
  }
  return parsed;
}

export const parseStanding = (text: string, fileName = "standing.yaml"): Parsed<Standing> => parseFile(standingSchema, text, fileName);

export const parseSkip = (text: string, fileName: string): Parsed<SkipFile> => parseFile(skipSchema, text, fileName);

export const parseOverride = (text: string, fileName: string): Parsed<WeeklyOverride> => parseFile(overrideSchema, text, fileName);

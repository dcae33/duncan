import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * The one form of a rule: a markdown file whose frontmatter holds what an agent acts on and what checks
 * it, and whose text below holds the reason in the giver's words and the history. The product's rules
 * and a person's are the same files; nothing else is a source for them.
 *
 * Values of a check are plain words, phrases with a star for anything, and paths: a rule holds no
 * regular expression and no program, so a rule from a shared workspace can neither run something nor
 * make a check slow.
 */

export const RULE_LEVELS = ["checked", "moment", "always"] as const;
export type RuleLevel = (typeof RULE_LEVELS)[number];

/** How long a plain value may be, and how many a list may hold: a check stays fast whatever a rule says. */
export const MAX_VALUE_LENGTH = 200;
export const MAX_VALUES = 100;
const MAX_STARS = 4;

const plainValue = z
  .string()
  .trim()
  .min(1, "is empty")
  .max(MAX_VALUE_LENGTH, `is longer than ${MAX_VALUE_LENGTH} characters`)
  .refine((value) => !/[\n\r\0]/.test(value), "holds a line break")
  .refine((value) => value.split("*").length - 1 <= MAX_STARS, `holds more than ${MAX_STARS} stars`);
const plainValues = z.array(plainValue).max(MAX_VALUES, `holds more than ${MAX_VALUES} values`);
const count = z.number().int().positive();

/** The closed set of checks the engine carries, each with the values a rule gives it. */
export const CHECK_VALUES = {
  command: z.strictObject({
    program: plainValue,
    subcommands: plainValues.optional(),
    options: plainValues.optional(),
    arguments: plainValues.optional(),
    required: plainValues.optional(),
  }),
  path: z.strictObject({
    paths: plainValues.min(1, "names no path"),
  }),
  "step-before": z.strictObject({
    program: plainValue,
    subcommand: plainValue.optional(),
    needs: plainValue,
  }),
  message: z.strictObject({
    "max-lines": count.optional(),
    "max-length": count.optional(),
    "no-trailer": z.boolean().optional(),
    words: plainValues.optional(),
  }),
  text: z.strictObject({
    files: plainValues.min(1, "names no kind of file"),
    words: plainValues.optional(),
    phrases: plainValues.optional(),
    signs: plainValues.optional(),
  }),
  "agent-order": z.strictObject({
    "must-hold": plainValues.optional(),
    models: plainValues.optional(),
  }),
} as const;

export type CheckKind = keyof typeof CHECK_VALUES;
export const CHECK_KINDS = Object.keys(CHECK_VALUES) as CheckKind[];

export type Check = { [Kind in CheckKind]: { kind: Kind } & z.infer<(typeof CHECK_VALUES)[Kind]> }[CheckKind];

const frontmatterSchema = z.strictObject({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "is not a name of lower-case words joined by dashes"),
  rule: plainValue,
  level: z.enum(RULE_LEVELS),
  applies: plainValue.optional(),
  check: z.record(z.string(), z.unknown()).optional(),
  acts: z.enum(["refuse", "ask"]).optional(),
  instead: plainValue.optional(),
  "lets-through": plainValues.optional(),
  "given-by": plainValue,
  "given-on": z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "is not a date written YYYY-MM-DD"), z.date()]),
});

export interface Rule {
  name: string;
  rule: string;
  level: RuleLevel;
  applies?: string;
  check?: Check;
  acts?: "refuse" | "ask";
  instead?: string;
  letsThrough: string[];
  givenBy: string;
  givenOn: string;
  /** The reason in the giver's words and the history; never given to a session. */
  reason: string;
}

export interface RuleFault {
  field: string;
  reason: string;
}

export type RuleReading = { rule: Rule } | { faults: RuleFault[] };

function valueAt(data: unknown, path: PropertyKey[]): unknown {
  return path.reduce<unknown>((value, key) => (typeof value === "object" && value !== null ? (value as Record<PropertyKey, unknown>)[key] : undefined), data);
}

function zodFaults(error: z.ZodError, data: unknown, prefix = ""): RuleFault[] {
  return error.issues.map((issue) => {
    const field = [prefix, ...issue.path.map(String)].filter((part) => part !== "").join(".") || "frontmatter";
    if (issue.code === "unrecognized_keys") return { field, reason: `has an unknown field ${issue.keys.map((key) => `"${key}"`).join(", ")}` };
    if (valueAt(data, issue.path) === undefined) return { field, reason: "is missing" };
    if (issue.code === "invalid_type") return { field, reason: `is a value of the wrong kind: ${issue.expected} expected` };
    if (issue.code === "invalid_value") return { field, reason: `is not one of ${issue.values.map(String).join(", ")}` };
    return { field, reason: issue.message };
  });
}

/** Read one rule file's text; every fault is named with its field, none is skipped in silence. */
export function readRule(text: string): RuleReading {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (match === null) return { faults: [{ field: "frontmatter", reason: "is missing: the file does not start with a block between --- lines" }] };
  let parsed: unknown;
  try {
    parsed = parseYaml(match[1]);
  } catch (error) {
    return { faults: [{ field: "frontmatter", reason: `is not valid YAML (${(error as Error).message.split("\n")[0]})` }] };
  }
  const checked = frontmatterSchema.safeParse(parsed ?? {});
  const faults: RuleFault[] = checked.success ? [] : zodFaults(checked.error, parsed ?? {});
  const reason = match[2].trim();
  if (reason === "") faults.push({ field: "reason", reason: "is missing: the text below the frontmatter gives none" });
  if (!checked.success) return { faults };

  const data = checked.data;
  let check: Check | undefined;
  if (data.check !== undefined) {
    const kind = data.check.kind;
    if (typeof kind !== "string" || !(kind in CHECK_VALUES)) {
      faults.push({ field: "check.kind", reason: `is an unknown check${typeof kind === "string" ? ` "${kind}"` : ""}: the checks are ${CHECK_KINDS.join(", ")}` });
    } else {
      const { kind: _kind, ...values } = data.check;
      const valued = CHECK_VALUES[kind as CheckKind].safeParse(values);
      if (valued.success) check = { kind, ...valued.data } as Check;
      else faults.push(...zodFaults(valued.error, values, "check"));
    }
  }
  if (data.level === "checked") {
    if (data.check === undefined) faults.push({ field: "check", reason: "is missing: a checked rule names its check" });
    if (data.acts === undefined) faults.push({ field: "acts", reason: "is missing: a checked rule says whether it refuses or asks" });
    if (data.acts === "refuse" && data.instead === undefined) faults.push({ field: "instead", reason: "is missing: a rule that refuses says what to do in place of the act" });
  } else if (data.check !== undefined || data.acts !== undefined) {
    faults.push({ field: data.check !== undefined ? "check" : "acts", reason: `belongs to a checked rule, and this one is of the level ${data.level}` });
  }
  if (faults.length > 0) return { faults };

  const givenOn = data["given-on"] instanceof Date ? data["given-on"].toISOString().slice(0, 10) : data["given-on"];
  return {
    rule: {
      name: data.name,
      rule: data.rule,
      level: data.level,
      ...(data.applies === undefined ? {} : { applies: data.applies }),
      ...(check === undefined ? {} : { check }),
      ...(data.acts === undefined ? {} : { acts: data.acts }),
      ...(data.instead === undefined ? {} : { instead: data.instead }),
      letsThrough: data["lets-through"] ?? [],
      givenBy: data["given-by"],
      givenOn,
      reason,
    },
  };
}

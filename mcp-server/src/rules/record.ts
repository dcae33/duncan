import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { PATTERN_NAMES } from "./patterns.js";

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

/** For whom a rule of the level always is, where it is not for every session and subagent. */
export const RULE_AUDIENCES = ["main-session"] as const;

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

/** The signs of a text a rule can name: words and phrases found as themselves, signs found as they stand, and patterns of the closed set. */
const SIGN_LISTS = {
  words: plainValues.optional(),
  phrases: plainValues.optional(),
  signs: plainValues.optional(),
  patterns: z.array(z.enum(PATTERN_NAMES)).max(MAX_VALUES).optional(),
};
type SignLists = z.infer<z.ZodObject<typeof SIGN_LISTS>>;
const namedIn = ({ words = [], phrases = [], signs = [], patterns = [] }: SignLists): string[] => [...words, ...phrases, ...signs, ...patterns];

const atLeastTwo = z.number().int().min(2, "is less than 2");

/** Signs that mean something only when several stand together in one section of a text. */
const weakSigns = z
  .strictObject({
    ...SIGN_LISTS,
    /** From how many of them on they count. */
    together: atLeastTwo,
    /** For a sign whose use is ordinary and whose overuse is not: how often it stands in a section before it counts as one. */
    times: z.record(plainValue, atLeastTwo).optional(),
  })
  .superRefine((weak, context) => {
    const named = namedIn(weak);
    const fault = (path: string[], message: string): void => context.addIssue({ code: "custom", path, message });
    if (named.length === 0) fault([], "names no weak sign");
    else if (named.length < weak.together) fault(["together"], `is ${weak.together}, and only ${named.length} weak ${named.length === 1 ? "sign is" : "signs are"} named`);
    const twice = named.find((sign, index) => named.indexOf(sign) !== index);
    if (twice !== undefined) fault([], `names "${twice}" twice`);
    for (const sign of Object.keys(weak.times ?? {})) if (!named.includes(sign)) fault(["times"], `names "${sign}", which is none of the weak signs`);
  });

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
  delete: z
    .strictObject({
      /** Places whose files it holds, each star one folder's name and the last one all below. */
      paths: plainValues.min(1, "names no path").optional(),
      /** Whether it also holds for all that lies outside the root and the system's temporary folders. */
      outside: z.boolean().optional(),
    })
    .refine((values) => values.paths !== undefined || values.outside === true, { path: ["paths"], error: "names no place, and the check does not name what lies outside the root either (outside: true)" }),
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
    patterns: SIGN_LISTS.patterns,
  }),
  text: z
    .strictObject({
      files: plainValues.min(1, "names no kind of file").optional(),
      /** Files among those that it leaves out, refused and weak signs alike. */
      "except-files": plainValues.min(1, "names no kind of file").optional(),
      /** Whether it also holds for what the agent writes to the person. */
      conversation: z.boolean().optional(),
      ...SIGN_LISTS,
      weak: weakSigns.optional(),
    })
    .refine((values) => values.files !== undefined || values.conversation === true, { path: ["files"], error: "names no kind of file, and the check does not name the conversation either (conversation: true)" })
    .refine((values) => values["except-files"] === undefined || values.files !== undefined, { path: ["except-files"], error: 'leaves files out of none: name the files the check looks at too, for example files: ["*.md"], except-files: ["drafts/*"]' })
    .superRefine((values, context) => {
      const both = values.weak === undefined ? undefined : namedIn(values.weak).find((sign) => namedIn(values).includes(sign));
      if (both !== undefined) context.addIssue({ code: "custom", path: ["weak"], message: `names "${both}", which the check refuses already` });
    }),
  "agent-order": z.strictObject({
    "must-hold": plainValues.optional(),
    models: plainValues.optional(),
  }),
} as const;

/** The steps of the workflow a moment can name, by the command that takes them. */
export const WORKFLOW_STEPS = ["create-spec", "create-plan", "plan-review", "claim-task", "update-status", "checkpoint", "complete", "wrap-up"] as const;

/**
 * The closed set of moments a rule of the level moment can name, as a check names what it checks. One
 * that fits is enough, except a project or a workspace, which narrows the others.
 */
export const MOMENT_VALUES = z.strictObject({
  /** A command, by its program and, after a space, its subcommand: "git commit", "npm". */
  commands: plainValues.optional(),
  /** A file that is read, by its kind ("*.scss") or a folder from the root ("src/pages/"). */
  reads: plainValues.optional(),
  /** A file that is changed, the same way. */
  changes: plainValues.optional(),
  steps: z.array(z.enum(WORKFLOW_STEPS, { error: `is not a step of the workflow: the steps are ${WORKFLOW_STEPS.join(", ")}` })).max(MAX_VALUES).optional(),
  /** Whole words of a prompt, the weakest sign, for where nothing else fits. */
  prompts: plainValues.optional(),
  projects: plainValues.optional(),
  workspaces: plainValues.optional(),
});

export const MOMENT_KINDS = Object.keys(MOMENT_VALUES.shape) as (keyof typeof MOMENT_VALUES.shape)[];
const NARROWING_KINDS = ["projects", "workspaces"] as const;

/** When a rule applies. A memory file's triggers of today come in as patterns kept as they are written, until it is moved. */
export interface Moment {
  commands: string[];
  reads: string[];
  changes: string[];
  steps: string[];
  prompts: string[];
  projects: string[];
  workspaces: string[];
  /** Regular expressions over a command, from a memory file's triggers only; a rule never holds one. */
  commandPatterns: string[];
}

export const EMPTY_MOMENT: Moment = { commands: [], reads: [], changes: [], steps: [], prompts: [], projects: [], workspaces: [], commandPatterns: [] };

const MOMENT_HINT = `write it as a set of moments under when, each a list: ${MOMENT_KINDS.join(", ")}; for example when: { changes: ["*.html"], commands: ["git commit"] }`;

/** A memory file's triggers of today in the form of a moment, nothing lost: its command patterns and its prompt words as they are. */
export function momentOfTriggers(triggers: unknown): Moment | null {
  if (typeof triggers !== "object" || triggers === null || Array.isArray(triggers)) return null;
  const listed = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : []);
  const record = triggers as Record<string, unknown>;
  const moment = { ...EMPTY_MOMENT, commandPatterns: listed(record.commands), prompts: listed(record.prompts) };
  return moment.commandPatterns.length + moment.prompts.length === 0 ? null : moment;
}

export type CheckKind = keyof typeof CHECK_VALUES;
export const CHECK_KINDS = Object.keys(CHECK_VALUES) as CheckKind[];

export type Check = { [Kind in CheckKind]: { kind: Kind } & z.infer<(typeof CHECK_VALUES)[Kind]> }[CheckKind];

const sourceList = z
  .array(plainValue.refine((value) => /https?:\/\/\S|\b\d{4}-\d{2}-\d{2}\b/.test(value), "says neither where it is found, as an address, nor the day of a correction (YYYY-MM-DD)"))
  .min(1, "names no source")
  .max(MAX_VALUES, `holds more than ${MAX_VALUES} values`);

/** Where each part of a rule comes from: a published finding by its name and address, or the giver's own correction with its day. */
const sourcesSchema = z.strictObject({
  refused: sourceList.optional(),
  weak: sourceList.optional(),
  /** Of what is left to the agent's judgement, in the rule's line or its reason. */
  judgement: sourceList.optional(),
});
export type RuleSources = z.infer<typeof sourcesSchema>;

const frontmatterSchema = z.strictObject({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "is not a name of lower-case words joined by dashes"),
  rule: plainValue,
  level: z.enum(RULE_LEVELS),
  for: z.enum(RULE_AUDIENCES).optional(),
  applies: plainValue.optional(),
  when: z.unknown().optional(),
  check: z.record(z.string(), z.unknown()).optional(),
  acts: z.enum(["refuse", "ask"]).optional(),
  instead: plainValue.optional(),
  "lets-through": plainValues.optional(),
  sources: sourcesSchema.optional(),
  "given-by": plainValue,
  "given-on": z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "is not a date written YYYY-MM-DD"), z.date()]),
});

export interface Rule {
  name: string;
  rule: string;
  level: RuleLevel;
  /** Only for the level always, and only where no subagent is given the rule. */
  for?: (typeof RULE_AUDIENCES)[number];
  applies?: string;
  /** Only for the level moment. */
  when?: Moment;
  check?: Check;
  acts?: "refuse" | "ask";
  instead?: string;
  letsThrough: string[];
  sources?: RuleSources;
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

export function zodFaults(error: z.ZodError, data: unknown, prefix = ""): RuleFault[] {
  return error.issues.map((issue) => {
    const field = [prefix, ...issue.path.map(String)].filter((part) => part !== "").join(".") || "frontmatter";
    if (issue.code === "unrecognized_keys") return { field, reason: `has an unknown field ${issue.keys.map((key) => `"${key}"`).join(", ")}` };
    if (issue.code !== "custom" && valueAt(data, issue.path) === undefined) return { field, reason: "is missing" };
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
  let when: Moment | undefined;
  if (data.level === "moment") {
    if (data.when === undefined) faults.push({ field: "when", reason: `is missing: a rule of the level moment says when it applies; ${MOMENT_HINT}` });
    else if (typeof data.when !== "object" || data.when === null || Array.isArray(data.when)) faults.push({ field: "when", reason: `is not a set of moments; ${MOMENT_HINT}` });
    else {
      const read = MOMENT_VALUES.safeParse(data.when);
      if (!read.success) faults.push(...zodFaults(read.error, data.when, "when"));
      else {
        when = { ...EMPTY_MOMENT, ...Object.fromEntries(Object.entries(read.data).filter(([, values]) => values !== undefined)) };
        const named = MOMENT_KINDS.filter((kind) => (when as Moment)[kind].length > 0);
        if (named.length === 0) faults.push({ field: "when", reason: `names no moment; ${MOMENT_HINT}` });
        else if (named.every((kind) => (NARROWING_KINDS as readonly string[]).includes(kind))) faults.push({ field: "when", reason: "names only a project or a workspace, which narrows a moment and is none by itself: add a command, a file, a step or words of a prompt" });
      }
    }
  } else if (data.when !== undefined) {
    faults.push({ field: "when", reason: `belongs to a rule of the level moment, and this one is of the level ${data.level}` });
  }
  if (data.level === "checked") {
    if (data.check === undefined) faults.push({ field: "check", reason: "is missing: a checked rule names its check" });
    if (data.acts === undefined) faults.push({ field: "acts", reason: "is missing: a checked rule says whether it refuses or asks" });
    if (data.acts === "refuse" && data.instead === undefined) faults.push({ field: "instead", reason: "is missing: a rule that refuses says what to do in place of the act" });
  } else if (data.check !== undefined || data.acts !== undefined) {
    faults.push({ field: data.check !== undefined ? "check" : "acts", reason: `belongs to a checked rule, and this one is of the level ${data.level}` });
  }
  if (data.for !== undefined && data.level !== "always") faults.push({ field: "for", reason: `belongs to a rule of the level always, and this one is of the level ${data.level}: take the field away, or write level: always with for: ${data.for}` });
  if (check?.kind === "text" && check.weak !== undefined && data.sources?.weak === undefined) faults.push({ field: "sources.weak", reason: "is missing: a rule that names weak signs says where they come from" });
  if (faults.length > 0) return { faults };

  const givenOn = data["given-on"] instanceof Date ? data["given-on"].toISOString().slice(0, 10) : data["given-on"];
  return {
    rule: {
      name: data.name,
      rule: data.rule,
      level: data.level,
      ...(data.for === undefined ? {} : { for: data.for }),
      ...(data.applies === undefined ? {} : { applies: data.applies }),
      ...(when === undefined ? {} : { when }),
      ...(check === undefined ? {} : { check }),
      ...(data.acts === undefined ? {} : { acts: data.acts }),
      ...(data.instead === undefined ? {} : { instead: data.instead }),
      letsThrough: data["lets-through"] ?? [],
      ...(data.sources === undefined ? {} : { sources: data.sources }),
      givenBy: data["given-by"],
      givenOn,
      reason,
    },
  };
}

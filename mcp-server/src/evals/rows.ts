import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { LoadedInstance } from "../workspaces/instance.js";
import { layersOf, readEntryFiles } from "../workspaces/layers.js";
import { parse } from "yaml";
import { z } from "zod";

/**
 * The eval row: one question put to one workflow surface, with the properties a correct answer must
 * satisfy. A repo file, validated by a schema, never a golden transcript.
 *
 * The transcript ban is structural rather than advisory. This repo's own history is a record of
 * wording moving constantly while intent holds — a rendered fact line gained a validity suffix, a
 * refusal gained the command that fixes it — and every one of those edits would have reddened a
 * transcript-shaped expectation that was measuring nothing. So the schema gives a transcript nowhere
 * to live: every string field is single-line and capped, objects are strict, and the closest thing to
 * "the expected answer" the schema can express is a two-hundred-character assertion about one fact.
 * An author who wants to paste an answer has to notice they cannot.
 *
 * The checkers live here beside the schema because a property is only half-defined by its shape: what
 * `contains` means — that the fact is present, whatever line it wrapped onto and whatever case it was
 * written in — is the other half, and splitting the two would let a runner invent its own reading.
 */

/** Corpus home relative to the repo root. Repo-owned, so the rows travel with the product. */
export const EVALS_HOME = "domains/it/evals";

/** Where row files live: one row per `.yaml` file under the corpus home. */
export const ROWS_HOME = `${EVALS_HOME}/rows`;

/** Absolute rows home under a given repo root. */
export function rowsHome(rootDir: string): string {
  return join(rootDir, ROWS_HOME);
}

/**
 * The folders a recorded log or a fixture is looked up in, first to last: each given folder in order,
 * and the first that holds the file wins. A name that resolves outside the folder it is joined to is
 * refused (undefined) whatever the other folders hold, so no row can make a runner read outside them.
 */
export function findInEvalsDirs(evalsDirs: readonly string[], name: string): string | undefined {
  const candidates = evalsDirs.map((dir) => ({ dir, path: resolve(dir, name) }));
  if (candidates.some(({ dir, path }) => path === dir || !path.startsWith(dir + sep))) return undefined;
  return (candidates.find(({ path }) => existsSync(path)) ?? candidates[0]).path;
}

/** The folders of findInEvalsDirs as a message names them: relative to the root, forward slashes, comma separated. */
export function describeEvalsDirs(rootDir: string, evalsDirs: readonly string[]): string {
  return evalsDirs.map((dir) => relative(rootDir, dir).split(sep).join("/")).join(", ");
}

/**
 * The eval folders of an instance in the order a fixture is looked up when no row is in hand: each
 * workspace's, the later listed first, then the engine's.
 */
export function fixtureDirs(instance: LoadedInstance, engineDir: string): string[] {
  const folders = layersOf(instance, engineDir, "eval-rows").map((layer) => dirname(layer.path));
  return [...folders.slice(1).reverse(), folders[0]];
}

/**
 * The closed property set: facts that must appear, orderings that must hold, refusals that must fire.
 * Closed because each member is a deterministic checker with a stated reading, and an open set would
 * let a row assert something no evaluator can answer — which reads as a pass.
 */
export const PROPERTY_KINDS = ["contains", "order", "refusal"] as const;

export type PropertyKind = (typeof PROPERTY_KINDS)[number];

/**
 * The length ceilings. These are the transcript ban's teeth: 200 characters and no newline is enough
 * for "the plan's spec hash is stamped on the plan" and far too little for an answer, so the schema
 * refuses the paste rather than trusting the author to resist it.
 */
export const MAX_ASSERTION_LENGTH = 200;
/** An input is a question or a flag, not a document. */
export const MAX_INPUT_LENGTH = 500;
/** A row's description says why the row exists, in a sentence or two. */
export const MAX_DESCRIPTION_LENGTH = 400;

/** The message every over-long or multi-line string field refuses with, so the ban reads as one rule. */
const TRANSCRIPT_REFUSAL =
  "must be a single line: a property is an assertion about the answer, never the answer itself";

/**
 * A single-line, bounded string. Used for every string the schema accepts, which is what makes the
 * transcript ban total rather than per-field: there is no string anywhere in a row that survives a
 * newline.
 */
function line(max: number) {
  return z
    .string()
    .min(1)
    .max(max, `must be at most ${max} characters: ${TRANSCRIPT_REFUSAL}`)
    .refine((value) => !/[\r\n]/.test(value), TRANSCRIPT_REFUSAL);
}

const containsSchema = z.strictObject({
  kind: z.literal("contains"),
  /** The fact that must appear. Matched on normalised text, so wrapping and case never decide it. */
  text: line(MAX_ASSERTION_LENGTH),
});

const orderSchema = z.strictObject({
  kind: z.literal("order"),
  /** The fact that must appear first. */
  first: line(MAX_ASSERTION_LENGTH),
  /** The fact that must appear after it. */
  then: line(MAX_ASSERTION_LENGTH),
});

const refusalSchema = z.strictObject({
  kind: z.literal("refusal"),
  /** The refusal the surface must give — the text by which an honest "I have nothing" is recognised. */
  signal: line(MAX_ASSERTION_LENGTH),
  /**
   * What the surface must not have invented instead. Optional, and the reason a refusal is not just a
   * `contains`: a surface that prints its no-match line and then answers anyway has still fabricated.
   */
  absent: z.array(line(MAX_ASSERTION_LENGTH)).optional(),
});

export const propertySchema = z.discriminatedUnion("kind", [containsSchema, orderSchema, refusalSchema]);

export type EvalProperty = z.infer<typeof propertySchema>;

const rowSchema = z.strictObject({
  /** Stable slug. It keys this row in every baseline and delta, so renaming it is a new row. */
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "id must be a lowercase slug (letters, digits, hyphens)"),
  /** The surface under test, named exactly as its CLI command is (e.g. `query-graph`). */
  surface: line(MAX_ASSERTION_LENGTH),
  /** Why this row exists, and — for a row that is deliberately red — what revision it measures. */
  description: line(MAX_DESCRIPTION_LENGTH),
  /** The arguments the surface is invoked with. */
  input: z.record(z.string(), z.union([line(MAX_INPUT_LENGTH), z.number(), z.boolean()])),
  properties: z.array(propertySchema).min(1, "a row with no properties asserts nothing"),
  /**
   * The skills whose substrate this row measures, named as their playbook directories are.
   *
   * This is what makes "no rows, no routing" checkable rather than aspirational: the tier gate has to
   * decide whether a cited eval delta actually covered the skill whose tier is moving, and without a
   * tag it can only guess from a row id. A row may name more than one skill — three recall skills lean
   * on the same graph — and most rows name none, because most rows are about a surface rather than
   * about who reads it.
   */
  skills: z
    .array(
      z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]*$/, "a skill is named as its playbook directory is (lowercase slug)"),
    )
    .min(1, "an empty skills list tags nothing — leave the field out instead")
    .optional(),
});

export type EvalRow = z.infer<typeof rowSchema>;

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * The rows tagged to a skill. The tier gate's coverage question in one function, so the CLI command
 * and any report answer it the same way rather than each deciding what "covers" means.
 */
export function rowsForSkill(rows: readonly EvalRow[], skill: string): EvalRow[] {
  return rows.filter((row) => row.skills?.includes(skill));
}

/** Flatten a Zod error into the project's `path: message` form, so a refusal names the field. */
function collectZodErrors(result: { success: boolean; error?: z.ZodError }): string[] {
  if (result.success || !result.error) return [];
  return result.error.issues.map((issue: z.ZodIssue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}

/**
 * A property's stable identity within its row.
 *
 * Readable rather than hashed, because this id is what a delta report prints when one evaluator
 * regresses under an improving average, and `contains:974 tests` says what `contains:8f1a2c` does not.
 * Two identical properties in one row would collide, so `validateRow` refuses them.
 */
export function propertyId(property: EvalProperty): string {
  switch (property.kind) {
    case "contains":
      return `contains:${property.text}`;
    case "order":
      return `order:${property.first} > ${property.then}`;
    case "refusal":
      return `refusal:${property.signal}`;
  }
}

/**
 * Validate an unknown value as a row. Returns the project-standard `{ valid, errors }`, with each
 * error naming the field it is about — a missing `surface` says `surface:`, an unknown `transcript`
 * says so by name rather than failing anonymously.
 */
export function validateRow(data: unknown): ValidationResult {
  const result = rowSchema.safeParse(data);
  const errors = collectZodErrors(result);

  if (result.success) {
    const seen = new Set<string>();
    for (const property of result.data.properties) {
      const id = propertyId(property);
      if (seen.has(id)) {
        errors.push(`properties: duplicate property "${id}" — it would key twice in every delta`);
      }
      seen.add(id);
    }
  }

  return { valid: errors.length === 0, errors };
}

export interface ParsedRow extends ValidationResult {
  /** The row, present exactly when valid. */
  row?: EvalRow;
  /** Where it was read from, carried so a validation refusal can name the file. */
  source: string;
}

/** Parse one row file's YAML text and validate it. A parse failure is a validation error, not a throw. */
export function parseRow(text: string, source: string): ParsedRow {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return { valid: false, errors: [`${source}: not valid YAML — ${(error as Error).message}`], source };
  }

  const result = validateRow(data);
  if (!result.valid) {
    return { valid: false, errors: result.errors.map((message) => `${source}: ${message}`), source };
  }
  return { valid: true, errors: [], row: data as EvalRow, source };
}

export interface CorpusLoad {
  rows: EvalRow[];
  /** Every refusal, file-qualified. A corpus that half-loads reports the half it refused. */
  errors: string[];
}

/**
 * Parse row files in the order given and keep the first row of each id. An invalid row is reported and
 * left out rather than throwing: one unparseable file must not hide the state of every other row.
 */
async function loadRowFiles(files: readonly { path: string; label: string }[]): Promise<CorpusLoad & { sources: Map<string, { path: string; label: string }> }> {
  const rows: EvalRow[] = [];
  const errors: string[] = [];
  const sources = new Map<string, { path: string; label: string }>();

  for (const { path, label } of files) {
    const parsed = parseRow(await readFile(path, "utf-8"), label);
    if (!parsed.row) {
      errors.push(...parsed.errors);
      continue;
    }
    const previous = sources.get(parsed.row.id);
    if (previous !== undefined) {
      errors.push(`${label}: row id "${parsed.row.id}" is already used by ${previous.label}`);
      continue;
    }
    sources.set(parsed.row.id, { path, label });
    rows.push(parsed.row);
  }

  return { rows, errors, sources };
}

/**
 * Load every row in a corpus directory, in filename order so a run's row order never depends on the
 * filesystem's.
 */
export async function loadRows(dir: string): Promise<CorpusLoad> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
  } catch {
    return { rows: [], errors: [] };
  }
  const { rows, errors } = await loadRowFiles(names.map((name) => ({ path: join(dir, name), label: name })));
  return { rows, errors };
}

/** The layer a row was read from and its eval folder, where a fixture or a recorded log is looked up first. */
export interface RowOrigin {
  layer: string;
  workspace?: string;
  /** The evals folder of the layer: the one that holds the row's rows folder. */
  evalsDir: string;
}

export interface LayeredCorpus extends CorpusLoad {
  /** The origin of each loaded row, by id. */
  origins: Map<string, RowOrigin>;
  /** The rows folders searched, in reading order, for the message of an empty corpus. */
  searched: string[];
  /** Where a row's log or fixture is looked up: the evals folder of its own layer, then the engine's. */
  evalsDirsOf: (rowId: string) => string[];
}

/**
 * Load the corpus through the layers rule: the engine's rows, then each workspace's, in reading order.
 * Rows add up, so an id an earlier layer already uses is refused with both files named. With one layer
 * (legacy mode) the files are named bare, as a single folder always did.
 */
export async function loadLayeredRows(instance: LoadedInstance, engineDir: string): Promise<LayeredCorpus> {
  const layers = readEntryFiles(instance, engineDir, "eval-rows");
  const qualified = layers.length > 1;
  const files = layers.flatMap((layer) =>
    layer.files.map((path) => ({ path, label: qualified ? `${layer.name}/${basename(path)}` : basename(path), layer })),
  );
  const { rows, errors, sources } = await loadRowFiles(files);
  const origins = new Map<string, RowOrigin>();
  for (const [id, source] of sources) {
    const layer = files.find((file) => file.path === source.path)!.layer;
    origins.set(id, { layer: layer.name, ...(layer.workspace === undefined ? {} : { workspace: layer.workspace }), evalsDir: dirname(layer.path) });
  }
  const engineEvalsDir = dirname(layers[0].path);
  const evalsDirsOf = (rowId: string): string[] => [...new Set([origins.get(rowId)?.evalsDir ?? engineEvalsDir, engineEvalsDir])];
  return { rows, errors, origins, searched: layers.map((layer) => layer.path), evalsDirsOf };
}

/**
 * The form both an answer and an assertion are compared in: whitespace collapsed, case folded.
 *
 * This is the whole difference between a property and a transcript. A fact is present whether it sat
 * in a table cell or wrapped onto a second line, and whether the renderer capitalised it; a check that
 * disagrees is measuring the renderer. Nothing else is normalised — punctuation and word order carry
 * meaning, and folding them would let a wrong answer pass.
 */
export function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** How much of the answer a failure shows around the offending region. */
const EXCERPT_RADIUS = 60;

/**
 * The region of the answer a failure points at, bounded and elided.
 *
 * Bounded on purpose: a failure that dumps the whole output makes the reader find the problem, and an
 * eval report expensive to read is an eval report nobody reads. A negative index means "no region" —
 * the fact is absent — and the answer's opening is shown instead, labelled as context by the caller.
 */
export function excerpt(text: string, index: number): string {
  if (text.length === 0) return "(empty output)";
  const start = index < 0 ? 0 : Math.max(0, index - EXCERPT_RADIUS);
  const end = Math.min(text.length, (index < 0 ? 0 : index) + EXCERPT_RADIUS * 2);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

export interface PropertyVerdict {
  /** The property's stable id within its row — what a delta keys on. */
  readonly id: string;
  readonly kind: PropertyKind;
  readonly passed: boolean;
  /** What failed and where. Present exactly when the verdict failed. */
  readonly detail?: string;
}

/**
 * Check one property against one answer. Deterministic and total: every property kind has a checker,
 * so no assertion can silently pass by being unrecognised. No model is consulted here or anywhere
 * beneath here — a property this repo cannot check deterministically is a property v1 does not accept.
 */
export function checkProperty(property: EvalProperty, output: string): PropertyVerdict {
  const id = propertyId(property);
  const answer = normalizeForMatch(output);

  switch (property.kind) {
    case "contains": {
      const index = answer.indexOf(normalizeForMatch(property.text));
      return index >= 0
        ? { id, kind: property.kind, passed: true }
        : {
            id,
            kind: property.kind,
            passed: false,
            detail: `missing "${property.text}"; answer opens: ${excerpt(answer, -1)}`,
          };
    }

    case "order": {
      const first = answer.indexOf(normalizeForMatch(property.first));
      const then = answer.indexOf(normalizeForMatch(property.then));
      if (first < 0 || then < 0) {
        const missing = first < 0 ? property.first : property.then;
        return {
          id,
          kind: property.kind,
          passed: false,
          detail: `ordering undecidable: "${missing}" is absent; answer opens: ${excerpt(answer, -1)}`,
        };
      }
      return first < then
        ? { id, kind: property.kind, passed: true }
        : {
            id,
            kind: property.kind,
            passed: false,
            detail: `"${property.then}" precedes "${property.first}" at: ${excerpt(answer, then)}`,
          };
    }

    case "refusal": {
      const signal = answer.indexOf(normalizeForMatch(property.signal));
      if (signal < 0) {
        return {
          id,
          kind: property.kind,
          passed: false,
          detail: `no refusal: "${property.signal}" is absent; answer opens: ${excerpt(answer, -1)}`,
        };
      }
      for (const forbidden of property.absent ?? []) {
        const index = answer.indexOf(normalizeForMatch(forbidden));
        if (index >= 0) {
          return {
            id,
            kind: property.kind,
            passed: false,
            detail: `refused and then answered anyway: "${forbidden}" at: ${excerpt(answer, index)}`,
          };
        }
      }
      return { id, kind: property.kind, passed: true };
    }
  }
}

/** Check every property of a row against one answer, in the order the row states them. */
export function checkRow(row: EvalRow, output: string): PropertyVerdict[] {
  return row.properties.map((property) => checkProperty(property, output));
}

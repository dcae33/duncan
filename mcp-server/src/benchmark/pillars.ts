import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { BENCHMARKS_HOME, PILLARS_FILE, placesOf, type BenchmarkLocation } from "./places.js";

/**
 * The harness's pillars: the named parts of the harness a benchmark configuration can switch off.
 *
 * A pillar is declared by what it puts in a run directory (paths, harness-relative globs), what it
 * adds to the run's settings (hooks, script basenames under .claude/hooks/) and, for a pillar decided
 * in code rather than in files, a config key with the value that turns it off. A pillar that lives in
 * a line of a file the run keeps, such as a frontmatter field, declares the lines to strip instead. Switching a pillar off
 * removes exactly those and nothing else, which is what lets a delta between two configurations be
 * read as the pillar's effect.
 */

export const PILLAR_IDS = [
  "knowledge",
  "memory",
  "graph-recall",
  "playbooks",
  "working-notes",
  "model-routing",
] as const;

export type PillarId = (typeof PILLAR_IDS)[number];

export { BENCHMARKS_HOME, PILLARS_FILE };

const stripLinesSchema = z.strictObject({
  paths: z.array(z.string().min(1)).min(1),
  pattern: z.string().min(1).refine((pattern) => {
    try {
      new RegExp(pattern);
      return true;
    } catch {
      return false;
    }
  }, "must be a valid regular expression"),
});

export type StripLines = z.infer<typeof stripLinesSchema>;

const pillarSchema = z.strictObject({
  title: z.string().min(1),
  hooks: z.array(z.string().regex(/^[\w.-]+$/, "a hook is a script basename, not a path")).default([]),
  paths: z.array(z.string().min(1)).default([]),
  /** Lines deleted from files that stay in the run when the pillar is off: `pattern` is matched against whole lines. */
  stripLines: z.array(stripLinesSchema).default([]),
  setting: z.strictObject({ key: z.string().min(1), off: z.unknown() }).optional(),
});

const pillarsFileSchema = z.strictObject({
  pillars: z.record(z.enum(PILLAR_IDS), pillarSchema),
});

export type Pillar = z.infer<typeof pillarSchema>;

export type Pillars = Record<PillarId, Pillar>;

export interface PillarsLoad {
  pillars: Pillars | null;
  /** Every problem, file-qualified. */
  problems: string[];
}

/** Flatten a Zod error into `path: message` lines so a refusal names the field. */
export function issueLines(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${path}${issue.message}`;
  });
}

/** Parse and validate pillars.yaml text. The record is exhaustive, so all six pillars must be present. */
export function parsePillars(text: string, source: string): PillarsLoad {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return { pillars: null, problems: [`${source}: not valid YAML: ${(error as Error).message}`] };
  }

  const result = pillarsFileSchema.safeParse(data);
  if (!result.success) {
    return { pillars: null, problems: issueLines(result.error).map((line) => `${source}: ${line}`) };
  }

  return { pillars: result.data.pillars, problems: [] };
}

/** Load pillars.yaml from where the places keep it. */
export async function loadPillars(location: BenchmarkLocation): Promise<PillarsLoad> {
  const { pillarsFile } = placesOf(location);
  let text: string;
  try {
    text = await readFile(pillarsFile, "utf-8");
  } catch {
    return { pillars: null, problems: [`${PILLARS_FILE}: file not found in ${dirname(pillarsFile)}`] };
  }
  return parsePillars(text, PILLARS_FILE);
}

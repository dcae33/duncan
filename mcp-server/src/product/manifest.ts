import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * The engine manifest: which paths of the repository are engine (they ship in the product and are
 * replaced by patches), which are instance (personal data, configuration and generated output that
 * never ship) and which are neutralized (a file that holds both, shipped in a neutral version).
 *
 * The file is engine-manifest.yaml at the repository root, written for a person to read: each group
 * carries a comment saying why it is in its class. This module loads it, validates it and classifies
 * a repository-relative path. It reads one file and nothing else; the classifier and the export build
 * on it. Like the other product modules it takes explicit paths and never reads the configuration.
 */

export const MANIFEST_FILE = "engine-manifest.yaml";

/** Where the neutral product versions of neutralized files live, relative to the repository root. */
export const TEMPLATE_DIR = "mcp-server/templates/product";

export type PathClass = "engine" | "instance" | "neutralized" | "unclassified";

export class ManifestError extends Error {}

export interface NeutralizedEntry {
  /** The exact repository-relative path of the file. */
  path: string;
  /** A file under TEMPLATE_DIR that replaces the parent's version in the product. */
  template?: string;
  /**
   * Markdown headings whose sections are dropped from the parent's version in the product. A heading
   * matches a line when the line's heading text equals it or starts with it; a section runs to the next
   * heading of the same or a higher level.
   */
  removeSection?: string | string[];
  /** A derived file the export rebuilds from the exported tree instead of copying: the skills map. */
  regenerate?: "skills-map";
}

export interface Manifest {
  version: 1;
  engine: string[];
  instance: string[];
  neutralized: NeutralizedEntry[];
  /** Folders the product ships empty (a .gitkeep keeps them in git); their READMEs are engine entries. */
  shipsEmpty: string[];
}

const UNSUPPORTED_GLOB = /[{}[\]\\!]/;

/** A glob or path as written in the manifest: relative, forward slashes, `**` only as a whole segment. */
function globProblem(pattern: string): string | null {
  if (pattern.trim() !== pattern || pattern.length === 0) return "must be non-empty with no surrounding space";
  if (pattern.startsWith("/")) return "must be relative to the repository root";
  if (UNSUPPORTED_GLOB.test(pattern)) return "uses glob syntax this manifest does not support (only * ** ?)";
  const segments = pattern.split("/");
  if (segments.includes("..") || segments.includes(".")) return "must not contain . or .. segments";
  if (segments.some((segment, index) => segment === "" && index !== segments.length - 1)) return "contains an empty segment";
  if (segments.some((segment) => segment.includes("**") && segment !== "**")) return "uses ** inside a segment (it must be a whole segment)";
  return null;
}

const globSchema = z.string().superRefine((value, ctx) => {
  const problem = globProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: `pattern "${value}" ${problem}` });
});

const literalPathSchema = z.string().superRefine((value, ctx) => {
  const problem = globProblem(value);
  if (problem) ctx.addIssue({ code: "custom", message: `path "${value}" ${problem}` });
  else if (/[*?]/.test(value) || value.endsWith("/")) ctx.addIssue({ code: "custom", message: `path "${value}" must name one file or folder, not a pattern` });
});

const templateSchema = z.string().superRefine((value, ctx) => {
  if (value.length === 0 || value.startsWith("/") || value.split("/").includes("..") || value.includes("\\")) {
    ctx.addIssue({ code: "custom", message: `template "${value}" must be a relative path inside ${TEMPLATE_DIR}` });
  }
});

const neutralizedSchema = z
  .strictObject({
    path: literalPathSchema,
    template: templateSchema.optional(),
    removeSection: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]).optional(),
    regenerate: z.enum(["skills-map"]).optional(),
  })
  .superRefine((entry, ctx) => {
    const ways = [entry.template, entry.removeSection, entry.regenerate].filter((value) => value !== undefined).length;
    if (ways !== 1) {
      ctx.addIssue({ code: "custom", message: `neutralized entry "${entry.path}" must name exactly one of template, removeSection or regenerate (found ${ways})` });
    }
  });

const manifestSchema = z.strictObject({
  version: z.literal(1),
  engine: z.array(globSchema),
  instance: z.array(globSchema),
  neutralized: z.array(neutralizedSchema),
  shipsEmpty: z.array(literalPathSchema).optional(),
});

/** One line per issue, with the field path, so an error names the field it is about. */
function issueLines(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    return `${where}${issue.message}`;
  });
}

/** Parse and validate manifest text. Unknown fields are refused by name; a pattern in two classes is refused. */
export function parseManifest(text: string, source: string = MANIFEST_FILE): Manifest {
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch (error) {
    throw new ManifestError(`${source} is not valid YAML: ${(error as Error).message.split("\n")[0]}`);
  }
  const checked = manifestSchema.safeParse(data);
  if (!checked.success) throw new ManifestError(`Invalid ${source}: ${issueLines(checked.error).join("; ")}`);
  const manifest: Manifest = {
    version: 1,
    engine: checked.data.engine,
    instance: checked.data.instance,
    neutralized: checked.data.neutralized,
    shipsEmpty: checked.data.shipsEmpty ?? [],
  };

  const seen = new Map<string, PathClass>();
  const clashes: string[] = [];
  const note = (pattern: string, as: PathClass) => {
    const earlier = seen.get(pattern);
    if (earlier !== undefined) clashes.push(`"${pattern}" is listed ${earlier === as ? `twice under ${as}` : `under both ${earlier} and ${as}`}`);
    else seen.set(pattern, as);
  };
  manifest.engine.forEach((pattern) => note(pattern, "engine"));
  manifest.instance.forEach((pattern) => note(pattern, "instance"));
  manifest.neutralized.forEach((entry) => note(entry.path, "neutralized"));
  if (clashes.length > 0) throw new ManifestError(`Invalid ${source}: ${clashes.join("; ")}`);
  return manifest;
}

export async function loadManifest(rootDir: string): Promise<Manifest> {
  let text: string;
  try {
    text = await readFile(join(rootDir, MANIFEST_FILE), "utf-8");
  } catch {
    throw new ManifestError(`${MANIFEST_FILE} not found under ${rootDir}`);
  }
  return parseManifest(text);
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Normalise a path to the manifest's form: forward slashes, no leading ./ or /. */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+^$()|[\]{}\\]/g, "\\$&");
}

/**
 * Compile a glob. `*` and `?` stay inside one path segment, `**` as a whole segment spans any number
 * of segments (including none), and a trailing `/` or `/**` matches everything beneath the folder.
 */
export function globToRegExp(pattern: string): RegExp {
  const segments = pattern.replace(/\/$/, "/**").split("/");
  let source = "";
  segments.forEach((segment, index) => {
    const last = index === segments.length - 1;
    if (segment === "**") {
      // Zero or more whole segments; at the end it needs at least one (a folder's content, not the folder).
      source += last ? ".+" : "(?:[^/]+/)*";
      return;
    }
    const body = segment
      .split("")
      .map((char) => (char === "*" ? "[^/]*" : char === "?" ? "[^/]" : escapeRegExp(char)))
      .join("");
    source += body + (last ? "" : "/");
  });
  return new RegExp(`^${source}$`);
}

/**
 * How specific a pattern is, as a comparable tuple: more literal segments first, then fewer wildcard
 * segments, then more literal characters. A file's own path beats its folder's pattern, and a folder
 * nested deeper beats its parent's.
 */
export function specificity(pattern: string): [number, number, number] {
  const segments = pattern.replace(/\/$/, "/**").split("/");
  const literal = segments.filter((segment) => !/[*?]/.test(segment));
  const doubleStars = segments.filter((segment) => segment === "**").length;
  const wildcards = segments.length - literal.length;
  return [literal.length, -(doubleStars * 2 + (wildcards - doubleStars)), literal.join("/").length];
}

function compareSpecificity(a: [number, number, number], b: [number, number, number]): number {
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

export interface Classification {
  path: string;
  class: PathClass;
  /** The winning pattern, absent for an unclassified path. */
  pattern?: string;
  /** The neutralized entry, for a neutralized path. */
  neutralized?: NeutralizedEntry;
  /** Set when patterns of different classes matched with equal specificity; the safer class won. */
  tie?: PathClass[];
}

interface Compiled {
  pattern: string;
  regexp: RegExp;
  specificity: [number, number, number];
  class: Exclude<PathClass, "unclassified">;
  entry?: NeutralizedEntry;
}

/** When two classes tie, the class that ships less wins: a wrong guess then never leaks a file. */
const SAFETY: Record<Exclude<PathClass, "unclassified">, number> = { instance: 0, neutralized: 1, engine: 2 };

export type PathClassifier = (path: string) => Classification;

/** Compile a manifest once; classifying a path then costs one pass over the patterns. */
export function compileManifest(manifest: Manifest): PathClassifier {
  const compiled: Compiled[] = [
    ...manifest.engine.map((pattern): Compiled => ({ pattern, regexp: globToRegExp(pattern), specificity: specificity(pattern), class: "engine" })),
    ...manifest.instance.map((pattern): Compiled => ({ pattern, regexp: globToRegExp(pattern), specificity: specificity(pattern), class: "instance" })),
    ...manifest.neutralized.map((entry): Compiled => ({ pattern: entry.path, regexp: globToRegExp(entry.path), specificity: specificity(entry.path), class: "neutralized", entry })),
  ];
  return (rawPath: string): Classification => {
    const path = normalizePath(rawPath);
    let best: Compiled | undefined;
    let tied: Compiled[] = [];
    for (const candidate of compiled) {
      if (!candidate.regexp.test(path)) continue;
      const order = best === undefined ? 1 : compareSpecificity(candidate.specificity, best.specificity);
      if (order > 0) {
        best = candidate;
        tied = [];
      } else if (order === 0 && best !== undefined && candidate.class !== best.class) {
        tied.push(candidate);
      }
    }
    if (best === undefined) return { path, class: "unclassified" };
    if (tied.length > 0) {
      const all = [best, ...tied].sort((a, b) => SAFETY[a.class] - SAFETY[b.class]);
      const winner = all[0];
      return { path, class: winner.class, pattern: winner.pattern, ...(winner.entry ? { neutralized: winner.entry } : {}), tie: all.map((item) => item.class) };
    }
    return { path, class: best.class, pattern: best.pattern, ...(best.entry ? { neutralized: best.entry } : {}) };
  };
}

/** Classify one path. Compile once with compileManifest when classifying many. */
export function classifyPath(manifest: Manifest, path: string): Classification {
  return compileManifest(manifest)(path);
}

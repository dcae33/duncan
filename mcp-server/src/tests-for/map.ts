import { join } from "node:path";
import { LineCounter, isNode, parseDocument } from "yaml";
import { z } from "zod";
import { globToRegExp } from "../product/manifest.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * A project's map of what no import shows: when files like these change, run tests like those. The
 * file, test-map.yaml, lives in the project's folder of its workspace and adds nothing to the
 * project's own repository. A wrong line is refused by its line number and field.
 */

export const MAP_FILE = "test-map.yaml";

export interface MapLine {
  /** Patterns of the changed files the line is for, from the package's folder. */
  changed: string[];
  /** Patterns of the test files to run, from the package's folder. */
  tests: string[];
  line: number;
}

export interface MapRepository {
  /** The package's folder below the codebases folder. */
  path: string;
  lines: MapLine[];
  /** Patterns whose change calls for the whole suite. */
  shared: string[];
  /** The command that builds, as a list of words. */
  build?: string[];
  /** Patterns of the files the build reads; every file of the package when absent. */
  from: string[];
  /** Set where the whole suite runs at night and at a release, not at a plan's end. */
  wholeSuite?: "at-night-and-release";
  /** Set where each task's proof is run a second time, whatever the task is. */
  secondProof?: "every-task";
  line: number;
}

export interface TestMap {
  repositories: MapRepository[];
}

export class MapError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join("; "));
    this.name = "MapError";
  }
}

const UNSUPPORTED_GLOB = /[{}[\]\\!]/;

/** Why a pattern cannot be used, or null. Patterns that name changed files may climb out of the package. */
function patternProblem(pattern: string, mayClimb: boolean): string | null {
  if (pattern.trim() !== pattern || pattern.length === 0) return "must be non-empty with no surrounding space";
  if (pattern.startsWith("/")) return "must be relative to the package folder";
  if (UNSUPPORTED_GLOB.test(pattern)) return "uses glob syntax that is not supported (only * ** ?)";
  const segments = pattern.split("/");
  const climbing = mayClimb ? segments.findIndex((segment) => segment !== "..") : 0;
  const rest = segments.slice(climbing === -1 ? segments.length : climbing);
  if (rest.includes("..") || rest.includes(".")) return mayClimb ? "may have .. only at its start" : "must not contain . or .. segments";
  if (rest.some((segment, index) => segment === "" && index !== rest.length - 1)) return "contains an empty segment";
  if (rest.some((segment) => segment.includes("**") && segment !== "**")) return "uses ** inside a segment (it must be a whole segment)";
  return null;
}

const patternList = (mayClimb: boolean) =>
  z.array(
    z.string().superRefine((value, context) => {
      const problem = patternProblem(value, mayClimb);
      if (problem !== null) context.addIssue({ code: "custom", message: `pattern "${value}" ${problem}` });
    }),
  );

const lineSchema = z.strictObject({ changed: patternList(true).min(1), tests: patternList(false).min(1) });

const repositorySchema = z.strictObject({
  path: z.string().superRefine((value, context) => {
    const segments = value.split("/");
    if (value === "" || value.startsWith("/") || segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
      context.addIssue({ code: "custom", message: `path "${value}" must be a folder below the codebases folder, with no . or .. segments` });
    }
  }),
  lines: z.array(lineSchema).optional(),
  shared: patternList(true).optional(),
  build: z.array(z.string().min(1)).min(1).optional(),
  from: patternList(false).min(1).optional(),
  wholeSuite: z.literal("at-night-and-release").optional(),
  secondProof: z.literal("every-task").optional(),
});

const mapSchema = z.strictObject({ repositories: z.array(repositorySchema).min(1) });

/** The line of the node a field path names, or of the nearest parent that exists. */
function lineOfPath(document: ReturnType<typeof parseDocument>, counter: LineCounter, path: PropertyKey[]): number {
  for (let length = path.length; length >= 0; length--) {
    const node = length === 0 ? document.contents : document.getIn(path.slice(0, length) as (string | number)[], true);
    if (isNode(node) && node.range) return counter.linePos(node.range[0]).line;
  }
  return 1;
}

/** Parse and check the text of a map; throws a MapError naming every problem with its line and field. */
export function parseTestMap(text: string, source: string = MAP_FILE): TestMap {
  const counter = new LineCounter();
  const document = parseDocument(text, { lineCounter: counter });
  if (document.errors.length > 0) {
    throw new MapError(
      document.errors.map((error) => `${source} line ${error.linePos?.[0].line ?? 1}: ${error.message.split("\n")[0]}`),
    );
  }
  const checked = mapSchema.safeParse(document.toJS());
  if (!checked.success) {
    throw new MapError(
      checked.error.issues.map((issue) => {
        const field = issue.path.join(".");
        const keys = issue.code === "unrecognized_keys" ? issue.keys : [];
        const at = lineOfPath(document, counter, [...issue.path, ...keys.slice(0, 1)]);
        return `${source} line ${at}${field === "" ? "" : `, ${field}`}: ${issue.message}`;
      }),
    );
  }
  const repositories = checked.data.repositories.map((repository, repositoryAt): MapRepository => {
    const repositoryLine = lineOfPath(document, counter, ["repositories", repositoryAt]);
    return {
      path: repository.path,
      lines: (repository.lines ?? []).map((entry, lineAt) => ({
        ...entry,
        line: lineOfPath(document, counter, ["repositories", repositoryAt, "lines", lineAt]),
      })),
      shared: repository.shared ?? [],
      ...(repository.build === undefined ? {} : { build: repository.build }),
      from: repository.from ?? ["**"],
      ...(repository.wholeSuite === undefined ? {} : { wholeSuite: repository.wholeSuite }),
      ...(repository.secondProof === undefined ? {} : { secondProof: repository.secondProof }),
      line: repositoryLine,
    };
  });
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const repository of repositories) {
    if (seen.has(repository.path)) problems.push(`${source} line ${repository.line}, path: "${repository.path}" is listed twice`);
    seen.add(repository.path);
  }
  if (problems.length > 0) throw new MapError(problems);
  return { repositories };
}

/** The map of a project from its folder, or null when it has none. */
export async function readTestMap(projectDir: string): Promise<TestMap | null> {
  let text: string;
  try {
    text = readInstallText(join(projectDir, MAP_FILE));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new MapError([`${MAP_FILE} cannot be read: ${(error as Error).message}`]);
  }
  return parseTestMap(text);
}

const compiled = new Map<string, RegExp>();

/** Whether a path from the package's folder matches a pattern; a trailing slash means everything beneath the folder. */
export function matchesPattern(pattern: string, path: string): boolean {
  let expression = compiled.get(pattern);
  if (expression === undefined) {
    expression = globToRegExp(pattern);
    compiled.set(pattern, expression);
  }
  return expression.test(path);
}

export function matchesAny(patterns: readonly string[], path: string): boolean {
  return patterns.some((pattern) => matchesPattern(pattern, path));
}

/** The problems of a repository's entry against the files that exist: a missing package, a line whose tests match nothing (not looked at when the tests are not listed). */
export function checkRepositoryAgainstFiles(repository: MapRepository, packageExists: boolean, testFiles: readonly string[] | null, source: string = MAP_FILE): string[] {
  if (!packageExists) return [`${source} line ${repository.line}, path: no package at codebases/${repository.path}`];
  const problems: string[] = [];
  if (testFiles === null) return problems;
  for (const line of repository.lines) {
    for (const pattern of line.tests) {
      if (!testFiles.some((file) => matchesPattern(pattern, file))) {
        problems.push(`${source} line ${line.line}, tests: pattern "${pattern}" matches no test file of ${repository.path}`);
      }
    }
  }
  return problems;
}

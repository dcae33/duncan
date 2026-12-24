import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { propertySchema } from "../evals/rows.js";
import { issueLines } from "../utils/errors.js";
import { CONFIGS_DIR, TASKS_DIR, placesOf, type BenchmarkFolder, type BenchmarkLocation } from "../workspaces/benchmark-places.js";
import { PILLAR_IDS } from "./pillars.js";

/**
 * The benchmark's two operator-authored file kinds, a task and a configuration. Both are strict:
 * a field the schema does not know is refused by name, so a typo never silently becomes a default.
 */

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be a lowercase slug (letters, digits, hyphens)");

/** Where a source lands in the run directory: `.` or a relative path that stays inside it. */
const destination = z
  .string()
  .min(1)
  .refine(
    (value) => !value.startsWith("/") && !value.split("/").includes(".."),
    "must be relative to the run directory and stay inside it",
  );

/** `harness`, or a codebase key as in the knowledge base: slugs joined by slashes, such as shop/shop-api. */
const repositoryKey = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/, "must be harness or a codebase key such as shop/shop-api");

/** The commit a harness source may name instead of a sha: the harness repository's HEAD when the round is planned. */
export const HEAD_COMMIT = "head";

const sourceSchema = z
  .strictObject({
    repo: repositoryKey,
    commit: z.union([z.literal(HEAD_COMMIT), z.string().regex(/^[0-9a-f]{7,40}$/i, "must be a 7 to 40 character sha")]),
    at: destination,
  })
  .refine((source) => source.commit !== HEAD_COMMIT || source.repo === "harness", {
    path: ["commit"],
    message: `only a harness source may use commit: ${HEAD_COMMIT}; a codebase source needs a 7 to 40 character sha`,
  });

export type TaskSource = z.infer<typeof sourceSchema>;

const taskBase = {
  id: slug,
  description: z.string().min(1),
  instruction: z.string().min(1),
  /** Given to a second session, which knows nothing of the first and starts in the run directory as the first left it. */
  then: z.string().min(1).optional(),
  /** Given one after the other, in the last session's conversation, after each grade that is a fail. */
  corrections: z.array(z.string().min(1)).min(1, "a list of corrections holds one or two texts").max(2, "a list of corrections holds one or two texts").optional(),
  /** Set where the instruction says not to commit: the record then says whether a commit was made. */
  noCommits: z.boolean().optional(),
  /** Left out by a task whose configurations all have a start; the plan refuses it for any other. */
  sources: z.array(sourceSchema).min(1, "a task with no sources gives the run nothing to read").default([]),
  /** Sets such as smoke and full. */
  tags: z.array(slug).default([]),
  /**
   * Run-directory-relative globs left out of every run of this task, for answer keys that live in the
   * sources, such as a question set with its expected answers. The benchmarks directory is always left out.
   */
  omit: z.array(destination).default([]),
  /**
   * Binary media (images, video, audio, PDFs, archives) are left out of every run by default. "all"
   * keeps them, or a list of run-directory-relative globs keeps those paths, for a task whose sources or
   * hidden tests need an image.
   */
  keepMedia: z.union([z.literal("all"), z.array(destination)]).optional(),
};

/** What a code task's agent may run beyond the harness CLI: the project's own test and build commands. */
export const DEFAULT_ALLOW_COMMANDS = ["Bash(npm test:*)", "Bash(npx jest:*)", "Bash(npm run build:*)", "Bash(node:*)"];

export const DEFAULT_GRADER_TIMEOUT_MINUTES = 10;

const gradedPart = {
  /** The source whose code is graded: its `repo`. */
  repo: repositoryKey,
  shippedCommit: z.string().regex(/^[0-9a-f]{7,40}$/i, "must be a 7 to 40 character sha"),
  /** Paths relative to the graded source, present at the shipped commit and written into the run only after the agent has finished. */
  hiddenTests: z.array(destination).min(1, "a grader with no hidden tests asserts nothing"),
  /** Run from the graded source's directory in the run directory. */
  command: z.string().min(1),
};

const codeGraderSchema = z.strictObject({
  ...gradedPart,
  /** For each command. */
  timeoutMinutes: z.number().int().positive().default(DEFAULT_GRADER_TIMEOUT_MINUTES),
  /** Further repositories the change is graded in; the task passes when each does. */
  also: z.array(z.strictObject({ ...gradedPart, linkDependencies: z.array(destination).default([]) })).default([]),
});

/** The repositories a grader names, the first one first. */
const gradedRepositories = (grader: z.infer<typeof codeGraderSchema>): string[] => [grader.repo, ...grader.also.map((part) => part.repo)];

const taskSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...taskBase,
    kind: z.literal("question"),
    grader: z.strictObject({
      properties: z.array(propertySchema).min(1, "a grader with no properties asserts nothing"),
    }),
  }),
  z
    .strictObject({
      ...taskBase,
      kind: z.literal("code"),
      grader: codeGraderSchema,
      /** Bash permission patterns added to the run's allow list. */
      allowCommands: z.array(z.string().regex(/^Bash\(.+\)$/, "must be a Bash permission pattern such as Bash(npm test:*)")).default(DEFAULT_ALLOW_COMMANDS),
      /** Paths relative to the graded source, such as mcp-server/node_modules, linked from the source repository into the run directory. */
      linkDependencies: z.array(destination).default([]),
    })
    .refine((task) => gradedRepositories(task.grader).every((repo) => task.sources.some((source) => source.repo === repo)), {
      path: ["grader", "repo"],
      message: "must name one of the task's sources",
    })
    // A source at head already holds whatever has shipped, hidden tests included.
    .refine((task) => task.sources.every((source) => !gradedRepositories(task.grader).includes(source.repo) || source.commit !== HEAD_COMMIT), {
      path: ["grader", "repo"],
      message: "must be a source at a sha, since a source at head already holds the shipped change",
    })
    .refine((task) => new Set(gradedRepositories(task.grader)).size === gradedRepositories(task.grader).length, {
      path: ["grader", "also"],
      message: "each graded repository is named once",
    }),
]);

export type Task = z.infer<typeof taskSchema>;

const configurationSchema = z
  .strictObject({
    name: slug,
    description: z.string().min(1),
    /** Pillars switched off; empty for the everything-on configuration. */
    off: z.array(z.enum(PILLAR_IDS)),
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
    /** A runaway cap in dollars, passed to the agent. */
    guardUsd: z.number().positive().default(2),
    /** An argv template replacing the default claude command. */
    agentCommand: z.array(z.string()).min(1).optional(),
    /** The folder every run of this configuration starts from, instead of an exported harness: absolute, or relative to the root. */
    start: z.string().min(1).optional(),
    /** Says that a start which is an install of Duncan is meant to hold no fact and no knowledge page. */
    noFacts: z.boolean().optional(),
  })
  .refine((configuration) => configuration.start === undefined || configuration.off.length === 0, {
    path: ["off"],
    message: "a configuration with a start switches no pillar off",
  });

export type Configuration = z.infer<typeof configurationSchema>;

export interface FileLoad<Item> {
  items: Item[];
  /** Every problem, file-qualified. A directory that half-loads reports the half it refused. */
  problems: string[];
  /** The workspace each item's folder belongs to, by identity; absent when no folder names one. */
  workspaces?: Record<string, string>;
}

function parseFile<Item>(
  schema: z.ZodType<Item>,
  identity: "id" | "name",
  text: string,
  fileName: string,
  label = fileName,
): { item?: Item; problems: string[] } {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return { problems: [`${label}: not valid YAML: ${(error as Error).message}`] };
  }

  const result = schema.safeParse(data);
  if (!result.success) {
    return { problems: issueLines(result.error).map((line) => `${label}: ${line}`) };
  }

  const stem = fileName.replace(/\.ya?ml$/, "");
  const identifier = (result.data as Record<string, unknown>)[identity];
  if (identifier !== stem) {
    return { problems: [`${label}: ${identity} "${String(identifier)}" must equal the file name "${stem}"`] };
  }
  return { item: result.data, problems: [] };
}

/**
 * Load the files of each folder in reading order. An identity another folder already uses is a problem
 * naming both files and the earlier item stands. With one folder the files are named bare, as they always were.
 */
async function loadDirectories<Item>(
  folders: readonly BenchmarkFolder[],
  schema: z.ZodType<Item>,
  identity: "id" | "name",
): Promise<FileLoad<Item>> {
  const load: FileLoad<Item> = { items: [], problems: [] };
  const seen = new Map<string, string>();
  const workspaces: Record<string, string> = {};
  for (const folder of folders) {
    let names: string[];
    try {
      names = (await readdir(folder.dir)).filter((name) => /\.ya?ml$/.test(name)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      const label = folders.length > 1 ? join(folder.dir, name) : name;
      const parsed = parseFile(schema, identity, await readFile(join(folder.dir, name), "utf-8"), name, label);
      if (parsed.item === undefined) {
        load.problems.push(...parsed.problems);
        continue;
      }
      const id = String((parsed.item as Record<string, unknown>)[identity]);
      const previous = seen.get(id);
      if (previous !== undefined) {
        load.problems.push(`${label}: ${identity} "${id}" is already used by ${previous}`);
        continue;
      }
      seen.set(id, label);
      load.items.push(parsed.item);
      if (folder.workspace !== undefined) workspaces[id] = folder.workspace;
    }
  }
  return Object.keys(workspaces).length === 0 ? load : { ...load, workspaces };
}

export function parseTask(text: string, fileName: string): { item?: Task; problems: string[] } {
  return parseFile(taskSchema, "id", text, fileName);
}

export function parseConfiguration(text: string, fileName: string): { item?: Configuration; problems: string[] } {
  return parseFile(configurationSchema, "name", text, fileName);
}

export { CONFIGS_DIR, TASKS_DIR };

export function loadTasks(location: BenchmarkLocation): Promise<FileLoad<Task>> {
  return loadDirectories(placesOf(location).tasks, taskSchema, "id");
}

export function loadConfigurations(location: BenchmarkLocation): Promise<FileLoad<Configuration>> {
  return loadDirectories(placesOf(location).configs.map((dir) => ({ dir })), configurationSchema, "name");
}

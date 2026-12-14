import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { shellQuote } from "../heavy/shell.js";
import { git, resolveCommit } from "../knowledge/git.js";
import { type ModelInstall } from "../models/session.js";
import { readModelSetting, type ModelSetting, type SignIn } from "../models/setting.js";
import { sandboxStatus, type SandboxStatus } from "../models/status.js";
import { findRepositories } from "../tests-for/command.js";
import { readState } from "../tests-for/change.js";
import type { FileState } from "../tests-for/passed.js";
import { parseSpecRef } from "../validation/invariants.js";
import { milestoneNameFromPlan } from "../utils/history.js";
import { type ChangedFile, type ChangeLine, ChangeRefusal, readChanges } from "../what-changed/change.js";

/**
 * The plan of a review of a change: what would be reviewed, as measured, and the confirm value that
 * runs it. It starts nothing and writes nothing. It is named after review-change throughout, since
 * review-plan is the command that checks a draft plan and has nothing to do with this.
 */

export class ReviewChangeError extends Error {}

const text = (field: string) => z.string({ error: `${field} must be text` }).min(1, `${field} is empty`);

export const reviewChangeInputSchema = z.strictObject({
  project: z.string({ error: "project is missing" }).min(1, "project is missing"),
  from: z.string({ error: "the starting point is missing: name a tag, a branch or a commit with from" }).min(1, "the starting point is missing: name a tag, a branch or a commit with from"),
  model: z.string({ error: "no model is named: name the model of this review with model, there is no default" }).min(1, "no model is named: name the model of this review with model, there is no default"),
  repository: text("repository").optional(),
  paths: z.array(text("a path"), { error: "paths must be a list of paths" }).min(1, "paths is empty").optional(),
  spec: text("spec").optional(),
  plan: text("plan").optional(),
  milestone: text("milestone").optional(),
});

export type ReviewChangeInput = z.infer<typeof reviewChangeInputSchema>;

export interface ReviewChangeContext {
  codebasesDir: string;
  /** The folder of a project of a mounted workspace, or null when there is none. */
  projectDir: (project: string) => string | null;
  /** The install whose setting says where the models come from and whether sessions are sandboxed. */
  install: ModelInstall;
  environment: NodeJS.ProcessEnv;
  /** Replaces the check models-status makes of the sandbox: the tests give a fixed one. */
  sandbox?: (rootDir: string, environment: NodeJS.ProcessEnv) => { status: SandboxStatus; problems: string[] };
}

export interface ReviewChangePlan {
  project: string;
  /** From the codebases folder. */
  repository: string;
  /** The full commit the change starts from, and the one the repository is at now. */
  startCommit: string;
  currentCommit: string;
  includesUncommittedWork: boolean;
  paths?: string[];
  files: number;
  linesAdded: number;
  linesRemoved: number;
  /** The size of the change's text as the reviewer is given it. */
  textBytes: number;
  documents: string[];
  model: string;
  signIn: SignIn;
  /** Passing this back as `confirm` is what runs it. It changes when the change, the documents or the model do. */
  confirm: string;
  command: string;
  note: string;
}

/** What a plan was made from, which a run needs again. */
export interface PreparedReview {
  plan: ReviewChangePlan;
  repositoryDir: string;
  changeText: string;
  /** The state of the repository's files as it was read. */
  state: FileState;
}

const GUIDE_LINE = "Sessions run sandboxed with sessions: sandboxed in session-sandbox.yaml at the root of the install, or with no such file, on a machine that can build the sandbox (docs/guides/sandbox.md, Running sessions open).";

const CONTEXT_LINES = 3;
const LINE_PREFIX: Record<ChangeLine["kind"], string> = { added: "+", removed: "-", unchanged: " " };

export function parseReviewChangeInput(data: unknown): ReviewChangeInput {
  const checked = reviewChangeInputSchema.safeParse(data);
  if (!checked.success) throw new ReviewChangeError(`Invalid review-change input: ${checked.error.issues.map((issue) => (issue.code === "unrecognized_keys" ? `unknown field ${issue.keys.join(", ")}` : issue.message)).join("; ")}`);
  return checked.data;
}

export function modelSettingOf(install: ModelInstall): ModelSetting {
  const { setting, problems } = readModelSetting(install.rootDir, install.workspaces);
  if (setting === null) throw new ReviewChangeError(`Refusing to review: ${problems.join("; ")}`);
  return setting;
}

/** The hunks of a file's lines, in git's form, with a few unchanged lines around each change. */
function hunksOf(lines: ChangeLine[]): string[] {
  const isShown = lines.map((_, position) => lines.slice(Math.max(0, position - CONTEXT_LINES), position + CONTEXT_LINES + 1).some((near) => near.kind !== "unchanged"));
  const rows: string[] = [];
  for (let position = 0; position < lines.length; position += 1) {
    if (!isShown[position]) continue;
    let end = position;
    while (end < lines.length && isShown[end]) end += 1;
    const hunk = lines.slice(position, end);
    const before = hunk.filter((line) => line.before !== null);
    const after = hunk.filter((line) => line.after !== null);
    rows.push(`@@ -${before[0]?.before ?? 0},${before.length} +${after[0]?.after ?? 0},${after.length} @@`, ...hunk.map((line) => `${LINE_PREFIX[line.kind]}${line.text}`));
    position = end;
  }
  return rows;
}

/** The change as the reviewer reads it: a unified difference per file, with line numbers in the hunk headers. */
export function changeText(files: readonly ChangedFile[]): string {
  return files
    .map((file) => {
      const header = [`diff --git a/${file.earlierPath ?? file.path} b/${file.path}`];
      if (file.status === "added") header.push("new file");
      else if (file.status === "deleted") header.push("deleted file");
      else if (file.earlierPath !== null) header.push(`rename from ${file.earlierPath}`, `rename to ${file.path}`);
      return [...header, ...(file.binary ? [`Binary file ${file.path} differs`] : hunksOf(file.lines))].join("\n");
    })
    .join("\n");
}

async function dirtyPaths(repositoryDir: string): Promise<Set<string>> {
  const listing = (await git(repositoryDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])) ?? "";
  const entries = listing.split("\0").filter((entry) => entry !== "");
  const paths = new Set<string>();
  // A rename lists its old path as a field of its own, without a status.
  for (const entry of entries) paths.add(entry.length > 3 && entry[2] === " " ? entry.slice(3) : entry);
  return paths;
}

async function repositoryOf(input: ReviewChangeInput, codebase: string, codebasesDir: string): Promise<string> {
  const found = await findRepositories(codebase);
  const names = found.map((folder) => relative(codebasesDir, folder));
  if (found.length === 0) throw new ReviewChangeError(`Project "${input.project}" has no repository under codebases/${input.project}`);
  if (input.repository === undefined) {
    if (found.length > 1) throw new ReviewChangeError(`Project "${input.project}" has several repositories and none is named: ${names.join(", ")}. Name one with repository`);
    return found[0];
  }
  const named = found.find((folder) => input.repository === relative(codebasesDir, folder) || input.repository === relative(codebase, folder) || (input.repository === "." && folder === codebase));
  if (named === undefined) throw new ReviewChangeError(`Project "${input.project}" has no repository ${input.repository}: its repositories are ${names.join(", ")}`);
  return named;
}

async function documentsOf(input: ReviewChangeInput, projectDir: string): Promise<string[]> {
  const planFolder = join(projectDir, "plans");
  const fileIn = async (folder: string, name: string, what: string): Promise<string> => {
    const path = join(projectDir, folder, name.endsWith(".md") || basename(name) !== name ? name : `${name}.md`);
    if (resolve(path, "..") !== join(projectDir, folder) || !(await stat(path).then((entry) => entry.isFile(), () => false))) throw new ReviewChangeError(`The ${what} ${name} is not in ${folder}/ of the project`);
    return path;
  };
  let planName = input.plan;
  if (planName === undefined && input.milestone !== undefined) {
    const found = (await readdir(planFolder).catch(() => [] as string[])).find((file) => file.endsWith(".md") && milestoneNameFromPlan(file) === input.milestone);
    if (found === undefined) throw new ReviewChangeError(`The milestone ${input.milestone} has no plan in plans/ of the project`);
    planName = found;
  }
  const plan = planName === undefined ? undefined : await fileIn("plans", planName, "plan");
  let specName = input.spec;
  if (specName === undefined && plan !== undefined && input.milestone !== undefined) {
    const named = parseSpecRef(await readFile(plan, "utf-8"));
    if (named === null) throw new ReviewChangeError(`The plan ${basename(plan)} names no spec: name one with spec`);
    specName = named;
  }
  const spec = specName === undefined ? undefined : await fileIn("specs", specName, "spec");
  return [spec, plan].filter((path) => path !== undefined);
}

function pathsKept(files: ChangedFile[], paths: string[] | undefined): ChangedFile[] {
  if (paths === undefined) return files;
  const folders = paths.map((path) => path.replace(/^\.\//, "").replace(/\/+$/, ""));
  const isUnder = (path: string): boolean => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));
  return files.filter((file) => isUnder(file.path) || (file.earlierPath !== null && isUnder(file.earlierPath)));
}

/** The plan with everything it was made from. Starts nothing and writes nothing. */
export async function prepareReview(data: unknown, context: ReviewChangeContext): Promise<PreparedReview> {
  const input = parseReviewChangeInput(data);
  const projectDir = context.projectDir(input.project);
  if (projectDir === null) throw new ReviewChangeError(`Unknown project "${input.project}": it is in no mounted workspace`);
  const codebase = join(context.codebasesDir, input.project);
  if (!(await stat(codebase).then((entry) => entry.isDirectory(), () => false))) throw new ReviewChangeError(`Project "${input.project}" has no codebase: codebases/${input.project} does not exist`);

  const setting = modelSettingOf(context.install);
  // A review gives its session a shell, so it is never planned where sessions run open or cannot be sandboxed.
  const { status, problems } = (context.sandbox ?? sandboxStatus)(context.install.rootDir, context.environment);
  if (status.sessions !== "sandboxed") throw new ReviewChangeError(`Refusing to plan: a review needs the sandbox, and sessions here ${status.sessions.startsWith("would be refused") ? "" : "are "}${status.sessions}${problems.length > 0 ? ` (${problems.join("; ")})` : ""}. ${GUIDE_LINE}`);

  const repositoryDir = await repositoryOf(input, codebase, context.codebasesDir);
  for (const path of input.paths ?? []) {
    if (isAbsolute(path) || path.split("/").includes("..")) throw new ReviewChangeError(`The path ${path} is not inside the repository: give paths from its top`);
  }
  const startCommit = input.from.startsWith("-") ? null : ((await git(repositoryDir, ["rev-parse", "--verify", "--quiet", `${input.from}^{commit}`]))?.trim() ?? null);
  if (startCommit === null) throw new ReviewChangeError(`${input.from} is not a tag, a branch or a commit of ${relative(context.codebasesDir, repositoryDir)}`);
  const currentCommit = await resolveCommit(repositoryDir, "HEAD");
  if (currentCommit === null) throw new ReviewChangeError(`${relative(context.codebasesDir, repositoryDir)} has no commit yet`);

  const documents = await documentsOf(input, projectDir);
  let files: ChangedFile[];
  try {
    [{ files }] = await readChanges([{ folder: repositoryDir, from: startCommit }], context.codebasesDir);
  } catch (error) {
    if (error instanceof ChangeRefusal) throw new ReviewChangeError(error.message);
    throw error;
  }
  files = pathsKept(files, input.paths);
  if (files.length === 0) throw new ReviewChangeError(`The change from ${input.from} to the files as they are now is empty${input.paths === undefined ? "" : ` in ${input.paths.join(", ")}`}: there is nothing to review`);

  const dirty = await dirtyPaths(repositoryDir);
  const text = changeText(files);
  const hash = createHash("sha256").update(`${basename(repositoryDir)}\n${startCommit}\n${text}`);
  for (const path of documents) hash.update(`\n${basename(path)}\n${await readFile(path, "utf-8")}`);
  const confirm = hash.update(`\n${input.model}`).digest("hex").slice(0, 12);
  const given = { ...input, confirm };
  const repository = relative(context.codebasesDir, repositoryDir);
  const plan: ReviewChangePlan = {
    project: input.project,
    repository,
    startCommit,
    currentCommit,
    includesUncommittedWork: files.some((file) => dirty.has(file.path) || (file.earlierPath !== null && dirty.has(file.earlierPath))),
    ...(input.paths === undefined ? {} : { paths: input.paths }),
    files: files.length,
    linesAdded: files.reduce((total, file) => total + file.added, 0),
    linesRemoved: files.reduce((total, file) => total + file.removed, 0),
    textBytes: Buffer.byteLength(text),
    documents,
    model: input.model,
    signIn: setting.signIn,
    confirm,
    command: `node mcp-server/dist/cli.js review-change ${shellQuote(JSON.stringify(given))}`,
    note: "Nothing has started. This spends model usage only when run with the confirm value.",
  };
  return { plan, repositoryDir, changeText: text, state: await readState(repositoryDir) };
}

export async function planReviewChange(data: unknown, context: ReviewChangeContext): Promise<ReviewChangePlan> {
  return (await prepareReview(data, context)).plan;
}

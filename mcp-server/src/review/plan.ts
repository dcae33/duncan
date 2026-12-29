import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { shellQuote } from "../heavy/shell.js";
import { pagesOfChange, type ReviewPages } from "./pages.js";
import { git, isAncestor, resolveCommit } from "../knowledge/git.js";
import { type ModelInstall } from "../models/session.js";
import { readModelSetting, type ModelSetting, type SignIn } from "../workspaces/model-setting.js";
import { installStanding, trialSentence, type InstallStanding } from "../sandbox/setting.js";
import { findRepositories } from "../tests-for/command.js";
import type { MilestoneChecksRequest } from "../tasks/close-checks.js";
import { isSameWork, type MarksRecord, marksRecords, type Risk, type Work, workRounds } from "./record.js";
import { foldersNamed, knowsRunner, type LeftOut, leftOutBy, mainParting, shortCommit } from "./work.js";
import { readState } from "../tests-for/change.js";
import type { FileState } from "../tests-for/passed.js";
import { parseSpecRef } from "../validation/invariants.js";
import { milestoneNameFromPlan } from "../utils/history.js";
import { type ChangedFile, type ChangeLine, ChangeRefusal, readChanges } from "../utils/repository-change.js";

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

/** The form with marks: the same fields, a start only the first review of a work needs, and what the builder disputes. */
const marksInputSchema = reviewChangeInputSchema.extend({
  from: text("from").optional(),
  marks: z.literal(true),
  disputes: z
    .array(z.strictObject({ id: text("the id in disputes"), reason: text("the reason in disputes") }), { error: "disputes must be a list, each with an id and a reason" })
    .optional(),
});

export type ReviewChangeInput = Omit<z.infer<typeof reviewChangeInputSchema>, "from"> & { from?: string; marks?: true; disputes?: { id: string; reason: string }[] };

export interface ReviewChangeContext {
  codebasesDir: string;
  /** The folder of a project of a mounted workspace, or null when there is none. */
  projectDir: (project: string) => string | null;
  /** The install whose setting says where the models come from. */
  install: ModelInstall;
  environment: NodeJS.ProcessEnv;
  /** Replaces the machine's answer, full or trial: the tests give a fixed one. */
  standing?: (environment: NodeJS.ProcessEnv) => InstallStanding;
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
  /** With marks: the folder that is checked, read and copied, from the install's root; the round; and what runs before the session. */
  folder?: string;
  round?: number;
  checks?: string[];
  /** Why the change starts where it does, where that is not simply the commit confirmed. */
  startNote?: string;
  /** Commits since the plan's first claim that the start leaves out. */
  leftOut?: LeftOut;
}

/** What of a review with marks a run needs beside the change. */
export interface PreparedWork {
  /** The working copy that is checked, read and copied. */
  folder: string;
  /** The repository under codebases that the folder is, or is a copy of. */
  home: string;
  work: Work;
  round: number;
  confirmedStart: string;
  mainPoint: string | null;
  isMovedLocally: boolean;
  /** What the first review of the work read of the project's file, the person's answers since then or not. */
  firstProjectFile?: Risk["projectFile"];
  disputes: { id: string; reason: string }[];
  /** The rounds of the work before this one, oldest first. */
  rounds: { name: string; record: MarksRecord }[];
  /** What the close of the plan would run; absent with a spec alone. */
  checks?: MilestoneChecksRequest;
}

/** What a plan was made from, which a run needs again. */
export interface PreparedReview {
  plan: ReviewChangePlan;
  repositoryDir: string;
  changeText: string;
  /** The state of the repository's files as it was read. */
  state: FileState;
  /** Present for a review with marks. */
  marks?: PreparedWork;
  /** For a project with shared pages. */
  pages?: ReviewPages;
  files: ChangedFile[];
}

const CONTEXT_LINES = 3;
const LINE_PREFIX: Record<ChangeLine["kind"], string> = { added: "+", removed: "-", unchanged: " " };

export function parseReviewChangeInput(data: unknown): ReviewChangeInput {
  const withMarks = (data as { marks?: unknown } | null)?.marks === true;
  const checked = (withMarks ? marksInputSchema : reviewChangeInputSchema).safeParse(data);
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
  let spec = specName === undefined ? undefined : await fileIn("specs", specName, "spec");
  // The first of the five parts is answered for the requirements, so a review with marks takes the spec its plan names.
  const namedByPlan = input.marks && spec === undefined && plan !== undefined ? parseSpecRef(await readFile(plan, "utf-8")) : null;
  if (namedByPlan !== null) spec = await fileIn("specs", namedByPlan, "spec").catch(() => undefined);
  return [spec, plan].filter((path) => path !== undefined);
}

function pathsKept(files: ChangedFile[], paths: string[] | undefined): ChangedFile[] {
  if (paths === undefined) return files;
  const folders = paths.map((path) => path.replace(/^\.\//, "").replace(/\/+$/, ""));
  const isUnder = (path: string): boolean => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));
  return files.filter((file) => isUnder(file.path) || (file.earlierPath !== null && isUnder(file.earlierPath)));
}

const PLAN_NEEDED = "Work in a worktree needs a plan: with a spec alone the project's own folder is checked and read.";

/** What a plan's state says, as far as a review reads it. */
interface PlanState {
  plan?: string;
  tasks?: Record<string, { status: string }>;
  since?: { path: string; copy?: string; commit: string | null }[];
}

interface Placed {
  folder: string;
  home: string;
  milestone?: string;
  planFile?: string;
  planned: string | null;
  state: PlanState;
}

/** The one folder of a review with marks; a plan whose tasks are not all done, or lie in more than one place, is refused. */
async function placeOf(input: ReviewChangeInput, context: ReviewChangeContext, projectDir: string, documents: string[]): Promise<Placed> {
  const codebase = join(context.codebasesDir, input.project);
  const planFile = documents.find((path) => basename(resolve(path, "..")) === "plans");
  if (planFile === undefined) {
    const home = await repositoryOf(input, codebase, context.codebasesDir);
    return { folder: home, home, planned: null, state: {} };
  }
  const planned = await readFile(planFile, "utf-8");
  const milestone = milestoneNameFromPlan(basename(planFile));
  const state = await readFile(join(projectDir, "state", "milestones", `${milestone}.yaml`), "utf-8").then((content) => (parseYaml(content) ?? {}) as PlanState, () => ({}) as PlanState);
  const { openTasksOf } = await import("../commands/core.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  const tasks = parsePlanTasks(planned);
  const unclaimed = tasks.map((task) => task.task).filter((id) => state.tasks?.[id] === undefined);
  const open = await openTasksOf(state.tasks ?? {}, unclaimed);
  if (open.length > 0) throw new ReviewChangeError(`Refusing to review: ${open.length} task(s) of the plan are not done: ${open.join(", ")}`);

  const named = await foldersNamed(input.project, tasks.flatMap((task) => task.files ?? []), { rootDir: context.install.rootDir, codebasesDir: context.codebasesDir, projectDir: context.projectDir });
  const fromRoot = (path: string): string => relative(context.install.rootDir, path);
  if (named.size > 1) throw new ReviewChangeError(`Refusing to review: the plan's tasks lie in two repositories or more, ${[...named.keys()].map(fromRoot).join(" and ")}, and a review reads one`);
  const [entry] = [...named];
  if (entry !== undefined && entry[1].size > 1) throw new ReviewChangeError(`Refusing to review: the plan's tasks lie in two copies of one repository or more, ${[...entry[1]].map(fromRoot).join(" and ")}, and a review reads one`);
  const home = entry?.[0] ?? (await repositoryOf(input, codebase, context.codebasesDir));
  if (entry !== undefined && input.repository !== undefined && (await repositoryOf(input, codebase, context.codebasesDir)) !== home) {
    throw new ReviewChangeError(`Refusing to review: the plan's tasks lie in ${fromRoot(home)}, not in the repository ${input.repository}`);
  }
  return { folder: entry === undefined ? home : [...entry[1]][0], home, milestone, planFile, planned, state };
}

async function commitIn(folder: string, from: string, repository: string): Promise<string> {
  const commit = from.startsWith("-") ? null : ((await git(folder, ["rev-parse", "--verify", "--quiet", `${from}^{commit}`]))?.trim() ?? null);
  if (commit === null) throw new ReviewChangeError(`${from} is not a tag, a branch or a commit of ${repository}`);
  return commit;
}

const NO_START = "the starting point is missing: name a tag, a branch or a commit with from";

/** Where the change of this round starts: the commit confirmed at the first round, or where the main branch parts since it was taken in. */
async function startOf(input: ReviewChangeInput, folder: string, repository: string, rounds: { record: MarksRecord }[]): Promise<{ start: string; confirmed: string; mainPoint: string | null; isMovedLocally: boolean; note?: string }> {
  const first = rounds[0]?.record;
  if (first === undefined && input.from === undefined) throw new ReviewChangeError(`Invalid review-change input: ${NO_START}`);
  const given = input.from === undefined ? undefined : await commitIn(folder, input.from, repository);
  const confirmed = first?.confirmedStart ?? (given as string);
  if (first !== undefined && given !== undefined && given !== confirmed && given !== rounds[rounds.length - 1].record.startCommit) {
    throw new ReviewChangeError(`Refusing to review: ${input.from} is another start than the one of the first review of this work, ${shortCommit(confirmed)}. Leave from out`);
  }
  const { point, onMain, isLocal } = await mainParting(folder);
  const isMoved = first !== undefined && !onMain && point !== null && first.mainPoint !== null && point !== first.mainPoint && (await isAncestor(folder, confirmed, point));
  const start = isMoved ? (point as string) : confirmed;
  const note = isMoved
    ? `The main branch was taken in since the first review, so the change starts where the two part now, ${shortCommit(start)}, and not at ${shortCommit(confirmed)}.`
    : point === null
      ? "The main branch of this repository is not known (no origin/HEAD, and no main or master here or from origin), so the start stays where it was confirmed."
      : onMain
        ? "The work stands on the main branch, so the start stays where it was confirmed."
        : undefined;
  return { start, confirmed, mainPoint: point, isMovedLocally: isMoved && isLocal, ...(note === undefined ? {} : { note }) };
}

interface PlanOfMarks {
  work: PreparedWork;
  startCommit: string;
  shown: Pick<ReviewChangePlan, "folder" | "round" | "checks" | "startNote" | "leftOut">;
}

async function marksOf(input: ReviewChangeInput, context: ReviewChangeContext, placed: Placed): Promise<PlanOfMarks> {
  const { folder, home, planFile, state, milestone } = placed;
  const rootDir = context.install.rootDir;
  const repository = relative(context.codebasesDir, home);
  const spec = input.spec === undefined ? undefined : basename(input.spec.endsWith(".md") ? input.spec : `${input.spec}.md`);
  const work: Work = planFile === undefined ? { ...(spec === undefined ? {} : { spec }) } : { plan: basename(planFile), ...(milestone === undefined ? {} : { milestone }) };
  const rounds = await workRounds(rootDir, input.project, work, repository);
  const disputes = input.disputes ?? [];
  if (disputes.length > 0 && rounds.length === 0) throw new ReviewChangeError("disputes name earlier findings, and this work has no review yet");
  const open = new Set(rounds.at(-1)?.record.findings.map((finding) => finding.id));
  const unknown = disputes.filter((dispute) => !open.has(dispute.id)).map((dispute) => dispute.id);
  if (unknown.length > 0) throw new ReviewChangeError(`disputes name ${unknown.join(", ")}, which is not an open finding of this work`);
  const { start, confirmed, mainPoint, isMovedLocally, note } = await startOf(input, folder, repository, rounds);

  let checks: MilestoneChecksRequest | undefined;
  if (planFile !== undefined) {
    const { closeRequestOf } = await import("../commands/core.js");
    checks = await closeRequestOf(input.project, milestone as string, { ...state, plan: basename(planFile) }, placed.planned);
  }
  const picksTests = checks === undefined || checks.files.length > 0 || (checks.copies?.some((copies) => copies.size > 0) ?? false);
  const commands = [...new Set((checks?.commands ?? []).map((entry) => entry.command))];
  const claimed = (state.since ?? []).filter((kept) => kept.path === repository);
  const copy = folder === home ? undefined : relative(context.codebasesDir, folder);
  const claimedAt = (claimed.find((kept) => kept.copy === copy) ?? claimed[0])?.commit;
  const leftOut = claimedAt ? await leftOutBy(folder, claimedAt, start) : null;
  const first = (await marksRecords(rootDir, input.project)).find((entry) => isSameWork(entry.record, work, repository) && entry.record.risk !== undefined);
  // A test is promised only where a runner is known for a file the change holds.
  const changed = (await readChanges([{ folder, from: start, byContent: true }], folder).catch(() => [])).flatMap((change) => change.files.map((file) => file.path));
  const hasTests = picksTests && knowsRunner(folder, changed);
  return {
    startCommit: start,
    work: { folder, home, work, round: rounds.length + 1, confirmedStart: confirmed, mainPoint, isMovedLocally, ...(first === undefined ? {} : { firstProjectFile: first.record.risk?.projectFile }), disputes, rounds, ...(checks === undefined ? {} : { checks }) },
    shown: {
      folder: relative(rootDir, folder) || ".",
      round: rounds.length + 1,
      checks: [...(hasTests ? ["the tests of the change"] : []), ...commands],
      ...(note === undefined ? {} : { startNote: note }),
      ...(leftOut === null ? {} : { leftOut }),
    },
  };
}

/** The plan with everything it was made from. Starts nothing and writes nothing. */
export async function prepareReview(data: unknown, context: ReviewChangeContext): Promise<PreparedReview> {
  const input = parseReviewChangeInput(data);
  const projectDir = context.projectDir(input.project);
  if (projectDir === null) throw new ReviewChangeError(`Unknown project "${input.project}": it is in no mounted workspace`);
  const codebase = join(context.codebasesDir, input.project);
  if (!(await stat(codebase).then((entry) => entry.isDirectory(), () => false))) throw new ReviewChangeError(`Project "${input.project}" has no codebase: codebases/${input.project} does not exist`);

  const setting = modelSettingOf(context.install);
  // A review gives its session a shell, so it is never planned where no sandbox can be built.
  const standing = (context.standing ?? installStanding)(context.environment);
  if (standing.kind === "trial") throw new ReviewChangeError(trialSentence(standing));

  if (input.marks) {
    if (input.paths !== undefined) throw new ReviewChangeError("Refusing to review: a review with marks covers the whole change, so paths cannot be given with marks");
    if (input.plan === undefined && input.milestone === undefined && input.spec === undefined) throw new ReviewChangeError("Refusing to review: a review with marks takes a plan, a milestone or a spec");
  }
  for (const path of input.paths ?? []) {
    if (isAbsolute(path) || path.split("/").includes("..")) throw new ReviewChangeError(`The path ${path} is not inside the repository: give paths from its top`);
  }
  const documents = await documentsOf(input, projectDir);
  const placed = input.marks ? await placeOf(input, context, projectDir, documents) : undefined;
  const repositoryDir = placed?.folder ?? (await repositoryOf(input, codebase, context.codebasesDir));
  const home = placed?.home ?? repositoryDir;
  const repository = relative(context.codebasesDir, home);
  const marks = placed === undefined ? undefined : await marksOf(input, context, placed);
  const startCommit = marks?.startCommit ?? (await commitIn(repositoryDir, input.from as string, repository));
  const currentCommit = await resolveCommit(repositoryDir, "HEAD");
  if (currentCommit === null) throw new ReviewChangeError(`${repository} has no commit yet`);

  let files: ChangedFile[];
  try {
    // A working copy may lie anywhere, so it is its own root.
    [{ files }] = await readChanges([{ folder: repositoryDir, from: startCommit, byContent: marks !== undefined }], marks === undefined ? context.codebasesDir : repositoryDir);
  } catch (error) {
    if (error instanceof ChangeRefusal) throw new ReviewChangeError(error.message);
    throw error;
  }
  const changed = files;
  files = pathsKept(files, input.paths);
  if (files.length === 0) throw new ReviewChangeError(`The change from ${input.from ?? shortCommit(startCommit)} to the files as they are now is empty${input.paths === undefined ? "" : ` in ${input.paths.join(", ")}`}: there is nothing to review`);

  const pages = await pagesOfChange({ rootDir: context.install.rootDir, codebasesDir: context.codebasesDir, projectDir, project: input.project, folder: repositoryDir, repository, files, changed });
  const dirty = await dirtyPaths(repositoryDir);
  const text = changeText(files);
  const hash = createHash("sha256").update(`${basename(home)}\n${startCommit}\n${text}`);
  for (const path of documents) hash.update(`\n${basename(path)}\n${await readFile(path, "utf-8")}`);
  if (marks !== undefined) hash.update(`\nmarks\n${marks.work.round}\n${marks.shown.folder}\n${JSON.stringify(marks.work.disputes)}`);
  const confirm = hash.update(`\n${input.model}`).digest("hex").slice(0, 12);
  const given = { ...input, confirm };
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
    note: `Nothing has started. This spends model usage only when run with the confirm value.${marks !== undefined && marks.work.work.plan === undefined ? ` ${PLAN_NEEDED}` : ""}`,
    ...marks?.shown,
  };
  return { plan, repositoryDir, changeText: text, state: await readState(repositoryDir), files, ...(marks === undefined ? {} : { marks: marks.work }), ...(pages === undefined ? {} : { pages }) };
}

export async function planReviewChange(data: unknown, context: ReviewChangeContext): Promise<ReviewChangePlan> {
  return (await prepareReview(data, context)).plan;
}

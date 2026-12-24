import { existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { ExportError, exportProduct } from "../product/export.js";
import type { WaitingPlan } from "../tasks/waiting.js";
import type { DenyList } from "../product/scan.js";
import { diffStates, readState } from "../tests-for/change.js";
import { withoutHookVariables } from "../tests-for/run.js";
import { archiveName, packArchive, runProgram, type Runner } from "./archive.js";
import type { ReleaseRecord } from "./record.js";
import { stageTree } from "./stage.js";
import { walkArchive, type WalkReport } from "./walk.js";

/**
 * release-build: one command builds the archive from a product tree into a target folder outside that
 * tree. Its steps run in order and each is a gate that stops the build and names itself. It reads git
 * and never writes it: no tag, no commit, no push, no upload. The default is a dry run.
 */

export class ReleaseBuildError extends Error {
  constructor(
    readonly step: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(`release-build stopped at the ${step} step: ${message}`);
  }
}

export type SuiteFigures = ReleaseRecord["suite"];

export interface ReleaseBuildOptions {
  /** The product tree: a git checkout whose current commit carries the tag of its version. */
  tree: string;
  /** Where the archive and its checksum file go; outside the tree. */
  target: string;
  /** Default true: list the steps and what each would write, and write nothing. */
  dryRun?: boolean;
  /** Default false: skip the tag and clean-tree checks, name the archive and the record as a trial. */
  trial?: boolean;
  denyList: DenyList;
  /** The working folder for the export and the staging; default a new folder in the system's temporary one. */
  workDir?: string;
  /** The command line entry that runs the suite as a heavy job; needed unless the suite step is replaced. */
  cliPath?: string;
  /** Reads the last review of the project whose codebase holds the tree; none when there is no such project or no review, and why when nobody could look. The build knows nothing of projects. */
  lastReview?: () => Promise<ReviewOnRecord | { notLookedAt: string } | null>;
  /** Reads the plans of that project whose looks wait for the person; none when there is no such project. */
  waitingLooks?: () => Promise<WaitingPlan[]>;
}

/** What the build needs of a review's record. */
export interface ReviewOnRecord {
  at: string;
  model: string;
  outcome: "read" | "unread" | "ended-early";
  findings: number;
  /** How many findings are marked proven: something the reviewer ran shows them. */
  proven: number;
  /** How many findings are marked shown, the certainty between proven and suspected. */
  shown: number;
  /** The hash of each file the review read. */
  state: Record<string, string>;
}

/** The review field of the report; it informs and never stops a build. */
export type ReviewField =
  | { onRecord: false; says: string }
  | {
      onRecord: true;
      at: string;
      model: string;
      outcome: ReviewOnRecord["outcome"];
      findings: number;
      proven: number;
      shown: number;
      sameFiles: boolean;
      /** When the files differ: how many, and the first five names. */
      differing?: { count: number; first: string[] };
      says: string;
    };

export interface ReleaseBuildDeps {
  run?: Runner;
  /** Runs the suite on the exported tree; default through the heavy job runner. */
  suite?: (exportDir: string) => Promise<SuiteFigures>;
  /** Uses the archive once as a newcomer would; default the walk. */
  walk?: (archivePath: string) => Promise<WalkReport>;
}

export interface BuildStep {
  step: string;
  writes: string;
  /** In a dry run, whether the step would stop the build now. */
  status?: "would-run" | "would-refuse";
  reason?: string;
}

export interface ReleaseBuildReport {
  dryRun: boolean;
  trial: boolean;
  version: string;
  commit: string;
  steps: BuildStep[];
  review: ReviewField;
  archive?: string;
  checksum?: string;
  size?: number;
  files?: number;
  suite?: SuiteFigures;
  scanFindings?: number;
  walk?: WalkReport;
  /** The working folder, kept when the build stopped so it can be looked at. */
  workDir?: string;
  /** The commands a person runs to publish the two files; empty for a trial. */
  publish: string[];
  /** What nobody has looked at yet: the plans built whose looks wait for the person. It never stops a build. */
  waiting?: { plans: { milestone: string; builtAt: string; looks: string[] }[]; says: string };
}

const STEPS: BuildStep[] = [
  { step: "tree", writes: "nothing: reads git for uncommitted changes and the tag of the version" },
  { step: "export", writes: "the exported product tree in a working folder, after the personal data scan of it" },
  { step: "install", writes: "mcp-server/node_modules in the working folder (needs the package registry)" },
  { step: "build", writes: "mcp-server/dist in the working folder" },
  { step: "suite", writes: "nothing in the target: the suite runs on the exported tree as one heavy job" },
  { step: "stage", writes: "the staged archive content in the working folder" },
  { step: "archive", writes: "release.yaml, the archive and its checksum file in the working folder" },
  { step: "walk", writes: "a temporary install in the system's temporary folder, removed afterwards; only when every step is right are the archive and its checksum file copied into the target" },
];

function lastLines(text: string): string {
  return text.trim().split("\n").slice(-15).join("\n");
}

function git(run: Runner, tree: string, args: string[]): string {
  const result = run("git", ["-C", tree, ...args]);
  if (result.status !== 0) throw new ReleaseBuildError("tree", `git ${args.join(" ")} failed in ${tree}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The version of the tree, its commit, and the reason the tree cannot be released as it is, if there is one. */
function readTree(run: Runner, tree: string): { version: string; commit: string; problem?: string } {
  const packagePath = join(tree, "mcp-server", "package.json");
  if (!existsSync(packagePath)) throw new ReleaseBuildError("tree", `${packagePath} does not exist, so ${tree} is not a product tree.`);
  const version = (JSON.parse(readFileSync(packagePath, "utf-8")) as { version: string }).version;
  const commit = git(run, tree, ["rev-parse", "HEAD"]);
  const changes = git(run, tree, ["status", "--porcelain"]);
  if (changes !== "") return { version, commit, problem: `the tree has uncommitted changes:\n${lastLines(changes)}` };
  if (!git(run, tree, ["tag", "--points-at", "HEAD"]).split("\n").includes(`v${version}`)) {
    return { version, commit, problem: `the current commit ${commit.slice(0, 12)} carries no tag v${version}, the tag of mcp-server/package.json.` };
  }
  return { version, commit };
}

const NAMES_SHOWN = 5;

/** Whether the files of the tree are the ones the last review read; a tree with no project, or a project with no review, has none on record. */
async function reviewField(tree: string, lastReview: ReleaseBuildOptions["lastReview"]): Promise<ReviewField> {
  const none: ReviewField = { onRecord: false, says: "No review is on record." };
  let review: Awaited<ReturnType<NonNullable<ReleaseBuildOptions["lastReview"]>>> = null;
  try {
    review = (await lastReview?.()) ?? null;
  } catch {
    // A record that cannot be read counts as none: the build is never held up by it.
    return none;
  }
  if (review === null) return none;
  if ("notLookedAt" in review) return { onRecord: false, says: `The last review was not looked at: ${review.notLookedAt}.` };
  const description = `The last review ran at ${review.at} with ${review.model}`;
  const found =
    review.outcome === "read"
      ? `${description} and had ${review.findings} findings, ${review.proven} of them proven and ${review.shown} shown.`
      : `${description} and ${review.outcome === "unread" ? "was unread" : "ended early"}: a review that found nothing readable.`;
  const { added, changed, removed } = diffStates(review.state, await readState(tree));
  const differing = [...added, ...changed, ...removed].sort();
  const base = { onRecord: true as const, at: review.at, model: review.model, outcome: review.outcome, findings: review.findings, proven: review.proven, shown: review.shown };
  if (differing.length === 0) return { ...base, sameFiles: true, says: `${found} The files of this tree are the ones it read.` };
  const first = differing.slice(0, NAMES_SHOWN);
  return { ...base, sameFiles: false, differing: { count: differing.length, first }, says: `${found} Files of this tree that differ from the ones it read: ${differing.length}, the first ${first.length}: ${first.join(", ")}.` };
}

/** The lowest Node version the release runs on: the highest lower bound among the engine itself and its production packages, read from the lock file. */
export function lowestNode(lockText: string): string {
  const lock = JSON.parse(lockText) as { packages?: Record<string, { dev?: boolean; engines?: { node?: string } }> };
  const bounds = Object.entries(lock.packages ?? {})
    .filter(([, entry]) => entry.dev !== true)
    .map(([, entry]) => />=\s*(\d+(?:\.\d+){0,2})/.exec(entry.engines?.node ?? "")?.[1])
    .filter((bound): bound is string => bound !== undefined)
    .map((bound) => [...bound.split(".").map(Number), 0, 0].slice(0, 3));
  const isHigher = (candidate: number[], best: number[]): boolean => {
    const index = candidate.findIndex((part, position) => part !== best[position]);
    return index !== -1 && candidate[index] > best[index];
  };
  const highest = bounds.reduce((best, bound) => (isHigher(bound, best) ? bound : best), [0, 0, 0]);
  return highest.join(".");
}

/** The waiting field of the report, or nothing when no plan waits; a state that cannot be read counts as none, as a review's record does. */
async function waitingField(waitingLooks: ReleaseBuildOptions["waitingLooks"]): Promise<Pick<ReleaseBuildReport, "waiting">> {
  const plans = await (waitingLooks?.() ?? Promise.resolve([])).catch(() => []);
  if (plans.length === 0) return {};
  const names = plans.map((plan) => `${plan.milestone} (${plan.looks.length} ${plan.looks.length === 1 ? "look" : "looks"})`).join(", ");
  return {
    waiting: {
      plans: plans.map((plan) => ({ milestone: plan.milestone, builtAt: plan.builtAt, looks: plan.looks.map((look) => look.outcome) })),
      says: `Nobody has looked yet at what only the person can judge in ${plans.length === 1 ? "a plan" : `${plans.length} plans`} of this tree: ${names}. This build holds work the person has not seen.`,
    },
  };
}

/** Run the suite of the exported tree through heavy-run and read the figures from its summary. */
async function suiteThroughHeavyRun(run: Runner, cliPath: string | undefined, exportDir: string): Promise<SuiteFigures> {
  if (cliPath === undefined) throw new Error("no command line entry was given to run the suite through the heavy job runner.");
  const request = { command: ["npx", "jest", "--config", "jest.config.cjs"], cwd: join(exportDir, "mcp-server"), kind: "test", format: "json" };
  const result = run(process.execPath, [cliPath, "heavy-run", JSON.stringify(request)], { env: withoutHookVariables(process.env) });
  let summary: { counts: { passed: number; failed: number; total: number } | null; exitCode: number } | undefined;
  try {
    summary = JSON.parse(result.stdout);
  } catch {
    summary = undefined;
  }
  if (summary === undefined || result.status !== 0 || summary.counts === null || summary.counts.failed > 0) {
    throw new Error(`the suite did not pass on the exported tree.\n${lastLines(result.stderr || result.stdout)}`);
  }
  const { passed, failed, total } = summary.counts;
  return { tests: total, passed, skipped: total - passed - failed };
}

export async function releaseBuild(options: ReleaseBuildOptions, deps: ReleaseBuildDeps = {}): Promise<ReleaseBuildReport> {
  const run = deps.run ?? runProgram;
  const dryRun = options.dryRun ?? true;
  const trial = options.trial ?? false;
  const tree = resolve(options.tree);
  const target = resolve(options.target);
  if (target === tree || target.startsWith(`${tree}${sep}`)) throw new ReleaseBuildError("tree", `the target ${target} is inside the tree ${tree}; it must be outside it.`);

  const { version, commit, problem } = readTree(run, tree);
  const review = await reviewField(tree, options.lastReview);
  const waiting = await waitingField(options.waitingLooks);
  const blocked = problem !== undefined && !trial;
  if (dryRun) {
    return {
      dryRun,
      trial,
      version,
      commit,
      review,
      steps: STEPS.map((step) => (step.step === "tree" ? { ...step, status: blocked ? "would-refuse" : "would-run", ...(blocked ? { reason: problem } : {}) } : { ...step, status: "would-run" })),
      publish: [],
      ...waiting,
    };
  }
  if (blocked) throw new ReleaseBuildError("tree", problem);
  const archivePath = join(target, archiveName(version, trial));
  if (existsSync(archivePath) || existsSync(`${archivePath}.sha256`)) throw new ReleaseBuildError("archive", `${archivePath} or its checksum file already exists; the build never overwrites a release.`);

  const workDir = options.workDir === undefined ? await mkdtemp(join(tmpdir(), "duncan-release-")) : resolve(options.workDir);
  const exportDir = join(workDir, "export");
  const stop = (step: string, message: string, details?: unknown): never => {
    throw new ReleaseBuildError(step, options.workDir === undefined ? message : `${message}\nThe working folder ${workDir} was kept.`, details);
  };

  try {
    let scanFindings = 0;
    try {
      const exported = await exportProduct({ sourceRoot: tree, target: exportDir, dryRun: false, denyList: options.denyList });
      scanFindings = exported.scan.findings.length;
    } catch (error) {
      if (error instanceof ExportError) stop(error.findings.length > 0 ? "scan" : "export", error.message, { findings: error.findings });
      throw error;
    }

    // The tree's own packages are installed from the lock file, so what is built is what was locked.
    const environment = withoutHookVariables(process.env);
    const mcpDir = join(exportDir, "mcp-server");
    // The tests are run with no check of types, so a package that names one has it run here with the build.
    const scripts = (JSON.parse(readFileSync(join(mcpDir, "package.json"), "utf-8")) as { scripts?: Record<string, string> }).scripts ?? {};
    const types = scripts["test:types"] === undefined ? [] : ([["types", ["run", "test:types"]]] as const);
    for (const [step, args] of [["install", ["ci", "--no-audit", "--no-fund"]], ["build", ["run", "build"]], ...types] as const) {
      const result = run("npm", [...args], { cwd: mcpDir, env: environment });
      if (result.status !== 0) stop(step, `npm ${args.join(" ")} failed.\n${lastLines(result.stderr || result.stdout)}`);
    }

    let suite!: SuiteFigures;
    try {
      suite = await (deps.suite ?? ((dir) => suiteThroughHeavyRun(run, options.cliPath, dir)))(exportDir);
    } catch (error) {
      stop("suite", (error as Error).message);
    }

    const stageDir = join(workDir, "stage");
    try {
      await stageTree(exportDir, stageDir);
    } catch (error) {
      stop("stage", (error as Error).message);
    }
    const node = lowestNode(readFileSync(join(mcpDir, "package-lock.json"), "utf-8"));
    const packed = await packArchive(stageDir, join(workDir, "archive"), { version, commit, node, trial, suite, scan: { findings: scanFindings } }, run);

    let walk!: WalkReport;
    try {
      walk = await (deps.walk ?? ((archive) => walkArchive({ archivePath: archive })))(packed.archivePath);
    } catch (error) {
      stop("walk", (error as Error).message);
    }
    const faults = faultsOf(walk);
    if (faults.length > 0) stop("walk", `${faults.length === 1 ? "one step" : `${faults.length} steps`} of the walk did not go right.\n${faults.join("\n")}`, walk);

    await mkdir(target, { recursive: true });
    await copyFile(packed.archivePath, archivePath);
    await copyFile(packed.checksumPath, `${archivePath}.sha256`);
    const { size } = await stat(archivePath);
    return {
      dryRun,
      trial,
      version,
      commit,
      review,
      steps: STEPS,
      archive: archivePath,
      checksum: `${archivePath}.sha256`,
      size,
      files: packed.record.files.length + 1,
      suite,
      scanFindings,
      walk,
      publish: trial ? [] : publishCommands(version, archivePath, `${archivePath}.sha256`),
      ...waiting,
    };
  } finally {
    // The folder is removed however the run ends, so a failed run leaves nothing in the temporary folder; a folder the caller gave is theirs.
    if (options.workDir === undefined) await rm(workDir, { recursive: true, force: true });
  }
}

/** What of a walk stops the build: each wrong step, and each step not tried though this system has what it takes. */
function faultsOf(walk: WalkReport): string[] {
  return walk.steps.flatMap((step) => {
    if (step.outcome === "wrong") return [`${step.name} is wrong. Expected: ${step.expects}. What came: ${step.came}`];
    return step.outcome === "not-tried" && step.because !== "system" ? [`${step.name} was not tried: ${step.reason}.`] : [];
  });
}

/** What a person runs to publish the two files. The build runs none of it. */
function publishCommands(version: string, archive: string, checksum: string): string[] {
  const quote = (path: string): string => `'${path.replace(/'/g, `'\\''`)}'`;
  return [`git push origin v${version}`, `gh release create v${version} ${quote(archive)} ${quote(checksum)} --title "Duncan ${version}" --generate-notes`];
}

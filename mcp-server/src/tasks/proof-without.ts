import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { EXIT_ENDED, EXIT_WAIT_FAILED } from "../heavy/run.js";
import { git } from "../knowledge/git.js";
import { GitWithheld } from "../utils/own-git.js";
import { readCommand } from "../rules/command.js";
import { jestCommand } from "../tests-for/command.js";
import { extractWithGit, linkInstalled } from "../tests-for/judge.js";
import { type MapRepository, readTestMap } from "../tests-for/map.js";
import { pickTests } from "../tests-for/pick.js";
import type { JobRunner, RunnerResult } from "../tests-for/run.js";
import { heavyRunOf } from "../validation/verify-quality.js";
import { failingTestFiles } from "../tests-for/missed.js";
import { SECOND_READER } from "../validation/schemas.js";
import { signOfPath } from "../validation/risk-signs.js";
import { type ClaimedState, type KeptRepository, keptFolder, treeOfFiles } from "./claimed-state.js";
import { type Copies, inCopy } from "../tests-for/copies.js";
import type { TaskBehaviour } from "./plan-fields.js";

/**
 * Whether a task's proof notices its work. New behaviour, or the mending of a fault: the verify runs a
 * second time in a copy that holds the tests as they are now and the rest as it was at the claim, and
 * there it has to fail. Work that keeps behaviour: the tests from before that reach the changed code
 * pass on the code from the claim and on the work, and the aim is seen apart. The copy is taken out of
 * git under the scratch folder and removed again, as the judgement of failing tests does; the person's
 * files are only read. Where it cannot be tried, the task is proven once only and the record says why.
 */

/** How one part of a task was proven. */
export type Shown =
  /** The proof failed on the code from the claim. */
  | "fails-without"
  /** The code from the claim did not build with the tests of now: the weaker sign. */
  | "fails-without-build"
  /** No second run was asked for, so nothing here says the proof would have noticed. */
  | "not-asked"
  /** It could not be tried a second time. */
  | "once-only"
  /** The tests from before pass on both sides. */
  | "kept"
  /** No test from before reaches the changed code, so a pass says nothing of it. */
  | "kept-unreached";

export interface ProofPart {
  part: "new" | "keeps";
  shown: Shown;
  evidence: string;
}

/** What the close of a task keeps of its proof, for the end of the plan. */
export interface ProofRecord {
  kind: TaskBehaviour["kind"];
  /** The reason given at the close for a kind the plan did not say. */
  saidAtClose?: string;
  parts: ProofPart[];
  /** How the aim of work that keeps behaviour was seen. */
  aim?: "command" | "second reader";
  /** The repositories it compared, each as the tree kept at the claim and the tree at the close. */
  ranOn: string;
}

export type ProofOutcome = { closes: true; record: ProofRecord } | { closes: false; reason: string; notStarted?: boolean };

export interface ProofRequest {
  rootDir: string;
  codebasesDir: string;
  /** The project's folder, where its test map lies. */
  projectDir: string;
  verify: string;
  claimed: ClaimedState | undefined;
  /** The working copies the task's work is in. */
  copies?: Copies;
  behaviour: TaskBehaviour;
  /** The task's posture when it stands above standard, and the files the plan names for it. */
  posture?: "review" | "driver";
  files?: string[];
  saidAtClose?: string;
  scratchDir: string;
}

export interface ProofDeps {
  runJob: JobRunner;
  /** Runs a command line from the root, for the aim of work that keeps behaviour. */
  runCommand: (command: string, cwd: string) => Promise<RunnerResult>;
}

/** Files that belong to the tests: what is under a test folder, and test files by name. */
const TEST_PATH = /(^|\/)(__tests__|__mocks__|tests?|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

const CANNOT_START = "the heavy-job runner could not start for lack of memory, so the proof was not run without the work";

const within = (folder: string, path: string): boolean => {
  const rest = relative(folder, path);
  return rest === "" || (!rest.startsWith("..") && !rest.startsWith("/"));
};

const listOf = (text: string | null): string[] => (text ?? "").split("\0").filter((entry) => entry !== "");

/** The files of a tree, or of a repository's files as git sees them. */
async function filesOfTree(repository: string, tree: string): Promise<string[]> {
  return listOf(await git(repository, ["ls-tree", "-r", "-z", "--name-only", tree]));
}

async function filesNow(repository: string): Promise<string[]> {
  return listOf(await git(repository, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]));
}

/** The repository's files of a kept tree taken out into a folder, with the tests of another source laid over them. */
async function copyOf(repository: string, tree: string, folder: string, tests: { from: "now" } | { from: "tree"; tree: string } | null): Promise<boolean> {
  if (!(await extractWithGit(repository, tree, folder))) return false;
  if (tests === null) return true;
  const own = (await filesOfTree(repository, tree)).filter((path) => TEST_PATH.test(path));
  const wanted = (tests.from === "now" ? await filesNow(repository) : await filesOfTree(repository, tests.tree)).filter((path) => TEST_PATH.test(path));
  for (const path of own.filter((path) => !wanted.includes(path))) await rm(join(folder, path), { force: true });
  for (const path of wanted) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    if (tests.from === "now") {
      await copyFile(join(repository, path), join(folder, path));
      continue;
    }
    const text = await git(repository, ["show", `${tests.tree}:${path}`]);
    if (text !== null) await writeFile(join(folder, path), text);
  }
  return true;
}

/** The map's line for the package a folder lies in, the innermost one. */
function packageOf(map: MapRepository[], codebasesDir: string, folder: string): MapRepository | undefined {
  return map.filter((entry) => within(join(codebasesDir, entry.path), folder)).sort((a, b) => b.path.length - a.path.length)[0];
}

interface Copy {
  folder: string;
  remove: () => Promise<void>;
}

async function makeCopy(request: ProofRequest, repository: string, tree: string, tests: Parameters<typeof copyOf>[3], packageDir: string): Promise<Copy | null> {
  await mkdir(request.scratchDir, { recursive: true });
  const folder = await mkdtemp(join(request.scratchDir, "proof-"));
  const remove = (): Promise<void> => rm(folder, { recursive: true, force: true });
  const isMade = await copyOf(repository, tree, folder, tests).catch(async (error: unknown) => {
    await remove();
    throw error;
  });
  if (!isMade) {
    await remove();
    return null;
  }
  await linkInstalled(repository, folder, [relative(repository, packageDir)]);
  return { folder, remove };
}

/** Builds the copy's package where the map asks for a build; the exit code of the build, or null when none is asked. */
async function buildCopy(deps: ProofDeps, entry: MapRepository | undefined, packageInCopy: string): Promise<number | null> {
  if (entry?.build === undefined) return null;
  return (await deps.runJob(entry.build, packageInCopy, "build")).exitCode;
}

interface Repositories {
  kept: KeptRepository;
  /** The folder the work is in, and the repository's own folder under codebases, which the map names. */
  dir: string;
  home: string;
  now: string;
}

/**
 * Why the proof of new behaviour is run a second time on the code from the claim, or null when it is not
 * asked for: a mended fault, a posture above standard, a sign of a risky boundary among the files, or a
 * project that has it for every task.
 */
export function secondRunAsked(task: { kind: TaskBehaviour["kind"]; posture?: string; files: readonly string[]; map: readonly MapRepository[] }): string | null {
  if (task.kind === "fix") return "it mends a fault";
  if (task.posture === "review" || task.posture === "driver") return `its posture is ${task.posture}`;
  const risky = task.files.find((file) => signOfPath(file) !== null);
  if (risky !== undefined) return `it touches ${risky}`;
  return task.map.some((entry) => entry.secondProof !== undefined) ? "the project's test map asks it of every task" : null;
}

const NOT_ASKED: ProofPart = { part: "new", shown: "not-asked", evidence: "no fault is mended, the posture is not above standard, no file is at a risky boundary and the test map does not ask it" };

/** New behaviour: the verify run in a copy with the tests of now and the rest from the claim, where it has to fail. */
async function secondRun(request: ProofRequest, deps: ProofDeps, changed: Repositories[], map: MapRepository[]): Promise<ProofPart | ProofOutcome> {
  const once = (evidence: string): ProofPart => ({ part: "new", shown: "once-only", evidence });
  if (request.verify.trim() === "") return once("the task has no verify to run again");
  const listed = readCommand(request.verify, request.rootDir).list;
  const target = listed.length === 1 && listed[0].run !== undefined ? heavyRunOf(listed[0].run) : null;
  if (target === null) return once("its verify is not one heavy-run of a command, so it cannot be run in a copy");
  const cwd = resolve(request.rootDir, target.cwd ?? ".");
  const repository = changed.find((entry) => within(entry.dir, cwd));
  if (repository === undefined) return once("the work changed nothing in the repository its verify runs in");

  const atHome = (folder: string): string => join(repository.home, relative(repository.dir, folder));
  const entry = packageOf(map, request.codebasesDir, atHome(cwd));
  const copy = await makeCopy(request, repository.dir, repository.kept.tree, { from: "now" }, cwd);
  if (copy === null) return once(`the files kept at the claim could not be taken out of git in ${repository.kept.path}`);
  try {
    const cwdInCopy = join(copy.folder, relative(repository.dir, cwd));
    const built = await buildCopy(deps, entry, join(copy.folder, relative(repository.home, join(request.codebasesDir, entry?.path ?? repository.kept.path))));
    if (built === EXIT_WAIT_FAILED) return { closes: false, reason: CANNOT_START, notStarted: true };
    if (built !== null && built !== 0) return { part: "new", shown: "fails-without-build", evidence: "the code from the claim does not build with the tests of now, so the proof could not run there: a weaker sign than a failing test" };
    const kind = target.command.some((word) => /jest|vitest|test/.test(word)) ? "test" : "build";
    const ran = await deps.runJob(target.command, cwdInCopy, kind, target.limitMinutes);
    if (ran.exitCode === EXIT_WAIT_FAILED) return { closes: false, reason: CANNOT_START, notStarted: true };
    if (ran.exitCode === EXIT_ENDED && failingTestFiles(ran.output).length === 0) return once("the verify was ended on the code from the claim, which shows nothing");
    if (ran.exitCode === 0) {
      return { closes: false, reason: `the proof does not notice the work: its verify passes on the code from the claim too, in a copy with the tests of now. Make the proof fail without the work, or say the task keeps behaviour` };
    }
    return { part: "new", shown: "fails-without", evidence: `the verify fails on the code from the claim (exit ${ran.exitCode})` };
  } finally {
    await copy.remove();
  }
}

/** Work that keeps behaviour: the tests from before that reach the change pass on the code from the claim and on the work. */
async function keptTests(request: ProofRequest, deps: ProofDeps, changed: Repositories[], map: MapRepository[]): Promise<ProofPart | ProofOutcome> {
  let ran = 0;
  for (const repository of changed) {
    const diff = listOf(await git(repository.dir, ["diff", "--name-status", "--no-renames", "-z", repository.kept.tree, repository.now]));
    const change = { added: [] as string[], changed: [] as string[], removed: [] as string[], basis: "named-files" as const };
    for (let at = 0; at + 1 < diff.length; at += 2) (diff[at] === "D" ? change.removed : diff[at] === "A" ? change.added : change.changed).push(diff[at + 1]);
    const packages = map.filter((entry) => within(repository.home, join(request.codebasesDir, entry.path)));
    const before = new Set(await filesOfTree(repository.dir, repository.kept.tree));
    const testsChanged = [...change.added, ...change.changed, ...change.removed].some((path) => TEST_PATH.test(path));
    for (const entry of packages.length > 0 ? packages : [undefined]) {
      const packageDir = entry === undefined ? repository.dir : join(repository.dir, relative(repository.home, join(request.codebasesDir, entry.path)));
      const picks = await pickTests({ repository: repository.dir, packageDir, change, ...(entry === undefined ? {} : { map: entry }) });
      if (picks.unsupported) continue;
      const fromTop = (test: string): string => relative(repository.dir, join(packageDir, test));
      const tests = picks.whole !== null ? "all" : picks.picks.map((pick) => pick.test).filter((test) => before.has(fromTop(test)));
      if (tests !== "all" && tests.length === 0) continue;
      const sides: [string, Parameters<typeof copyOf>[3]][] = [["the code from the claim", null]];
      // With the tests untouched, the close's own run of them on the work was this run already.
      if (testsChanged) sides.push(["the work", { from: "tree", tree: repository.kept.tree }]);
      for (const [side, overlay] of sides) {
        const copy = await makeCopy(request, repository.dir, side === "the work" ? repository.now : repository.kept.tree, overlay, packageDir);
        if (copy === null) return { part: "keeps", shown: "once-only", evidence: `the files of ${repository.kept.path} could not be taken out of git` };
        try {
          const packageInCopy = join(copy.folder, relative(repository.dir, packageDir));
          const built = await buildCopy(deps, entry, packageInCopy);
          if (built === EXIT_WAIT_FAILED) return { closes: false, reason: CANNOT_START, notStarted: true };
          if (built !== null && built !== 0) return { closes: false, reason: `${side} does not build, so the tests from before could not run on it` };
          const result = await deps.runJob(jestCommand(tests), packageInCopy, "test");
          if (result.exitCode === EXIT_WAIT_FAILED) return { closes: false, reason: CANNOT_START, notStarted: true };
          if (result.exitCode !== 0) return { closes: false, reason: `the tests from before fail on ${side} (exit ${result.exitCode}), so the work does not show that it kept behaviour` };
        } finally {
          await copy.remove();
        }
      }
      ran += tests === "all" ? picks.totalTests : tests.length;
    }
  }
  if (ran === 0) return { part: "keeps", shown: "kept-unreached", evidence: "no test that was there before reaches the changed code, so a pass says nothing of it" };
  return { part: "keeps", shown: "kept", evidence: `${ran} test file(s) from before that reach the changed code pass on the code from the claim and on the work` };
}

const isOutcome = (value: ProofPart | ProofOutcome): value is ProofOutcome => "closes" in value;

/** Whether the task's proof notices its work, or for work that keeps behaviour, that the tests from before hold. */
export async function proveWithout(request: ProofRequest, deps: ProofDeps): Promise<ProofOutcome> {
  try {
    return await prove(request, deps);
  } catch (error) {
    // Where git was not run there is no proof, and none that could be tried once only.
    if (!(error instanceof GitWithheld)) throw error;
    return { closes: false, reason: error.message, notStarted: true };
  }
}

async function prove(request: ProofRequest, deps: ProofDeps): Promise<ProofOutcome> {
  const { kind } = request.behaviour;
  const base = { kind, ...(request.saidAtClose === undefined ? {} : { saidAtClose: request.saidAtClose }) };
  const map = (await readTestMap(request.projectDir).catch(() => null))?.repositories ?? [];
  const isNew = kind === "new" || kind === "fix" || kind === "both";
  const askedOf = (files: readonly string[]): string | null => secondRunAsked({ kind, ...(request.posture === undefined ? {} : { posture: request.posture }), files: [...(request.files ?? []), ...files], map });
  const onceOnly = (evidence: string, ranOn: string): ProofOutcome => {
    if (kind !== "keeps" && kind !== "both" && askedOf([]) === null) return { closes: true, record: { ...base, ranOn, parts: [NOT_ASKED] } };
    return { closes: true, record: { ...base, ranOn, parts: [{ part: kind === "keeps" ? "keeps" : "new", shown: "once-only", evidence }] } };
  };
  if (request.claimed === undefined) return onceOnly("the task was claimed before its state was kept", "");
  if ("once" in request.claimed) return onceOnly(request.claimed.once, "");

  const changed: Repositories[] = [];
  for (const kept of request.claimed.repositories) {
    const home = join(request.codebasesDir, kept.path);
    const dir = keptFolder(request.codebasesDir, kept);
    if (dir !== resolve(inCopy(home, request.copies))) return onceOnly(`the files of ${kept.path} were kept at the claim from another folder than the work is in`, "");
    const now = await treeOfFiles(dir);
    if (now === null) return onceOnly(`the files of ${kept.path} could not be read into git at the close`, "");
    if (now !== kept.tree) changed.push({ kept, dir, home, now });
  }
  const ranOn = changed.map((entry) => `${entry.kept.path}:${entry.kept.tree}:${entry.now}`).join("\n");
  if (changed.length === 0) return onceOnly("the work changed nothing in the project's repositories", ranOn);

  const parts: ProofPart[] = [];
  if (isNew) {
    const touched: string[] = [];
    for (const repository of changed) touched.push(...listOf(await git(repository.dir, ["diff", "--name-only", "--no-renames", "-z", repository.kept.tree, repository.now])));
    const part = askedOf(touched) === null ? NOT_ASKED : await secondRun(request, deps, changed, map);
    if (isOutcome(part)) return part;
    parts.push(part);
  }
  let aim: ProofRecord["aim"];
  if (kind === "keeps" || kind === "both") {
    const part = await keptTests(request, deps, changed, map);
    if (isOutcome(part)) return part;
    parts.push(part);
    const { aimSeen } = request.behaviour;
    if (aimSeen !== undefined && aimSeen !== SECOND_READER) {
      const seen = await deps.runCommand(aimSeen, request.rootDir);
      if (seen.exitCode !== 0) return { closes: false, reason: `the command that shows the aim fails (exit ${seen.exitCode}): ${aimSeen}` };
      aim = "command";
    } else if (aimSeen === SECOND_READER) aim = "second reader";
  }
  return { closes: true, record: { ...base, parts, ...(aim === undefined ? {} : { aim }), ranOn } };
}

/** The line of a close's answer that says how the proof was shown. */
export function describeProof(record: ProofRecord): string {
  const said = (part: ProofPart): string =>
    part.shown === "once-only" ? `proven once only, ${part.evidence}` : part.shown === "not-asked" ? `the second run was not asked for: ${part.evidence}` : part.evidence;
  const parts = record.parts.map((part) => `${part.part === "new" ? "the proof" : "the tests from before"}: ${said(part)}`);
  const aim = record.aim === "second reader" ? "; its aim waits for the second reader" : record.aim === "command" ? "; its aim's command passes" : "";
  return `${parts.join("; ")}${aim}${record.saidAtClose === undefined ? "" : `; said at the close to ${record.kind === "keeps" ? "keep behaviour" : `be of kind ${record.kind}`}: ${record.saidAtClose}`}.`;
}

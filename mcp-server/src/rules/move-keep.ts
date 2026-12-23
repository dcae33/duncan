import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { git } from "../benchmark/run-dir.js";
import { commitPaths, refuseUnsafeRepository } from "../memory/compact.js";
import type { LoadedInstance } from "../workspaces/instance.js";
import type { RulesPlaces } from "./load.js";
import { changesOf, isRecordFile, MoveFault, readOrNone, textMark, underwayMove, UNDERWAY_FILE, type FileChange, type Underway } from "./move-changes.js";
import { backMessage, keepMessage, ruleOf, SNAPSHOT_MESSAGE, type MoveBack, type MoveGroup } from "./move-group.js";
import { allOf, backReport, keptGroups, keptReport, OLDER_ENGINE, reportFile, type InForce, type KeptGroup } from "./move-report.js";
import { inForceIn, moveGroupOf, uncommittedIn, workspaceOf } from "./move.js";
import { noteFault } from "./move-note.js";
import { sheetMadeAgain } from "./sheet.js";

/**
 * The keeping of one group of a move, and its taking back: every file written and committed, or none.
 * What is about to change is noted down first with both versions of each file, so that a keeping that
 * stopped halfway is undone by the next one before it begins; and the records come before the old
 * places go, so that at no moment a rule is without both.
 */

/** Whether a kept rule went from where it stood: into records, since another says the same, or with nothing in its place. */
const leftItsPlace = (rule: KeptGroup["rules"][number]): boolean => rule.records.length > 0 || rule["held-by"] !== undefined || rule["let-go"] !== undefined;

/** For this long a keeping that was begun is taken to be running still. */
const RUNS_FOR_MS = 60_000;

export interface MovePlaces extends RulesPlaces {
  instance: LoadedInstance;
}

export interface MoveKept {
  workspace: string;
  group: string;
  /** How many rules hold in the workspace, by what holds them. */
  before: InForce & { all: number };
  after: InForce & { all: number };
  /** From the workspace's folder. */
  report: string;
  commit: string;
  sheet: string;
  holds: string;
  /** The way back, for a group that was kept. */
  takeBack?: string;
  olderEngine: string;
  /** Set when a move that had stopped halfway was put back first. */
  putBack?: string;
}

const putBackFirst = (group: string | undefined): Pick<MoveKept, "putBack"> => (group === undefined ? {} : { putBack: `A move of the group ${group} had stopped halfway: its files were put back as they were before this one began.` });

function writeWhole(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, text);
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

const put = (path: string, text: string | undefined): void => (text === undefined ? rmSync(path, { force: true }) : writeWhole(path, text));

/** What a file held in a commit, or undefined where it was not there. */
const textAt = (folder: string, commit: string, file: string): Promise<string | undefined> => git(folder, ["show", `${commit}:./${file}`]).catch(() => undefined);

/** Whether a move got as far as its commit: its report stands there as it wrote it. A note that does not say what the report holds proves nothing. */
async function isCommitted(folder: string, { report, changes }: Pick<Underway, "report" | "changes">): Promise<boolean> {
  const written = changes.find(({ file }) => file === report)?.now;
  return written !== undefined && (await textAt(folder, "HEAD", report)) === written;
}

/** Put every file back as it was, the old places before the records go; one that another hand changed meanwhile stops it before any is touched. */
async function undo(folder: string, changes: FileChange[]): Promise<void> {
  const standing = [...changes].reverse().map((change) => ({ ...change, is: readOrNone(join(folder, change.file)) }));
  const other = standing.find(({ is, was, now }) => is !== was && is !== now);
  if (other !== undefined) throw new MoveFault(`A move of rules stopped halfway, and ${other.file} was changed since, so nothing is put back. Give the file the text it had before, which stands in ${UNDERWAY_FILE}, and run the command again.`);
  for (const { file, is, was } of standing) if (is !== was) put(join(folder, file), was);
  // Only the index: every one of these files was committed before the change began.
  await git(folder, ["reset", "-q", "HEAD", "--", ...changes.map(({ file }) => file)]).catch(() => undefined);
}

/** Undo what a keeping that stopped halfway left; one that had committed left nothing. Answers the group that was put back, if any. */
async function finishStopped(places: MovePlaces, now: Date): Promise<string | undefined> {
  const underway = underwayMove(places.rootDir, now);
  if (underway === undefined) return undefined;
  if (now.getTime() - Date.parse(underway.startedAt) < RUNS_FOR_MS) throw new MoveFault(`Another move, of the group ${underway.group}, was begun less than a minute ago and may still be running: nothing was written. Try again in a minute.`);
  const mounted = places.instance.workspaces.find(({ name }) => name === underway.workspace);
  const isWhole = mounted !== undefined && (await isCommitted(mounted.personalDir, underway));
  if (!isWhole) {
    // The note may have been written by another hand than the move's: nothing is put back that HEAD does not hold.
    const fault = await noteFault(underway, places.instance);
    if (fault !== undefined) throw fault;
    await undo(workspaceOf(underway.workspace, places.instance).personalDir, underway.changes);
  }
  rmSync(join(places.rootDir, UNDERWAY_FILE), { force: true });
  sheetMadeAgain(places);
  return isWhole ? undefined : underway.group;
}

interface Work {
  workspace: string;
  group: string;
  message: string;
  report: string;
  changes: FileChange[];
  before: InForce;
  after: InForce;
}

/** Write the changes and commit them alone, or leave every file as it was. */
async function carryOut({ workspace, group, message, report, changes, before, after }: Work, places: MovePlaces, now: Date): Promise<Omit<MoveKept, "holds" | "takeBack">> {
  const folder = workspaceOf(workspace, places.instance).personalDir;
  const note: Underway = { workspace, group, startedAt: now.toISOString(), report, changes };
  writeWhole(join(places.rootDir, UNDERWAY_FILE), `${JSON.stringify(note)}\n`);
  try {
    for (const { file, now: text } of changes) put(join(folder, file), text);
    const counted = inForceIn(workspace, places);
    if (!isDeepStrictEqual(counted, after)) throw new MoveFault(`After the change ${allOf(counted)} rules would hold in ${workspace} where ${allOf(after)} should, or at other levels: nothing was kept.`);
    await commitPaths(folder, changes.map(({ file }) => file), message);
  } catch (error) {
    if (!(await isCommitted(folder, note))) {
      await undo(folder, changes);
      rmSync(join(places.rootDir, UNDERWAY_FILE), { force: true });
      throw error instanceof MoveFault ? error : new MoveFault(`Nothing was kept, and every file is as it was: ${(error as Error).message}`);
    }
  }
  rmSync(join(places.rootDir, UNDERWAY_FILE), { force: true });
  return {
    workspace,
    group,
    before: { ...before, all: allOf(before) },
    after: { ...after, all: allOf(after) },
    report,
    commit: (await git(folder, ["rev-parse", "HEAD"])).trim(),
    sheet: sheetMadeAgain(places),
    olderEngine: OLDER_ENGINE,
  };
}

/** Commit what the person changed in the memory and the conventions, by itself; refused when the question did not speak of it. */
async function snapshot(folder: string, said: MoveGroup["uncommitted"]): Promise<void> {
  const parts = await uncommittedIn(folder);
  const unsaid = parts.filter((part) => !said.includes(part));
  if (unsaid.length > 0) throw new MoveFault(`${unsaid.join(" and ")} changed since the group was saved: ${SAVE_AGAIN}`);
  if (parts.length > 0) await commitPaths(folder, parts, SNAPSHOT_MESSAGE);
}

const SAVE_AGAIN = "save it again and show the person its new text. Nothing was written.";

function refuseChanged(folder: string, files: MoveGroup["files"]): void {
  for (const { file, mark } of files) {
    const text = readOrNone(join(folder, file));
    if (text === undefined || textMark(text) !== mark) throw new MoveFault(`${file} ${text === undefined ? "is gone" : "changed"} since the group was saved: ${SAVE_AGAIN}`);
  }
}

const dayOf = (now: Date): string => now.toISOString().slice(0, 10);

/** Keep a saved group: its records written, its rules taken from their old places, a report, and one commit. */
export async function keepMoveGroup(input: MoveGroup, places: MovePlaces, now = new Date()): Promise<MoveKept> {
  const undone = await finishStopped(places, now);
  const { workspace, group, plan } = input;
  const folder = workspaceOf(workspace, places.instance).personalDir;
  const already = keptGroups(folder).find((kept) => kept.group === group);
  if (already !== undefined) throw new MoveFault(`The group ${group} was kept already, on ${already.day}; its report is ${already.report}. Nothing is kept twice.`);
  refuseChanged(folder, input.files);
  const text = readOrNone(plan);
  if (text === undefined || textMark(text) !== input.planMark) throw new MoveFault(`The plan of the move ${text === undefined ? "is gone" : "changed"} since the group was saved: ${SAVE_AGAIN}`);
  const asItIs = await moveGroupOf(plan, group, places.instance, places);
  if (JSON.stringify(asItIs.rules) !== JSON.stringify(input.rules)) throw new MoveFault(`What the group ${group} would do changed since it was saved: ${SAVE_AGAIN}`);
  await snapshot(folder, input.uncommitted);

  const changes = changesOf(input.rules, folder);
  const day = dayOf(now);
  const report = reportFile(folder, day, group);
  const before = inForceIn(workspace, places);
  const after = { ...before };
  for (const { origin, stays, records = [] } of input.rules) {
    if (stays === undefined && origin !== "statement") after[origin === "core" ? "core" : "reminders"] -= 1;
    for (const record of records) after[ruleOf(record).level] += 1;
  }
  changes.push({ file: report, was: undefined, now: keptReport(input, changes.map(({ file }) => file), day, before, after) });
  return {
    ...(await carryOut({ workspace, group, message: keepMessage(group), report, changes, before, after }, places, now)),
    holds: "From the next step on. This session read its sheet at its start, so act on the group's lines as they stand in its text.",
    takeBack: `./duncan rules-move-back '${JSON.stringify({ workspace, group })}'`,
    ...putBackFirst(undone),
  };
}

/** The files of a kept group as they are and as they were before it; refused, naming the file, when one changed since. */
async function changesBack(folder: string, kept: KeptGroup): Promise<FileChange[]> {
  const commit = (await git(folder, ["log", "-1", "--format=%H", "--diff-filter=A", "--", kept.report])).trim();
  if (commit === "") throw new MoveFault(`The report ${kept.report} was never committed, so what stood before the group ${kept.group} is not known.`);
  const others = keptGroups(folder).filter(({ report }) => report !== kept.report);
  const names = kept.rules.flatMap(({ records }) => records);
  const holding = others.find(({ rules }) => rules.some((rule) => rule["held-by"]?.some((name) => names.includes(name))));
  if (holding !== undefined) throw new MoveFault(`A rule of the group ${holding.group} went because a rule of ${kept.group} says the same: take ${holding.group} back first.`);
  const changes: FileChange[] = [];
  for (const file of kept.files) {
    const [was, then, now] = [readOrNone(join(folder, file)), await textAt(folder, commit, file), isRecordFile(file) ? undefined : await textAt(folder, `${commit}^`, file)];
    if (was !== then) {
      const later = others.filter((other) => other.files.includes(file)).map(({ group }) => group);
      throw new MoveFault(`${file} ${was === undefined ? "is gone" : "was changed"} since the group ${kept.group} was kept, so it is not taken back and nothing was written.${later.length === 0 ? "" : ` Kept groups that changed it too: ${later.join(", ")}. Take back first the one kept last.`}`);
    }
    if (now === undefined && !isRecordFile(file)) throw new MoveFault(`What ${file} held before the group ${kept.group} was kept cannot be read from the repository, so nothing was written.`);
    changes.push({ file, was, now });
  }
  // The files of before come first, so that the records go only when their rules stand again.
  return changes.sort((first, second) => Number(first.now === undefined) - Number(second.now === undefined));
}

/** The group a taking back speaks of: kept in this workspace, or in the one place that holds it. */
export function keptGroupNamed(group: string, workspace: string | undefined, instance: LoadedInstance): { workspace: string; folder: string; kept: KeptGroup } {
  const searched = workspace === undefined ? instance.workspaces : [workspaceOf(workspace, instance)];
  const found = searched.flatMap(({ name, personalDir }) => keptGroups(personalDir).filter((kept) => kept.group === group).map((kept) => ({ workspace: name, folder: personalDir, kept })));
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new MoveFault(`${found.map((each) => each.workspace).join(" and ")} each have a kept group ${group}: name the workspace.`);
  throw new MoveFault(`No group ${group} is kept${workspace === undefined ? "" : ` in ${workspace}`}: ${searched.flatMap(({ personalDir }) => keptGroups(personalDir).map((kept) => kept.group)).join(", ") || "none"} can be taken back.`);
}

/** A kept group with all that its taking back does, for the person's yes. */
export async function moveBackOf(group: string, workspace: string | undefined, places: MovePlaces): Promise<MoveBack> {
  const stopped = underwayMove(places.rootDir);
  if (stopped !== undefined && stopped.group === group && (workspace ?? stopped.workspace) === stopped.workspace && !(await isCommitted(workspaceOf(stopped.workspace, places.instance).personalDir, stopped))) return { workspace: stopped.workspace, group, stopped: true, rules: [], files: [], uncommitted: [] };
  const { workspace: name, folder, kept } = keptGroupNamed(group, workspace, places.instance);
  await refuseUnsafeRepository(folder);
  const changes = await changesBack(folder, kept);
  return {
    workspace: name,
    group,
    report: kept.report,
    day: kept.day,
    rules: kept.rules.map((rule) => ({ line: rule.line, stood: rule.stood, records: rule.records, stayed: !leftItsPlace(rule) })),
    files: changes.flatMap(({ file, was }) => (was === undefined ? [] : [{ file, mark: textMark(was) }])),
    uncommitted: await uncommittedIn(folder),
  };
}

/** Take a kept group back: its files as they were before it, its records gone, a report, and one commit. */
export async function takeMoveBack(input: MoveBack, places: MovePlaces, now = new Date()): Promise<MoveKept | { workspace: string; group: string; putBack: string }> {
  const { workspace, group } = input;
  const undone = await finishStopped(places, now);
  if (input.stopped === true) {
    if (undone !== group) throw new MoveFault(`No move of the group ${group} stopped halfway here any more.`);
    return { workspace, group, putBack: "Every file is again as it was before the move that stopped halfway, and nothing was committed." };
  }
  const { folder, kept } = keptGroupNamed(group, workspace, places.instance);
  if (kept.report !== input.report) throw new MoveFault(`The group ${group} was kept again since: ${SAVE_AGAIN}`);
  refuseChanged(folder, input.files);
  const changes = await changesBack(folder, kept);
  await snapshot(folder, input.uncommitted);

  const day = dayOf(now);
  const report = reportFile(folder, day, `${group}-taken-back`);
  const before = inForceIn(workspace, places);
  const after = { ...before };
  for (const { was, now: again } of changes) if (again === undefined && was !== undefined) after[ruleOf(was).level] -= 1;
  for (const rule of kept.rules) if (rule.origin !== "statement" && leftItsPlace(rule)) after[rule.origin === "core" ? "core" : "reminders"] += 1;
  changes.push({ file: report, was: undefined, now: backReport(workspace, kept, day, before, after) });
  return {
    ...(await carryOut({ workspace, group, message: backMessage(group), report, changes, before, after }, places, now)),
    holds: "From the next step on, as before the group was kept. This session read its sheet at its start.",
    ...putBackFirst(undone),
  };
}

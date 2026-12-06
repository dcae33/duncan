import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ACTIVITY_EVENTS_PATH, readActivityEvents, type ActivityEvent } from "./store.js";
import {
  DEFAULT_IDLE_GAP_MINUTES,
  TURN_MARKER_KINDS,
  sessionize,
  waitingIntervals,
  waitingWithinWindows,
  type ActivityWindow,
} from "./derive.js";
import { ProjectConflictError, foldersToWalk, type WorkspaceFolder } from "../workspaces/resolve.js";

/**
 * A month's effort, split per project the way the operator reports it to their lead.
 *
 * The report the operator sends is not a timesheet: it states the month's working days once and
 * splits them across projects so they sum back to that total. What the tools can measure is
 * attended time per project — sessionized activity with quiet waits removed — and that measure is
 * an undercount by construction (work away from the tools is invisible). So the split is a
 * PROPORTION of measured time applied to the calendar's working days, every figure carries its
 * basis, and the operator adjusts the numbers before sending. The model never does this arithmetic;
 * it reads the result.
 *
 * Meetings and other unmeasured work enter only as explicit additions the operator names — the
 * case-by-case rule they chose over any automation.
 */

export interface ManualAddition {
  readonly project: string;
  readonly hours: number;
  readonly reason: string;
}

export interface EffortMonthOptions {
  readonly rootDir: string;
  readonly projectsDir: string;
  /**
   * Workspace mode: the mounted workspaces. The month is split across the projects of all of them
   * (one split, so it cannot be run per workspace and merged), and each project is tagged with its
   * workspace. Absent means legacy mode: the one projects folder above, no tags.
   */
  readonly workspaces?: readonly WorkspaceFolder[];
  /** `YYYY-MM`. */
  readonly month: string;
  /** `YYYY-MM-DD` dates; only weekdays inside the month reduce the working days. */
  readonly holidays?: readonly string[];
  /** Hours a working day stands for when converting additions; the split itself is proportional. */
  readonly hoursPerDay?: number;
  readonly additions?: readonly ManualAddition[];
  readonly idleGapMinutes?: number;
}

export interface ShippedMilestone {
  readonly milestone: string;
  readonly completed: string;
  readonly outcome: string;
}

export interface ProjectEffort {
  readonly project: string;
  /** The workspace holding the project. Workspace mode only. */
  readonly workspace?: string;
  readonly attendedHours: number;
  readonly manualHours: number;
  readonly totalHours: number;
  readonly days: number;
  readonly shipped: ShippedMilestone[];
  readonly active: string[];
  readonly additions: ManualAddition[];
}

export interface EffortMonthReport {
  readonly month: string;
  readonly weekdays: number;
  readonly holidays: string[];
  readonly workingDays: number;
  readonly hoursPerDay: number;
  readonly projects: ProjectEffort[];
  /** Projects present in the projects directory with no measured or added hours. Listed, never dropped. */
  readonly unmeasured: string[];
  readonly basis: {
    readonly events: number;
    readonly windows: number;
    readonly waitingRemovedHours: number;
    readonly idleGapMinutes: number;
    readonly split: string;
    readonly caveat: string;
  };
}

const MS_PER_HOUR = 3_600_000;

function monthBounds(month: string): { start: string; end: string; year: number; monthIndex: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) throw new Error(`month must be YYYY-MM, got ${JSON.stringify(month)}`);
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) throw new Error(`month must be YYYY-MM with a real month, got ${month}`);
  const start = new Date(Date.UTC(year, monthIndex, 1)).toISOString();
  const end = new Date(Date.UTC(year, monthIndex + 1, 1)).toISOString();
  return { start, end, year, monthIndex };
}

/** Monday to Friday, counted in UTC — the calendar is a convention, not a timezone problem. */
function weekdaysOf(year: number, monthIndex: number): Set<string> {
  const days = new Set<string>();
  for (let day = 1; day <= 31; day++) {
    const date = new Date(Date.UTC(year, monthIndex, day));
    if (date.getUTCMonth() !== monthIndex) break;
    const weekday = date.getUTCDay();
    if (weekday >= 1 && weekday <= 5) days.add(date.toISOString().slice(0, 10));
  }
  return days;
}

const hours = (ms: number): number => Math.round((ms / MS_PER_HOUR) * 100) / 100;

/**
 * Split the working days across projects in proportion to their hours, in half days, summing back
 * to the total exactly. Rounding drift is settled by the largest remainder, half a day at a time;
 * a tie goes to the smaller share, where half a day matters least to the story, then by name — so
 * the same month yields the same split every time.
 */
export function splitDays(
  workingDays: number,
  weights: ReadonlyMap<string, number>,
): Map<string, number> {
  const total = [...weights.values()].reduce((sum, value) => sum + value, 0);
  const split = new Map<string, number>();
  if (total <= 0 || workingDays <= 0) {
    for (const project of weights.keys()) split.set(project, 0);
    return split;
  }

  const raw = new Map<string, number>();
  for (const [project, weight] of weights) raw.set(project, (weight / total) * workingDays);
  for (const [project, value] of raw) split.set(project, Math.round(value * 2) / 2);

  const names = [...weights.keys()].sort();
  let drift = Math.round((workingDays - [...split.values()].reduce((sum, value) => sum + value, 0)) * 2) / 2;
  while (drift !== 0) {
    const step = drift > 0 ? 0.5 : -0.5;
    // Add to the project rounded down the most; take from the one rounded up the most.
    const pick = names
      .map((project) => ({
        project,
        weight: weights.get(project) ?? 0,
        remainder: (raw.get(project) ?? 0) - (split.get(project) ?? 0),
      }))
      .sort(
        (a, b) =>
          (step > 0 ? b.remainder - a.remainder : a.remainder - b.remainder) ||
          a.weight - b.weight ||
          (a.project < b.project ? -1 : 1),
      )[0];
    split.set(pick.project, (split.get(pick.project) ?? 0) + step);
    drift = Math.round((drift - step) * 2) / 2;
  }
  return split;
}

async function projectNames(projectsDir: string): Promise<string[]> {
  const entries = await readdir(projectsDir, { withFileTypes: true });
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      await readFile(join(projectsDir, entry.name, "project.md"), "utf-8");
      names.push(entry.name);
    } catch {
      // Not a project.
    }
  }
  return names.sort();
}

/** Every project of every folder to walk with the folder it sits in. A name two workspaces hold is a conflict. */
async function projectFolders(options: EffortMonthOptions): Promise<Map<string, { projectsDir: string; workspace?: string }>> {
  const found = new Map<string, { projectsDir: string; workspace?: string }>();
  for (const folder of foldersToWalk(options.projectsDir, options.workspaces)) {
    // Legacy mode keeps its strictness (a missing folder fails the report); a workspace may have no projects folder yet.
    const names = folder.workspace === undefined ? await projectNames(folder.projectsDir) : await projectNames(folder.projectsDir).catch(() => [] as string[]);
    for (const name of names) {
      const existing = found.get(name);
      if (existing) throw new ProjectConflictError(name, [existing.workspace ?? "main", folder.workspace ?? "main"]);
      found.set(name, folder);
    }
  }
  return found;
}

export async function effortMonth(options: EffortMonthOptions): Promise<EffortMonthReport> {
  const { start, end, year, monthIndex } = monthBounds(options.month);
  const hoursPerDay = options.hoursPerDay ?? 8;
  const idleGapMinutes = options.idleGapMinutes ?? DEFAULT_IDLE_GAP_MINUTES;

  const weekdays = weekdaysOf(year, monthIndex);
  const holidays = [...new Set(options.holidays ?? [])].filter((day) => weekdays.has(day)).sort();
  const workingDays = weekdays.size - holidays.length;

  const { events } = await readActivityEvents(join(options.rootDir, ACTIVITY_EVENTS_PATH));
  const inMonth = events.filter((event) => event.ts >= start && event.ts < end);
  const work = inMonth.filter((event) => !TURN_MARKER_KINDS.has(event.kind));
  const windows = sessionize(work, { idleGapMinutes });
  const waits = waitingIntervals(inMonth.filter((event) => TURN_MARKER_KINDS.has(event.kind)));

  const attendedMs = new Map<string, number>();
  let waitingRemovedMs = 0;
  const byProject = new Map<string, ActivityWindow[]>();
  for (const window of windows) {
    const list = byProject.get(window.project) ?? [];
    list.push(window);
    byProject.set(window.project, list);
  }
  for (const [project, projectWindows] of byProject) {
    const active = projectWindows.reduce((sum, window) => sum + window.durationMs, 0);
    const covered = waitingWithinWindows(projectWindows, waits, inMonth);
    waitingRemovedMs += covered;
    attendedMs.set(project, Math.max(0, active - covered));
  }

  const folders = await projectFolders(options);
  const names = [...folders.keys()].sort();
  const additions = options.additions ?? [];
  const manualHours = new Map<string, number>();
  for (const addition of additions) {
    manualHours.set(addition.project, (manualHours.get(addition.project) ?? 0) + addition.hours);
  }

  const considered = new Set<string>([...names, ...attendedMs.keys(), ...manualHours.keys()]);
  const weights = new Map<string, number>();
  for (const project of considered) {
    const total = hours(attendedMs.get(project) ?? 0) + (manualHours.get(project) ?? 0);
    if (total > 0) weights.set(project, total);
  }
  const days = splitDays(workingDays, weights);

  const { readOrInitLedger } = await import("../utils/history.js");
  const { listMilestones } = await import("../tools/list-milestones.js");

  const projects: ProjectEffort[] = [];
  const unmeasured: string[] = [];
  for (const project of [...considered].sort()) {
    const attended = hours(attendedMs.get(project) ?? 0);
    const manual = manualHours.get(project) ?? 0;
    const total = Math.round((attended + manual) * 100) / 100;
    if (total <= 0) {
      unmeasured.push(project);
      continue;
    }

    let shipped: ShippedMilestone[] = [];
    let active: string[] = [];
    const folder = folders.get(project);
    if (folder !== undefined) {
      try {
        const ledger = await readOrInitLedger(project, folder.projectsDir);
        shipped = ledger.milestones
          .filter((entry) => {
            const completed = String(entry.completed ?? "");
            return completed >= start.slice(0, 10) && completed < end.slice(0, 10);
          })
          .map((entry) => ({
            milestone: entry.name,
            completed: String(entry.completed),
            outcome: entry.outcome ?? "completed",
          }))
          .sort((a, b) => (a.completed < b.completed ? -1 : a.completed > b.completed ? 1 : a.milestone < b.milestone ? -1 : 1));
      } catch {
        // A project without a readable ledger simply shipped nothing the tools can name.
      }
      try {
        active = (await listMilestones(project, folder.workspace === undefined ? { projectsDir: folder.projectsDir } : { projectsDir: folder.projectsDir, rootDir: options.rootDir })).active.sort();
      } catch {
        // Same posture: unreadable state is an empty list, never a failed report.
      }
    }

    projects.push({
      project,
      ...(folder?.workspace === undefined ? {} : { workspace: folder.workspace }),
      attendedHours: attended,
      manualHours: manual,
      totalHours: total,
      days: days.get(project) ?? 0,
      shipped,
      active,
      additions: additions.filter((addition) => addition.project === project),
    });
  }
  projects.sort((a, b) => b.days - a.days || b.totalHours - a.totalHours || (a.project < b.project ? -1 : 1));

  return {
    month: options.month,
    weekdays: weekdays.size,
    holidays,
    workingDays,
    hoursPerDay,
    projects,
    unmeasured,
    basis: {
      events: inMonth.length,
      windows: windows.length,
      waitingRemovedHours: hours(waitingRemovedMs),
      idleGapMinutes,
      split:
        "Working days allocated in proportion to each project's hours (attended time with quiet waits removed, plus named additions), in half days, summing to the working days exactly.",
      caveat:
        "Measured time undercounts by construction: work away from the tools is invisible unless added by name. Adjust the days before sending.",
    },
  };
}

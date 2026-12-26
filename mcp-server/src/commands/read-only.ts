import { existsSync } from "node:fs";
import { join } from "node:path";
import { CommandError } from "./core.js";
import { ProjectConflictError, isProjectNameRefusal, projectAmong, projectNotFound, type WorkspaceFolder } from "../workspaces/resolve.js";
import type { SkillNote } from "../find/passages.js";
import type { DetectResult, Violation } from "../validation/invariants.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * The read-only command cores — the answering half of the CLI's read commands, as callable functions.
 *
 * They exist for the same reason `core.ts` exists: a second surface needed to run a command, and the
 * alternative to a shared core is a copy. Here the second surface is the eval runner, and a copy would
 * be worse than usual — an eval that exercises a reimplementation of `activity` reports on the
 * reimplementation, so the row goes green while the command a session actually runs has regressed.
 * The CLI handlers above these are now thin: parse, call, print.
 *
 * Read-only is a property of this list, not a promise about it. `validate` was kept out for exactly
 * that reason: its own comments called detect mode read-only while it recorded violation telemetry on
 * every run, and a "read-only" surface that mutates the telemetry DB each time an eval sweeps the
 * corpus would skew the very metric it writes. It joins now because the two halves came apart — the
 * core below runs detection and returns its findings, and the write stayed in the CLI command where a
 * reader can see it. The rule for admission is unchanged: what the code does, not what the help says.
 *
 * Nothing here spawns a process. The eval runner reaches these through an in-process import, which is
 * what lets `src/evals` stay free of `child_process` while still running the command's own path.
 *
 * Nothing here reads the repo config either. The paths arrive as a `RepoContext` the caller supplies,
 * so a core can be run against a temp root — the config module is unloadable under the test
 * transform, and a command whose behaviour cannot be tested is a command whose eval rows are the only
 * thing standing between it and a silent regression.
 */

/** Where a core reads from. Supplied by the caller — the CLI hands it the detected repo config. */
export interface RepoContext {
  /** Repo root; the personal stores (activity log, memory index) hang off it. */
  readonly rootDir: string;
  /**
   * The active domain's projects directory, for the cores that need the known project slugs. Optional:
   * absent means no slugs are known, which recall already has a rule for — over-include on ambiguity.
   */
  readonly projectsDir?: string;
  /**
   * The mounted workspaces and their projects folders, in instance order. Present only in workspace
   * mode; absent means legacy mode, where `projectsDir` is the one folder and nothing is tagged.
   * With it, a project is read from the workspace that holds it and enumerations cover all of them.
   */
  readonly workspaces?: readonly WorkspaceFolder[];
  /** The eval folders a fixture is looked up in, first to last. Absent means the corpus home under the root. */
  readonly evalsDirs?: readonly string[];
  /** The skills in force, for the core that searches them by name and description. */
  readonly skills?: () => Promise<readonly SkillNote[]>;
  /** The engine's folder, for the core that searches its rules and guides. */
  readonly engineDir?: string;
}

/** A read-only command's core: given its args, what the CLI would print. */
export interface ReadOnlyCommand {
  readonly name: string;
  /**
   * The answer. An object is what `succeed` serialises; a string is what the command logs directly.
   * Returning the CLI's own payload rather than a rendering of it keeps the two surfaces byte-equal.
   */
  run(repo: RepoContext, args: Record<string, unknown>): Promise<unknown>;
}

/**
 * The projects directory this core reads from, or a refusal naming what is missing.
 *
 * Demanded rather than defaulted. The fallback available would be the repo config, and a core that
 * silently reads a different projects tree than the caller handed it is the failure this whole module
 * is shaped to prevent — an eval row would report on the operator's live projects while claiming to
 * report on the root under test.
 */
function requireProjectsDir(repo: RepoContext): string {
  if (typeof repo.projectsDir !== "string" || repo.projectsDir === "") {
    throw new CommandError(
      "this core reads a project's artifacts, so it needs the projects directory in its repo context",
    );
  }
  return repo.projectsDir;
}

/** Where a named project lives; one no workspace holds gets the context's own folder, so that the caller refuses it. */
function holderOf(repo: RepoContext, asked: string): { project: string; projectsDir: string; workspace?: string; isFound: boolean } {
  const inWorkspaces = (repo.workspaces?.length ?? 0) > 0;
  try {
    const { project, holders } = projectAmong(asked, inWorkspaces ? "" : requireProjectsDir(repo), repo.workspaces);
    if (holders.length > 1) throw new ProjectConflictError(project, holders.map((folder) => folder.workspace ?? "main"));
    return holders.length === 1 ? { project, ...holders[0], isFound: true } : { project, projectsDir: requireProjectsDir(repo), isFound: false };
  } catch (error) {
    if (isProjectNameRefusal(error)) throw new CommandError(error.message);
    throw error;
  }
}

const notFoundIn = (repo: RepoContext, project: string): string => projectNotFound(project, repo.workspaces?.length ? repo.workspaces : [{ projectsDir: requireProjectsDir(repo) }]);

function requireProject(args: Record<string, unknown>): string {
  const project = args.project;
  if (typeof project !== "string" || project === "") {
    throw new CommandError("Missing required: project");
  }
  return project;
}

/**
 * Labeled effort figures over the activity log.
 *
 * Every figure carries the basis it came from, including when the basis is nothing: an empty log
 * reports zero events and zero hours rather than an absent section, because a missing number and a
 * measured zero read alike to anything downstream and only one of them is honest.
 */
const activity: ReadOnlyCommand = {
  name: "activity",
  async run(repo, args) {
    const project = requireProject(args);

    const { join } = await import("node:path");
    const { readActivityEvents, ACTIVITY_EVENTS_PATH, ACTIVITY_KINDS } = await import("../activity/store.js");
    const {
      sessionize,
      elapsedByTask,
      waitingIntervals,
      waitingWithinWindows,
      TURN_MARKER_KINDS,
      DEFAULT_IDLE_GAP_MINUTES,
    } = await import("../activity/derive.js");
    const { applyCorrections } = await import("../activity/corrections.js");

    const idleGapMinutes = typeof args.idleGapMinutes === "number" ? args.idleGapMinutes : DEFAULT_IDLE_GAP_MINUTES;
    const milestone = args.milestone as string | undefined;
    const task = args.task as string | undefined;
    const since = args.since as string | undefined;
    const until = args.until as string | undefined;

    const { events, skipped } = await readActivityEvents(join(repo.rootDir, ACTIVITY_EVENTS_PATH));

    const inRange = (ts: string): boolean =>
      (since === undefined || ts >= since) && (until === undefined || ts <= until);

    // Anchor-scoped events drive windows and elapsed; correction events for the
    // same project are always retained so a scoped query still respects them.
    const scoped = events.filter(
      (event) =>
        event.project === project &&
        inRange(event.ts) &&
        (milestone === undefined || event.milestone === milestone) &&
        (task === undefined || event.task === task),
    );
    const corrections = events.filter(
      (event) => event.kind === ACTIVITY_KINDS.correction && event.project === project && inRange(event.ts),
    );

    const windows = sessionize(scoped, { idleGapMinutes });
    const { active, applied } = applyCorrections(windows, [...scoped, ...corrections]);
    const elapsed = elapsedByTask(scoped);

    // The waiting clock. Markers carry no project, so they are read from the whole log — clipped
    // to the asked range only — while dead time is judged against the SCOPED windows and every
    // workflow event in range, whoever it belongs to: a wait with anything running inside it
    // subtracts nothing.
    const markers = events.filter((event) => TURN_MARKER_KINDS.has(event.kind) && inRange(event.ts));
    const waits = waitingIntervals(markers);
    const inRangeEvents = events.filter((event) => inRange(event.ts));
    const waitingMs = waits.reduce((total, interval) => total + interval.durationMs, 0);
    const coveredMs = waitingWithinWindows(windows, waits, inRangeEvents);
    const hours = (msTotal: number): number => Math.round((msTotal / 3_600_000) * 100) / 100;
    const attendedMs = Math.max(0, active.totalMs - coveredMs);

    // Honest labeling: every figure carries the basis it was derived from, and
    // what the two clocks do and don't measure.
    return {
      project,
      scope: { milestone: milestone ?? null, task: task ?? null, since: since ?? null, until: until ?? null },
      basis: {
        events: scoped.length,
        windows: windows.length,
        idleGapMinutes,
        corrections: applied.length,
        malformedSkipped: skipped,
      },
      active: {
        totalMs: active.totalMs,
        totalHours: hours(active.totalMs),
        byProject: active.byProject,
        byMilestone: active.byMilestone,
        byTask: active.byTask,
      },
      waiting: {
        markers: markers.length,
        intervals: waits.length,
        totalMs: waitingMs,
        totalHours: hours(waitingMs),
        withinWindowsMs: coveredMs,
        withinWindowsHours: hours(coveredMs),
      },
      attended: {
        totalMs: attendedMs,
        totalHours: hours(attendedMs),
      },
      elapsed: elapsed.map((entry) => ({
        task: entry.task,
        milestone: entry.milestone ?? null,
        claimedTs: entry.claimedTs ?? null,
        doneTs: entry.doneTs ?? null,
        elapsedMs: entry.elapsedMs ?? null,
      })),
      labels: {
        active: "Summed activity-window durations (the effort number); idle gaps and stale sessions contribute nothing.",
        elapsed: "First claim to done per task (when it landed, not effort).",
        waiting: "Closed agent-quiet-to-operator-action spans from the turn markers; withinWindows is the part that fell inside the scoped windows with nothing running.",
        attended: "Active minus the waiting that fell inside windows — the effort number with waiting-on-operator taken out.",
        caveat: "Invisible work (meetings, thinking away from the tools) is out of scope, not silently absorbed.",
      },
    };
  },
};

/** The per-milestone decision timeline and its three clocks, derived live from the same log. */
const timeline: ReadOnlyCommand = {
  name: "timeline",
  async run(repo, args) {
    const project = requireProject(args);

    const { join } = await import("node:path");
    const { readActivityEvents, ACTIVITY_EVENTS_PATH } = await import("../activity/store.js");
    const { buildTimelineView, scopeTimelineEvents } = await import("../activity/timeline.js");
    const { DEFAULT_IDLE_GAP_MINUTES } = await import("../activity/derive.js");

    const idleGapMinutes = typeof args.idleGapMinutes === "number" ? args.idleGapMinutes : DEFAULT_IDLE_GAP_MINUTES;
    const milestone = args.milestone as string | undefined;

    const { events, skipped } = await readActivityEvents(join(repo.rootDir, ACTIVITY_EVENTS_PATH));
    const scoped = scopeTimelineEvents(events, project, {
      milestone,
      task: args.task as string | undefined,
      since: args.since as string | undefined,
      until: args.until as string | undefined,
    });
    const view = buildTimelineView(scoped, { idleGapMinutes });
    return { project, milestone, ...view, malformedSkipped: skipped };
  },
};

/**
 * The relevance-scoped memory index. Prints the header and the pointers it selected — and, when there
 * is no index at all, the header alone: an empty index states where memory would live rather than
 * inventing a pointer to fill the silence.
 */
const recall: ReadOnlyCommand = {
  name: "recall",
  async run(repo, args) {
    const { join } = await import("node:path");
    // node:fs rather than utils/files: that module reaches the repo config, and a core that reads the
    // config has stopped answering from the root it was handed. `readMarkdown` is this readFile.
    const { readdir, readFile } = await import("node:fs/promises");
    const { parseMemoryPointers, renderTitleBlocks, selectPointers } = await import("../recall.js");
    // What the caller has left for titles once core rules have taken their share.
    const titleBudget = typeof args.budget === "number" && args.budget > 0 ? args.budget : undefined;

    // Workspace mode: every mounted workspace's index, each under a heading naming the workspace and
    // its boundary, scoped against the projects of all workspaces. Legacy mode is the code below.
    const asked = args.project === undefined || repo.projectsDir === undefined ? undefined : holderOf(repo, requireProject(args));
    const unknown = asked === undefined || asked.isFound ? "" : `${notFoundIn(repo, asked.project)}\nWhat follows holds for every project.\n\n`;
    if (repo.workspaces && repo.workspaces.length > 0) {
      const { dirname, relative, sep } = await import("node:path");
      const { renderWorkspaceRecall, renderWorkspaceTitles } = await import("../recall.js");
      const slugs: string[] = [];
      for (const workspace of repo.workspaces) {
        try {
          const entries = await readdir(workspace.projectsDir, { withFileTypes: true });
          slugs.push(...entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
        } catch {
          // A projects folder that cannot be read contributes no slugs.
        }
      }
      const sections = [];
      for (const workspace of repo.workspaces) {
        const memoryDir = join(workspace.personalDir ?? dirname(workspace.projectsDir), "memory");
        let index: string | null = null;
        try {
          index = readInstallText(join(memoryDir, "MEMORY.md"));
        } catch {
          // No index yet: the workspace still gets its heading.
        }
        sections.push({
          workspace: workspace.name,
          ...(workspace.boundary === undefined ? {} : { boundary: workspace.boundary }),
          folder: relative(repo.rootDir, memoryDir).split(sep).join("/"),
          index,
        });
      }
      if (args.titles === true) return renderWorkspaceTitles(sections, slugs, titleBudget);
      return unknown + renderWorkspaceRecall(sections, slugs, asked?.project);
    }

    // The same header the SessionStart hook has always printed; recall now decides
    // which pointers follow it (global core, or global + a project's, computed live).
    const header = [
      "## Operator memory index — assistant/memory/MEMORY.md",
      "Repo-owned, LLM-neutral. Read individual files under assistant/memory/ on demand.",
      "",
    ];

    const memoryPath = join(repo.rootDir, "assistant", "memory", "MEMORY.md");
    let index: string;
    try {
      index = await readFile(memoryPath, "utf-8");
    } catch {
      return header.join("\n");
    }

    // Known project slugs = the directory names under the projects dir.
    // In workspace mode that is every mounted workspace's projects folder.
    const folders = repo.workspaces && repo.workspaces.length > 0 ? repo.workspaces.map((workspace) => workspace.projectsDir) : repo.projectsDir !== undefined ? [repo.projectsDir] : [];
    const slugs: string[] = [];
    for (const folder of folders) {
      try {
        const entries = await readdir(folder, { withFileTypes: true });
        slugs.push(...entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
      } catch {
        // A projects folder that cannot be read contributes no slugs.
      }
    }

    const pointers = parseMemoryPointers(index);
    if (args.titles === true) {
      return renderTitleBlocks([
        {
          header: [header[0], "Titles only. When one bears on the task, find it in assistant/memory/MEMORY.md and read its file."],
          pointers: selectPointers(pointers, slugs),
        },
      ], titleBudget);
    }
    const selected = selectPointers(pointers, slugs, asked?.project);
    return unknown + [...header, ...selected.map((pointer) => pointer.line)].join("\n");
  },
};

/**
 * Detection's findings, in the shape the CLI prints them.
 *
 * One shape for both surfaces, for the reason the cores exist at all: a row asserting over a payload
 * only evals produce is asserting over something no operator ever sees. `includeArchived` is the
 * command's inspection aid, reproducing the pre-exemption output; withheld findings are reported
 * under `exempted` either way, so a shrinking count never reads as work done.
 */
export function detectReport(
  project: string,
  result: DetectResult,
  includeArchived: boolean,
): {
  project: string;
  violations: Violation[];
  exempted: Violation[];
  summary: { count: number; exempted: number };
} {
  const violations = includeArchived ? [...result.violations, ...result.exempted] : result.violations;
  return {
    project,
    violations,
    exempted: result.exempted,
    summary: { count: violations.length, exempted: result.exemptedCount },
  };
}

/**
 * validate's reading half: run the cross-artifact invariants and report what they found.
 *
 * The engine was already read-only — it loads artifacts and returns violations — but the command
 * around it recorded telemetry on every run, so "validate is read-only" was true of the engine and
 * false of the thing anyone could call. This core is the callable read-only path, and the write it
 * does not do is the property the allowlist depends on: sweeping the corpus a hundred times adds
 * nothing to the violation telemetry that loop-metrics ranks. The CLI still records, deliberately —
 * that signal is real and the loop uses it — but it does so where the reader can see it happen.
 */
const validate: ReadOnlyCommand = {
  name: "validate",
  async run(repo, args) {
    const { project, projectsDir, workspace } = holderOf(repo, requireProject(args));

    // node:fs rather than utils/files, for the reason `recall` gives above: that module reaches the
    // repo config, and this core answers from the root it was handed.
    const { access } = await import("node:fs/promises");
    const { runDetect } = await import("../validation/invariants.js");

    try {
      await access(join(projectsDir, project, "project.md"));
    } catch {
      // The command's own refusal, word for word: a row that names a project this repo does not have
      // must read as a missing project, not as a project with nothing wrong.
      throw new CommandError(notFoundIn(repo, project));
    }

    // In workspace mode the projects folder is not at the legacy depth, so the root travels with it.
    const options = workspace === undefined ? { projectsDir } : { projectsDir, rootDir: repo.rootDir, workspaces: repo.workspaces };
    const report = detectReport(project, await runDetect(project, options), args.includeArchived === true);
    // Workspace mode names the workspace that holds the project; legacy mode adds nothing.
    return workspace === undefined ? report : { ...report, workspace };
  },
};

/**
 * The project-state lookup: what is planned, pending and in progress on a project.
 *
 * The operator's second-most-asked shape ("what work do we have planned/pending/in progress on
 * project X?") reads from exactly this classification, so a corpus row needs it — and the joining
 * rule is satisfied the same way validate's was: the command's own `listMilestones` already ran
 * against a model, and the model loader already honoured a supplied root; the command layer just
 * never passed one through. Classification is a pure read; sweeping it writes nothing.
 */
const milestones: ReadOnlyCommand = {
  name: "milestones",
  async run(repo, args) {
    // node:fs rather than utils/files, for the reason `recall` gives above: that module reaches the
    // repo config, and this core answers from the root it was handed.
    const { access } = await import("node:fs/promises");
    const { listMilestones } = await import("../tools/list-milestones.js");

    // `all: true` lists every project's milestones, each project tagged with its workspace in
    // workspace mode. Without it the command answers for the one project named, as it always did.
    if (args.all === true) {
      if (args.project !== undefined) throw new CommandError("milestones takes either project, or all:true, not both");
      const folders = repo.workspaces && repo.workspaces.length > 0 ? repo.workspaces : [{ name: undefined, projectsDir: requireProjectsDir(repo) }];
      const projects: Record<string, unknown>[] = [];
      // A name two workspaces hold as folders is a conflict, whether or not both have a project.md.
      const holders = new Map<string, string[]>();
      for (const folder of folders) {
        for (const name of await projectsIn(folder.projectsDir, false)) holders.set(name, [...(holders.get(name) ?? []), folder.name ?? "main"]);
      }
      for (const [name, names] of holders) {
        if (names.length > 1) throw new CommandError(new ProjectConflictError(name, names).message);
      }
      for (const folder of folders) {
        for (const name of await projectsIn(folder.projectsDir)) {
          const options = folder.name === undefined ? { projectsDir: folder.projectsDir } : { projectsDir: folder.projectsDir, rootDir: repo.rootDir };
          projects.push({ project: name, ...(folder.name === undefined ? {} : { workspace: folder.name }), ...(await listMilestones(name, options)) });
        }
      }
      return { projects };
    }

    const { project, projectsDir, workspace } = holderOf(repo, requireProject(args));

    try {
      await access(join(projectsDir, project, "project.md"));
    } catch {
      // The command's own refusal, word for word.
      throw new CommandError(notFoundIn(repo, project));
    }

    const options = workspace === undefined ? { projectsDir } : { projectsDir, rootDir: repo.rootDir };
    return { project, ...(workspace === undefined ? {} : { workspace }), ...(await listMilestones(project, options)) };
  },
};

/** The project folders directly under a projects folder, sorted: those holding a project.md, or every non-hidden folder when `onlyProjects` is false. A missing folder holds none. */
async function projectsIn(projectsDir: string, onlyProjects = true): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  let entries;
  try {
    entries = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && (onlyProjects ? existsSync(join(projectsDir, entry.name, "project.md")) : !entry.name.startsWith(".")))
    .map((entry) => entry.name)
    .sort();
}

/**
 * review-plan's reading half: the draft-quality checks over one plan, from the root it was handed.
 *
 * Two inputs, exactly one per call. `project` + `plan` reviews a live plan, answering what the CLI
 * prints. `fixture` reviews a sample plan committed under the corpus home, because a row asserting an
 * advisory needs a plan that draws it, and the live projects cannot be relied on to hold one. The
 * fixture path is confined to the corpus home for the reason trace logs are: a row is a repo file, so
 * any path it can name is a path anyone who can write a file can make this core read.
 */
const reviewPlanCommand: ReadOnlyCommand = {
  name: "review-plan",
  async run(repo, args) {
    const { join } = await import("node:path");
    const { access } = await import("node:fs/promises");
    const { reviewPlanContent, planNotFound } = await import("../validation/plan-review.js");
    const readIfPresent = async (path: string): Promise<string | null> => {
      try {
        await access(path);
      } catch {
        return null;
      }
      return readInstallText(path);
    };

    const fixture = args.fixture;
    if (fixture !== undefined) {
      if (typeof fixture !== "string" || fixture === "" || args.project !== undefined || args.plan !== undefined) {
        throw new CommandError("review-plan takes either fixture, or project and plan, not both");
      }
      const { EVALS_HOME, describeEvalsDirs, findInEvalsDirs } = await import("../workspaces/evals-dirs.js");
      const evalsDirs = repo.evalsDirs ?? [join(repo.rootDir, EVALS_HOME)];
      const path = findInEvalsDirs(evalsDirs, fixture);
      if (path === undefined) {
        throw new CommandError(`a review-plan fixture must sit under ${describeEvalsDirs(repo.rootDir, evalsDirs)}; "${fixture}" resolves outside it`);
      }
      const content = await readIfPresent(path);
      return content === null ? planNotFound(fixture) : reviewPlanContent(fixture, content, null);
    }

    const asked = requireProject(args);
    const plan = args.plan;
    if (typeof plan !== "string" || plan === "") throw new CommandError("Missing required: project, plan");
    const { project, projectsDir } = holderOf(repo, asked);
    // The command's own refusal, word for word.
    const projectMd = await readIfPresent(join(projectsDir, project, "project.md"));
    if (projectMd === null) throw new CommandError(notFoundIn(repo, project));
    const content = await readIfPresent(join(projectsDir, project, "plans", plan));
    return content === null ? planNotFound(plan) : reviewPlanContent(plan, content, projectMd);
  },
};

/** One question in plain words, answered with the passages of the records that bear on it. */
const findCommand: ReadOnlyCommand = {
  name: "find",
  async run(repo, args) {
    const { find } = await import("../find/find.js");
    const { question, project, budget } = args as { question: string; project?: string; budget?: number };
    return find({ ...repo, projectsDir: requireProjectsDir(repo) }, { question, project, budget });
  },
};

/**
 * The allowlist itself: the commands a row — or any other second surface — may run.
 *
 * Closed on purpose. Rows are repo files, so the set of commands reachable from a row is the set of
 * commands anyone who can write a file can run; leaving it open would put `complete` one YAML line
 * away from executing inside a test run. Widening it is a code change, reviewed as one.
 *
 * Small on purpose too. Three of these are the deterministic substrates the recall-shaped skills
 * read, which is what the routing gate needs rows over; `validate` joined them when its reading
 * half became callable on its own, and `milestones` when the operator's project-state question
 * shape needed a row; `review-plan` when the done-criteria advisories needed rows over sample
 * plans. A command joins when a row needs it and its core can be run against a supplied root, not
 * because it happened to sound harmless.
 */
export const READ_ONLY_COMMANDS: ReadonlyMap<string, ReadOnlyCommand> = new Map(
  [activity, recall, timeline, validate, milestones, reviewPlanCommand, findCommand].map((command) => [command.name, command]),
);

/** The allowlist as a sorted, printable list — what a refusal names so the reader sees the whole set. */
export const READ_ONLY_COMMAND_NAMES: readonly string[] = [...READ_ONLY_COMMANDS.keys()].sort();

/**
 * Run an allowlisted command by name, refusing anything else with the allowlist named.
 *
 * The refusal comes before the lookup's result is used and before any argument is read, so a caller
 * naming a write command never reaches a code path that could perform one.
 */
export async function runReadOnly(
  name: string,
  repo: RepoContext,
  args: Record<string, unknown>,
  commands: ReadonlyMap<string, ReadOnlyCommand> = READ_ONLY_COMMANDS,
): Promise<unknown> {
  const command = commands.get(name);
  if (!command) {
    const allowlist = [...commands.keys()].sort().join(", ") || "none";
    throw new CommandError(
      `"${name}" is not an allowlisted read-only command (allowlist: ${allowlist})`,
    );
  }
  return command.run(repo, args);
}

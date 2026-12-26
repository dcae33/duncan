import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { ActivityEvent } from "../activity/store.js";
import { toKebabCase } from "../utils/naming.js";
import type { AgentEvent, AgentEventWorkflow } from "./agent-event.js";
import { foldersToWalk, type WorkspaceFolder } from "../workspaces/resolve.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * Attribution at read time: which project, milestone and task each agent event served.
 *
 * Nothing is attributed at capture, and nothing is written back: the events stay what the host
 * recorded, and attribution is a reading of them that can be redone when its rules improve. The
 * reading follows each session's own workflow calls in time order. A claim-task call sets the
 * session's project, milestone and task from that call on; marking that task done clears the task,
 * and completing the milestone clears the milestone. A subagent starts from whatever its parent
 * session was working on when it was spawned, then follows its own calls.
 *
 * Outside a claim a session keeps the project last named in it: a successful workflow call of any
 * command carrying a known project sets it, and a path under a project sets it only while no
 * workflow call has. A claimed, handed-off or inherited project holds while its task is open; once
 * no task is open, a workflow call naming another project moves the session to that one, and a
 * path never does. Precedence for one event: a believed claim or handoff, then the event's own
 * path (that event only), then the kept project, then the opening project. The events before
 * anything named a project take the first project the session names (basis opening). Neither
 * carries a milestone or task. A subagent spawned outside a task starts from its parent's kept
 * project, or from the parent's opening project when the parent had named nothing yet.
 *
 * A claim is believed only when something besides the call corroborates it: the plan lists the
 * task, or the activity log recorded the claim. A failed call, or a claim for a task its plan does
 * not contain, is reported rather than trusted. Outside any claim, a path under codebases/{name}
 * or domains/{domain}/projects/{name} (or {workspace folder}/projects/{name} in workspace mode)
 * names the project, and nothing finer. A session in which nothing ever names a project is
 * unattributed, and its share is returned rather than dropped.
 *
 * A fresh session started from a handoff continues the work of the one that handed off. Its resume
 * call names the handoff id, and when the activity log recorded that handoff the session takes the
 * handoff's project, milestone and task from its first event, as a subagent inherits from its
 * parent, until a claim of its own takes over. The two sessions are returned as a link. A resume
 * naming an id the log does not hold is reported, like an uncorroborated claim, and attributes
 * nothing.
 */

/** Task ids per milestone per project, as the plan files list them. */
export type PlanTaskIndex = Record<string, Record<string, readonly string[]>>;

export interface AttributionSources {
  /** The activity log; its task-claimed events corroborate claims, its session-handoff events resumes. */
  activity?: readonly ActivityEvent[];
  plans?: PlanTaskIndex;
  /** Known projects; a path naming anything else attributes nothing. Default: accept any name. */
  projects?: readonly string[];
  /**
   * Workspace mode: each mounted workspace's projects folder relative to the root, forward slashes
   * (for example workspaces/work/projects). A path under one of them names the project, besides the
   * legacy domains/{domain}/projects form, which is always recognised so events recorded before a
   * project moved into a workspace still attribute to it by name.
   */
  projectFolders?: readonly string[];
}

export type AttributionBasis = "claim" | "inherited" | "handoff" | "path" | "kept" | "opening" | "unattributed";

export interface Attribution {
  project?: string;
  milestone?: string;
  task?: string;
  basis: AttributionBasis;
}

export type AttributedEvent = AgentEvent & { attribution: Attribution };

export interface RejectedClaim {
  sessionId: string;
  ts: string;
  project?: string;
  milestone?: string;
  task?: string;
  reason: "call-failed" | "incomplete" | "task-not-in-plan" | "uncorroborated" | "unknown-handoff";
  /** A rejected resume: the handoff id it named. */
  handoff?: string;
}

/** A resumed session and the session that handed off to it. */
export interface SessionLink {
  handoffId: string;
  /** The session whose checkpoint for the milestone is the latest at or before the handoff; absent when none was imported. */
  fromSessionId?: string;
  toSessionId: string;
  /** When the resume was called. */
  ts: string;
  project: string;
  milestone?: string;
  task?: string;
}

export interface Share {
  attributed: number;
  unattributed: number;
}

export interface AttributionResult {
  /** The input events, in input order, each with its attribution. */
  events: AttributedEvent[];
  /** Fractions of all events, and of all tokens, with and without a project. */
  shares: { events: Share; tokens: Share };
  rejectedClaims: RejectedClaim[];
  sessionLinks: SessionLink[];
}

interface State {
  project?: string;
  milestone?: string;
  task?: string;
  basis: AttributionBasis;
}

const NOTHING: State = { basis: "unattributed" };

// A kept or opening project yields to any claim or handoff.
const isWeak = (state: State): boolean =>
  state.project === undefined || state.basis === "kept" || state.basis === "opening";

const PATH_PROJECT = [/(?:^|\/)codebases\/([^/\s]+)/, /(?:^|\/)domains\/[^/\s]+\/projects\/([^/\s]+)/];

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function projectFromPath(
  path: string | undefined,
  known: ReadonlySet<string> | null,
  patterns: readonly RegExp[] = PATH_PROJECT,
): string | undefined {
  if (path === undefined) return undefined;
  for (const pattern of patterns) {
    const name = path.match(pattern)?.[1];
    if (name !== undefined && (known === null || known.has(name))) return name;
  }
  return undefined;
}

const tokensOf = (event: AgentEvent): number =>
  event.tokens === undefined
    ? 0
    : event.tokens.input + event.tokens.cacheRead + event.tokens.cacheCreation + event.tokens.output;

const fraction = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole);

/** Attribute events to project, milestone and task. Pure: the inputs are read, never changed. */
export function attributeEvents(
  events: readonly AgentEvent[],
  sources: AttributionSources = {},
): AttributionResult {
  const known = sources.projects === undefined ? null : new Set(sources.projects);
  const pathPatterns = [
    ...PATH_PROJECT,
    ...(sources.projectFolders ?? []).map((folder) => new RegExp(`(?:^|/)${escapeRegExp(folder.replace(/^\/+|\/+$/g, ""))}/([^/\\s]+)`)),
  ];
  const claimed = new Set(
    (sources.activity ?? [])
      .filter((event) => event.kind === "task-claimed")
      .map((event) => `${event.project}|${event.milestone}|${event.task}`),
  );
  const rejectedClaims: RejectedClaim[] = [];
  const sessionLinks: SessionLink[] = [];

  const handoffs = new Map<string, ActivityEvent>();
  for (const event of sources.activity ?? []) {
    const id = event.meta?.handoffId;
    if (event.kind === "session-handoff" && typeof id === "string") handoffs.set(id, event);
  }
  const handoffOf = (event: AgentEvent, workflow: AgentEventWorkflow): ActivityEvent | undefined =>
    event.status === "error" || workflow.handoff === undefined ? undefined : handoffs.get(workflow.handoff);
  const handoffState = (handoff: ActivityEvent): State => ({
    project: handoff.project,
    ...(handoff.milestone !== undefined ? { milestone: toKebabCase(handoff.milestone) } : {}),
    ...(handoff.task !== undefined ? { task: handoff.task } : {}),
    basis: "handoff",
  });

  // Checkpoint calls in time order: the latest one for the milestone before a handoff is its sender.
  const checkpoints = events
    .flatMap((event) =>
      event.status === "error"
        ? []
        : (event.workflow ?? [])
            .filter((workflow) => workflow.command === "checkpoint" && workflow.project && workflow.milestone)
            .map((workflow) => ({
              ms: Date.parse(event.ts),
              sessionId: event.sessionId,
              project: workflow.project,
              milestone: toKebabCase(workflow.milestone as string),
            })),
    )
    .sort((a, b) => a.ms - b.ms);
  const senderOf = (handoff: ActivityEvent): string | undefined => {
    const handoffMs = Date.parse(handoff.ts);
    const milestone = handoff.milestone === undefined ? undefined : toKebabCase(handoff.milestone);
    let sender: string | undefined;
    for (const point of checkpoints) {
      if (point.ms > handoffMs) break;
      if (point.project === handoff.project && point.milestone === milestone) sender = point.sessionId;
    }
    return sender;
  };

  /** The handoff a session's first resume continues, when that resume comes before any claim. */
  const openingHandoff = (indices: readonly number[]): ActivityEvent | undefined => {
    for (const index of indices) {
      for (const workflow of events[index].workflow ?? []) {
        if (workflow.command === "claim-task") return undefined;
        if (workflow.command === "resume" && workflow.handoff !== undefined) return handoffOf(events[index], workflow);
      }
    }
    return undefined;
  };

  const verdict = (event: AgentEvent, workflow: AgentEventWorkflow): RejectedClaim["reason"] | null => {
    if (event.status === "error") return "call-failed";
    if (!workflow.project || !workflow.milestone || !workflow.task) return "incomplete";
    const milestone = toKebabCase(workflow.milestone);
    const planned = sources.plans?.[workflow.project]?.[milestone];
    if (planned !== undefined) return planned.includes(workflow.task) ? null : "task-not-in-plan";
    return claimed.has(`${workflow.project}|${milestone}|${workflow.task}`) ? null : "uncorroborated";
  };

  // Each session's events in time order, keeping input positions to answer in input order.
  const bySession = new Map<string, number[]>();
  events.forEach((event, index) => {
    const list = bySession.get(event.sessionId);
    if (list) list.push(index);
    else bySession.set(event.sessionId, [index]);
  });
  for (const list of bySession.values()) {
    list.sort((a, b) => Date.parse(events[a].ts) - Date.parse(events[b].ts) || a - b);
  }

  // Parents before the subagents they spawn: a subagent reads its parent's state at its start.
  const parentOf = new Map<string, string>();
  for (const event of events) {
    if (event.parentSessionId !== undefined) parentOf.set(event.sessionId, event.parentSessionId);
  }
  const depth = (session: string, seen = new Set<string>()): number => {
    const parent = parentOf.get(session);
    if (parent === undefined || seen.has(parent)) return 0;
    seen.add(session);
    return 1 + depth(parent, seen);
  };
  const sessions = [...bySession.keys()].sort((a, b) => depth(a) - depth(b));

  const timelines = new Map<string, { ms: number; state: State }[]>();
  const stateAt = (session: string | undefined, ms: number): State => {
    let found = NOTHING;
    for (const point of (session !== undefined && timelines.get(session)) || []) {
      if (point.ms > ms) break;
      found = point.state;
    }
    return found;
  };

  const attributions: Attribution[] = new Array(events.length);
  for (const session of sessions) {
    const indices = bySession.get(session) as number[];
    const startMs = Date.parse(events[indices[0]].ts);
    const inherited = stateAt(parentOf.get(session), startMs);
    const opening = openingHandoff(indices);
    let state: State =
      opening !== undefined
        ? handoffState(opening)
        : inherited.project === undefined
          ? NOTHING
          : { ...inherited, basis: isWeak(inherited) ? inherited.basis : "inherited" };
    const timeline = [{ ms: startMs, state }];
    timelines.set(session, timeline);

    let keptByCall = false;
    let openingProject: string | undefined;
    const beforeNaming: number[] = [];
    const flushOpening = (project: string): void => {
      if (openingProject !== undefined) return;
      openingProject = project;
      for (const index of beforeNaming) attributions[index] = { project, basis: "opening" };
      if (timeline[0].state.project === undefined) timeline[0] = { ms: startMs, state: { project, basis: "opening" } };
    };
    const keep = (project: string, byCall: boolean, ms: number): void => {
      flushOpening(project);
      const held = !isWeak(state) && (!byCall || state.task !== undefined || state.project === project);
      if (held || (keptByCall && !byCall)) return;
      keptByCall = keptByCall || byCall;
      state = { project, basis: "kept" };
      timeline.push({ ms, state });
    };

    for (const index of indices) {
      const event = events[index];
      const ms = Date.parse(event.ts);

      // A command can chain several workflow calls (`update-status … && claim-task …` at a task
      // boundary); they apply in order. The command belongs to the task it claims, or, when it
      // claims none, to the task open before it — so the call that ends a task still belongs to it.
      let owner = state;
      for (const workflow of event.workflow ?? []) {
        if (workflow.command === "claim-task") {
          const reason = verdict(event, workflow);
          if (reason === null) {
            state = {
              project: workflow.project,
              milestone: toKebabCase(workflow.milestone as string),
              task: workflow.task,
              basis: "claim",
            };
            timeline.push({ ms, state });
            owner = state;
            flushOpening(workflow.project as string);
          } else {
            rejectedClaims.push({
              sessionId: session,
              ts: event.ts,
              project: workflow.project,
              milestone: workflow.milestone,
              task: workflow.task,
              reason,
            });
          }
          continue;
        }

        if (workflow.command === "resume" && workflow.handoff !== undefined) {
          const handoff = handoffOf(event, workflow);
          if (handoff !== undefined) {
            state = handoffState(handoff);
            timeline.push({ ms, state });
            owner = state;
            flushOpening(handoff.project);
            const fromSessionId = senderOf(handoff);
            sessionLinks.push({
              handoffId: workflow.handoff,
              ...(fromSessionId !== undefined ? { fromSessionId } : {}),
              toSessionId: session,
              ts: event.ts,
              project: handoff.project,
              ...(state.milestone !== undefined ? { milestone: state.milestone } : {}),
              ...(state.task !== undefined ? { task: state.task } : {}),
            });
          } else {
            rejectedClaims.push({
              sessionId: session,
              ts: event.ts,
              project: workflow.project,
              milestone: workflow.milestone,
              reason: event.status === "error" ? "call-failed" : "unknown-handoff",
              handoff: workflow.handoff,
            });
          }
          continue;
        }

        if (event.status !== "error" && workflow.project !== undefined && (known === null || known.has(workflow.project))) {
          keep(workflow.project, true, ms);
          // The call that moves a session belongs to the new project, unless the command also ended a task.
          if (isWeak(state) && owner.task === undefined) owner = state;
        }
        if (event.status === "error" || state.project !== workflow.project) continue;
        const sameMilestone =
          workflow.milestone !== undefined && toKebabCase(workflow.milestone) === state.milestone;
        const endsTask =
          workflow.command === "update-status" && workflow.status === "done" && workflow.task === state.task;
        if (endsTask && sameMilestone) {
          state = { project: state.project, milestone: state.milestone, basis: state.basis };
          timeline.push({ ms, state });
        } else if (workflow.command === "complete" && sameMilestone) {
          state = { project: state.project, basis: state.basis };
          timeline.push({ ms, state });
        }
      }

      if (!isWeak(owner)) {
        const { basis, ...anchors } = owner;
        attributions[index] = { ...anchors, basis };
        continue;
      }
      const project = projectFromPath(event.target, known, pathPatterns) ?? projectFromPath(event.cwd, known, pathPatterns);
      if (project !== undefined) {
        keep(project, false, ms);
        attributions[index] = { project, basis: "path" };
      } else if (state.project !== undefined) {
        attributions[index] = { project: state.project, basis: state.basis };
      } else {
        beforeNaming.push(index);
        attributions[index] = { basis: "unattributed" };
      }
    }
  }

  let attributedEvents = 0;
  let attributedTokens = 0;
  let totalTokens = 0;
  const attributed = events.map((event, index) => {
    const attribution = attributions[index];
    const tokens = tokensOf(event);
    totalTokens += tokens;
    if (attribution.project !== undefined) {
      attributedEvents++;
      attributedTokens += tokens;
    }
    return { ...event, attribution };
  });

  return {
    events: attributed,
    shares: {
      events: {
        attributed: fraction(attributedEvents, events.length),
        unattributed: fraction(events.length - attributedEvents, events.length),
      },
      tokens: {
        attributed: fraction(attributedTokens, totalTokens),
        unattributed: fraction(totalTokens - attributedTokens, totalTokens),
      },
    },
    rejectedClaims,
    sessionLinks,
  };
}

/**
 * Read the attribution sources from a repo: the activity log, every project's plan task ids
 * (archived plans included, since old sessions claimed their tasks), and the project names. Not
 * pure — the impure half kept apart so `attributeEvents` stays a function of its inputs.
 */
export async function loadAttributionSources(
  rootDir: string,
  projectsDir: string,
  workspaces?: readonly WorkspaceFolder[],
): Promise<AttributionSources> {
  const { ACTIVITY_EVENTS_PATH, readActivityEvents } = await import("../activity/store.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  const { milestoneNameFromPlan } = await import("../utils/history.js");

  const activity = (await readActivityEvents(join(rootDir, ACTIVITY_EVENTS_PATH))).events;
  const projects: string[] = [];
  const plans: PlanTaskIndex = {};

  // Workspace mode reads every workspace's projects folder; legacy mode the one it was handed.
  const found: { project: string; projectsDir: string }[] = [];
  for (const folder of foldersToWalk(projectsDir, workspaces)) {
    try {
      for (const entry of await readdir(folder.projectsDir, { withFileTypes: true })) {
        if (entry.isDirectory()) found.push({ project: entry.name, projectsDir: folder.projectsDir });
      }
    } catch {
      // No projects directory: every claim then rests on the activity log alone.
    }
  }
  found.sort((a, b) => (a.project < b.project ? -1 : a.project > b.project ? 1 : 0));
  for (const { project, projectsDir: holder } of found) {
    projects.push(project);
    plans[project] = {};
    const plansDir = join(holder, project, "plans");
    for (const dir of [plansDir, join(plansDir, "archive")]) {
      let files: string[] = [];
      try {
        files = (await readdir(dir)).filter((file) => file.endsWith(".md"));
      } catch {
        continue;
      }
      for (const file of files) {
        try {
          const tasks = parsePlanTasks(readInstallText(join(dir, file)));
          plans[project][milestoneNameFromPlan(file)] = tasks.map((task) => task.task);
        } catch {
          // An unreadable plan corroborates nothing; its claims fall back to the activity log.
        }
      }
    }
  }
  const projectFolders =
    workspaces === undefined || workspaces.length === 0
      ? undefined
      : workspaces.map((workspace) => relative(rootDir, workspace.projectsDir).split(sep).join("/"));
  return { activity, plans, projects, ...(projectFolders === undefined ? {} : { projectFolders }) };
}

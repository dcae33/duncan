import type { HeavyJobEntry } from "../heavy/registry.js";
import type { CloseChecked } from "../tasks/close-checks.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * The decision of the send-back hook, for a host whose hooks can send an agent back to work (Claude
 * Code, exit code 2 on the events that end a turn). When a sub-agent ends its turn, or a session
 * Duncan started does, the tests of the change run through tests-for, and a failure outside the
 * judgement of the change is sent back once: on the continuation the host flags, the turn ends, so
 * an agent that cannot fix a test does not loop. A person's own session is never touched, and a
 * runner that cannot start lets the turn end and says why. A project with a job still running in its
 * codebase is not checked: the agent waits on a job of its own, or someone else is at work there.
 */

/** The variable the session starter sets in the sessions Duncan starts, which the hook reads. */
export const STARTED_SESSION_VARIABLE = "DUNCAN_STARTED_SESSION";

/** Set beside the mark in a started session that writes nothing in its working folder, which therefore cannot have changed anything. */
export const WRITES_NOTHING_VARIABLE = "DUNCAN_SESSION_WRITES_NOTHING";

export interface SendBackDeps {
  /** The projects whose codebase may hold a change. */
  projects: () => Promise<string[]>;
  /** The tests of a project's change, judged. */
  check: (project: string) => Promise<CloseChecked>;
  /** A live job in the project's codebase, a check's own entry included, or undefined when there is none. */
  runningJob?: (project: string) => Promise<HeavyJobEntry | undefined>;
  /** Notes the state of the files when a sub-agent starts. */
  recordStart?: (agentId: string) => Promise<void>;
  /** Whether a sub-agent changed any file since it started; undefined when its start was not noted. */
  changedSinceStart?: (agentId: string) => Promise<boolean | undefined>;
}

export interface SendBackAnswer {
  /** 2 sends the agent back with the message; 0 lets the turn end. */
  exit: 0 | 2;
  message: string;
}

interface HookInput {
  hook_event_name?: unknown;
  stop_hook_active?: unknown;
  agent_id?: unknown;
}

const allow = (message = ""): SendBackAnswer => ({ exit: 0, message });

/** Whether the turn that ends is a sub-agent's or a session Duncan started; a person's own session is neither. */
function belongsToDuncan(event: unknown, env: Record<string, string | undefined>): boolean {
  return event === "SubagentStop" || (event === "Stop" && env[STARTED_SESSION_VARIABLE] === "1");
}

export async function decideSendBack(input: string, env: Record<string, string | undefined>, deps: SendBackDeps): Promise<SendBackAnswer> {
  let parsed: HookInput;
  try {
    parsed = JSON.parse(input) as HookInput;
  } catch {
    return allow();
  }
  if (parsed === null || typeof parsed !== "object") return allow();
  const agentId = typeof parsed.agent_id === "string" ? parsed.agent_id : undefined;
  if (parsed.hook_event_name === "SubagentStart") {
    if (agentId !== undefined) await deps.recordStart?.(agentId);
    return allow();
  }
  if (!belongsToDuncan(parsed.hook_event_name, env)) return allow();
  if (env[STARTED_SESSION_VARIABLE] === "1" && env[WRITES_NOTHING_VARIABLE] === "1") return allow();
  if (parsed.stop_hook_active === true) return allow("The tests were already sent back once; the decision is left to the person.");
  // A sub-agent that changed nothing, one that only read or searched, is not answerable for the tests.
  if (parsed.hook_event_name === "SubagentStop" && agentId !== undefined && (await deps.changedSinceStart?.(agentId)) === false) return allow();

  const failures: string[] = [];
  const unchecked: string[] = [];
  const busy: string[] = [];
  for (const project of await deps.projects()) {
    const job = await deps.runningJob?.(project);
    if (job !== undefined) {
      busy.push(`The tests of the change of ${project} were not run because a job is still running there: ${job.kind} in ${job.cwd}.`);
      continue;
    }
    const checked = await deps.check(project);
    if (checked.closes) continue;
    (checked.checks.notStarted === undefined ? failures : unchecked).push(checked.message);
  }
  if (failures.length > 0) {
    return { exit: 2, message: `The tests of your change fail. Fix them before you report.\n${failures.join("\n")}` };
  }
  return allow([...busy, ...(unchecked.length === 0 ? [] : [`The tests of the change were not run: ${unchecked.join(" ")}`])].join(" "));
}

/** The decision with the real checks, the entry's one call: the projects with a codebase and their tests through heavy-run. */
export async function sendBackFromHook(input: string, env: Record<string, string | undefined>, cliPath: string): Promise<SendBackAnswer> {
  const { config } = await import("../config.js");
  const { findProject } = await import("../workspaces/resolve.js");
  const { checkChange, closeDepsFor } = await import("../tasks/close-checks.js");
  const { readdir, mkdir, readFile, rm, writeFile } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { readState } = await import("./change.js");
  const { listJobsOf } = await import("../heavy/registry.js");
  const { openPlaces } = await import("./copies.js");
  const { PASSED_FOLDER } = await import("./passed.js");
  const context = {
    rootDir: config.rootDir,
    codebasesDir: config.codebasesDir,
    projectDir: (project: string) => findProject(config.instance, project)?.dir ?? null,
    cliPath,
  };
  const heavy = { registryDir: config.heavyJobsDir, headroomMb: config.heavyHeadroomMb, estimates: config.heavyJobEstimates };
  const deps = closeDepsFor(context, heavy, () => undefined);
  const projects = async (): Promise<string[]> => {
    const folders = await readdir(config.codebasesDir, { withFileTypes: true }).catch(() => []);
    return folders.filter((entry) => entry.isDirectory() && context.projectDir(entry.name) !== null).map((entry) => entry.name);
  };
  // The git repositories of the projects: a project's codebase folder, or each repository inside it.
  const repositories = async (): Promise<string[]> => {
    const found: string[] = [];
    for (const project of await projects()) {
      const folder = join(config.codebasesDir, project);
      if (existsSync(join(folder, ".git"))) found.push(folder);
      else for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory() && existsSync(join(folder, entry.name, ".git"))) found.push(join(folder, entry.name));
    }
    return found;
  };
  const snapshotOf = async (): Promise<Record<string, Record<string, string> | null>> => {
    const snapshot: Record<string, Record<string, string> | null> = {};
    const copies = (await Promise.all((await projects()).map((project) => openPlaces(project, context)))).flat().flatMap((place) => [...place.values()]);
    for (const repository of new Set([...(await repositories()), ...copies])) snapshot[repository] = await readState(repository).catch(() => null);
    return snapshot;
  };
  const startsFolder = join(config.rootDir, PASSED_FOLDER, "sub-agents");
  const startFile = (agentId: string): string => join(startsFolder, `${agentId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
  // The folders that changed since a sub-agent started, when its start was noted.
  let changed: Set<string> | undefined;
  return decideSendBack(input, env, {
    projects,
    check: async (project) => {
      const answers = [];
      for (const copies of await openPlaces(project, context)) {
        // Another session's copy that this agent did not touch is not its to answer for.
        if (copies.size > 0 && changed !== undefined && ![...copies.values()].some((copy) => changed?.has(copy))) continue;
        answers.push(await checkChange(project, { ...deps, context: { ...context, copies } }));
      }
      const open = answers.find((answer) => !answer.closes);
      return open ?? answers[0] ?? { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
    },
    runningJob: async (project) => {
      const folders = (await openPlaces(project, context)).flatMap((copies) => (copies.size === 0 ? [join(config.codebasesDir, project)] : [...copies.values()]));
      return folders.flatMap((folder) => listJobsOf(config.heavyJobsDir, folder))[0];
    },
    recordStart: async (agentId) => {
      await mkdir(startsFolder, { recursive: true });
      writePlain(startFile(agentId), JSON.stringify(await snapshotOf()));
    },
    changedSinceStart: async (agentId) => {
      const text = await readFile(startFile(agentId), "utf-8").catch(() => null);
      if (text === null) return undefined;
      await rm(startFile(agentId), { force: true });
      const [before, after] = [JSON.parse(text) as Record<string, Record<string, string> | null>, await snapshotOf()];
      // A state that could not be read counts as changed.
      changed = new Set(Object.keys({ ...before, ...after }).filter((folder) => before[folder] === null || after[folder] === null || JSON.stringify(before[folder]) !== JSON.stringify(after[folder])));
      return changed.size > 0;
    },
  });
}

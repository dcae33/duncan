import { CommandError, emitActivity, resolveMilestoneName, resolvePlanFile } from "../commands/core.js";
import { buildNotesView, mergeNotes, renderNotesBlock, type NotesInput, type NotesView } from "./working-notes.js";

/**
 * checkpoint: write the milestone's working-notes file from state, and on a handoff record where
 * the work stands under an id a fresh session's resume can name.
 *
 * The output stays a few fields long whatever the notes hold: the next session reads the notes
 * from the file, so nothing here echoes them into the context of the session that is leaving.
 */

export interface MilestoneNotes {
  project: string;
  milestone: string;
  input: NotesInput;
  view: NotesView;
  /** Absolute. */
  path: string;
  /** Relative to the repo root, as outputs report it. */
  notesPath: string;
}

/**
 * Read what the notes are rendered from — the milestone YAML and its plan, resolved the way
 * claim-task resolves them. A milestone with neither state nor a plan is refused, naming the field.
 */
export async function loadMilestoneNotes(data: any): Promise<MilestoneNotes> {
  const { project } = data ?? {};
  if (typeof project !== "string" || project === "") throw new CommandError("Missing required: project", { field: "project" });
  if (typeof data.milestone !== "string" || data.milestone === "") {
    throw new CommandError("Missing required: milestone", { field: "milestone" });
  }
  const milestone = resolveMilestoneName(data.milestone);

  const { config } = await import("../config.js");
  const { projectPath, fileExists, readYaml, readMarkdown, resolvePlanRef } = await import("../utils/files.js");
  const { parsePlanTasks } = await import("../tools/get-next-tasks.js");
  const { parseDoneWhen } = await import("../templates/plan.js");
  const { basename, relative } = await import("node:path");

  if (!(await fileExists(projectPath(project)))) {
    throw new CommandError(`Unknown project "${project}"`, { field: "project" });
  }
  const msPath = projectPath(project, "state", "milestones", `${milestone}.yaml`);
  const msState: any = (await fileExists(msPath)) ? ((await readYaml(msPath)) ?? {}) : {};
  const planFile = await resolvePlanFile(project, milestone, msState.plan ?? (await resolvePlanRef(project, milestone)) ?? undefined);
  if (!planFile) {
    throw new CommandError(`Milestone "${milestone}" has no plan in project "${project}"`, { field: "milestone" });
  }

  const planContent = await readMarkdown(planFile);
  const input: NotesInput = {
    milestone,
    plan: basename(planFile),
    doneWhen: parseDoneWhen(planContent),
    tasks: parsePlanTasks(planContent),
    states: msState.tasks ?? {},
  };
  const path = projectPath(project, "state", "notes", `${milestone}.md`);
  return { project, milestone, input, view: buildNotesView(input), path, notesPath: relative(config.rootDir, path) };
}

/** Regenerate the notes file's generated part, keeping the rest; written only when the text changes. */
export async function writeNotes(notes: MilestoneNotes): Promise<{ changed: boolean; created: boolean }> {
  const { fileExists, readMarkdown, writeMarkdown, ensureDir } = await import("../utils/files.js");
  const { dirname } = await import("node:path");

  const existing = (await fileExists(notes.path)) ? await readMarkdown(notes.path) : null;
  const next = mergeNotes(existing, renderNotesBlock(notes.input, notes.view), notes.milestone);
  if (next === existing) return { changed: false, created: false };
  await ensureDir(dirname(notes.path));
  await writeMarkdown(notes.path, next);
  return { changed: true, created: existing === null };
}

/** Short, unique enough across one repo's handoffs, and safe to paste into JSON or a shell. */
export async function newHandoffId(): Promise<string> {
  const { randomBytes } = await import("node:crypto");
  return `h-${randomBytes(3).toString("hex")}`;
}

/** The one line a fresh session is started with: what it continues, and the command to run first. */
export function resumePromptOf(project: string, milestone: string, handoffId: string): string {
  const args = JSON.stringify({ project, milestone, handoff: handoffId });
  return (
    `Resume ${project} milestone ${milestone} from handoff ${handoffId}: ` +
    `run \`node mcp-server/dist/cli.js resume '${args}'\` first, then read the notes file it names and continue from its next action.`
  );
}

export async function checkpointCore(data: any): Promise<any> {
  if (data?.handoff !== undefined && typeof data.handoff !== "boolean") {
    throw new CommandError("handoff must be true or false", { field: "handoff" });
  }
  const notes = await loadMilestoneNotes(data);
  const { changed } = await writeNotes(notes);

  // An unchanged checkpoint still marks the notes current: resume reads the file's time as the
  // latest checkpoint, and the content alone cannot say when it was last confirmed.
  if (!changed) {
    const { utimes } = await import("node:fs/promises");
    const now = new Date();
    await utimes(notes.path, now, now);
  }

  const result: any = { notesPath: notes.notesPath, changed };
  if (data.handoff === true) {
    const handoffId = await newHandoffId();
    await emitActivity("session-handoff", {
      project: notes.project,
      milestone: notes.milestone,
      task: notes.view.inProgress[0]?.id,
      meta: { handoffId, nextAction: notes.view.nextAction },
    });
    result.handoffId = handoffId;
    result.resumePrompt = resumePromptOf(notes.project, notes.milestone, handoffId);
  }
  return result;
}

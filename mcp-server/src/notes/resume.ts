import { CommandError, emitActivity } from "../commands/core.js";
import { loadMilestoneNotes, writeNotes } from "./checkpoint.js";

/**
 * resume: start a fresh session on a milestone warm, from one command and one file read.
 *
 * The generated part of the notes is rebuilt from state first, so the state a session resumes from
 * is never stale even when the last session stopped without a checkpoint. What can be stale is the
 * agent-written part, and notesBehind says so: the milestone has activity after the file was last
 * checkpointed (or edited). The refresh resume makes does not count as a checkpoint, since it adds
 * nothing to the agent's part, so the file keeps the time it had.
 *
 * Read-only on the notes beyond that refresh; the one thing recorded is the resume itself, naming
 * the handoff it continues, which is what lets metrics link the two sessions.
 */

/** The governor's own records, which say nothing about progress on the milestone. */
const HANDOFF_KINDS = new Set(["session-handoff", "session-resumed"]);

export async function resumeCore(data: any): Promise<any> {
  const handoffId = data?.handoff;
  if (handoffId !== undefined && (typeof handoffId !== "string" || handoffId === "")) {
    throw new CommandError("handoff must be a handoff id such as h-1a2b3c", { field: "handoff" });
  }
  const notes = await loadMilestoneNotes(data);

  const { config } = await import("../config.js");
  const { join } = await import("node:path");
  const { stat, utimes } = await import("node:fs/promises");
  const { ACTIVITY_EVENTS_PATH, readActivityEvents } = await import("../activity/store.js");

  const { events } = await readActivityEvents(join(config.rootDir, ACTIVITY_EVENTS_PATH));
  const before = await stat(notes.path).catch(() => null);
  const progress = events.filter(
    (event) => event.project === notes.project && event.milestone === notes.milestone && !HANDOFF_KINDS.has(event.kind),
  );
  // A file never written holds nothing the agent noted, so any work on the milestone is ahead of it.
  const notesBehind = before === null
    ? progress.length > 0
    : progress.some((event) => Date.parse(event.ts) > before.mtimeMs);

  const { changed } = await writeNotes(notes);
  if (changed && before !== null) await utimes(notes.path, before.atime, before.mtime);

  const handoff =
    handoffId === undefined
      ? null
      : {
          id: handoffId,
          found: events.some(
            (event) => event.kind === "session-handoff" && event.project === notes.project && event.meta?.handoffId === handoffId,
          ),
        };

  await emitActivity("session-resumed", {
    project: notes.project,
    milestone: notes.milestone,
    task: notes.view.inProgress[0]?.id,
    meta: { ...(handoffId !== undefined ? { handoffId } : {}), notesBehind },
  });

  return {
    notesPath: notes.notesPath,
    nextAction: notes.view.nextAction,
    inProgress: notes.view.inProgress.map((task) => task.id),
    handoff,
    notesBehind,
  };
}

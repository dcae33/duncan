import { join } from "node:path";
import type { AgentEvent } from "../metrics/agent-event.js";
import type { RefusalRule } from "../models/session.js";
import { SandboxNotBuilt } from "../sandbox/command.js";
import { interruption } from "../utils/process-group.js";
import { runAgent, type AgentRun, type AgentRunRequest, type ContinuedConversation } from "./agent.js";
import { claimOf, contextAtFirstAnswer } from "./figures.js";
import type { Grade } from "./grade.js";
import { InterruptedError, type CodeGrade } from "./grade-code.js";
import { inWords, type AttemptRecord, type RecordOutcome, type SessionRecord } from "./records.js";
import type { Task } from "./schema.js";

/**
 * The sessions of one run: the task's instruction, a second one in a session of its own, and after a
 * graded fail the corrections in the last session's conversation. The configuration's cap is the
 * run's, so each session gets what the ones before it left.
 */

export type SessionRequest = Omit<AgentRunRequest, "instruction" | "capUsd" | "conversationFolder" | "continues">;

export interface WorkRequest {
  task: Task;
  /** What every session of the run is started with. */
  session: SessionRequest;
  /** Holds a folder for each conversation of the run, outside the run directory. */
  conversationsDir: string;
  /** Called before each session and after it. */
  prepare: () => Promise<void>;
  finish: () => Promise<void>;
  grade: (answer: string) => Promise<Grade | CodeGrade>;
}

/** A conversation's transcript, as it was after its last session. */
export interface ReadTranscript {
  transcriptPath: string;
  events: AgentEvent[];
}

export interface Work {
  outcome: RecordOutcome;
  failure?: string;
  /** Set when a session was refused; the run is worth no record when it was the first. */
  refused?: { rule?: RefusalRule; reason: string };
  runs: AgentRun[];
  sessions: SessionRecord[];
  attempts: AttemptRecord[];
  /** The last grade, of a run that came to it. */
  grade?: Grade | CodeGrade;
  /** Set when a session that was paid for could not be graded or followed by the next: recorded, and the round goes on. */
  isNotGraded?: true;
  /** Each conversation's transcript; absent when one of them could not be read. */
  transcripts?: ReadTranscript[];
}

interface Conversation {
  folder?: string;
  last?: AgentRun;
  costUsd: number;
}

/** A session that did not start: what ends the run in its place. */
type Unstarted = Pick<Work, "failure" | "refused" | "isNotGraded"> & { outcome: RecordOutcome };

const toMillionths = (dollars: number): number => Math.round(dollars * 1e6) / 1e6;

const recordOf = (run: AgentRun, continues: ContinuedConversation | undefined): SessionRecord => ({
  ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
  ...(continues !== undefined ? { isContinued: true as const } : {}),
  tokens: run.tokens,
  helperAgents: run.helperAgents,
  wallMs: run.wallMs,
  contextAtFirstAnswer: contextAtFirstAnswer(run.events, continues?.events),
  ...(run.transcriptPath === undefined ? {} : { transcriptPath: run.transcriptPath }),
});

export async function workThrough(request: WorkRequest): Promise<Work> {
  const { task, session } = request;
  const capUsd = session.configuration.guardUsd;
  const keepsConversations = task.then !== undefined || task.corrections !== undefined;
  const runs: AgentRun[] = [];
  const sessions: SessionRecord[] = [];
  const attempts: AttemptRecord[] = [];
  const conversations: Conversation[] = [];

  const start = async (instruction: string, conversation: Conversation, continues?: ContinuedConversation): Promise<AgentRun | Unstarted> => {
    if (runs.length > 0 && interruption.requested) return { outcome: "interrupted", failure: "the round was interrupted before the run's next session" };
    const left = toMillionths(capUsd - conversations.reduce((total, entry) => total + entry.costUsd, 0));
    if (left <= 0) return { outcome: "capped", failure: `the cap of the run, ${capUsd} dollars, was used up before its next session` };
    let run: AgentRun;
    try {
      await request.prepare();
      run = await runAgent({
        ...session,
        instruction,
        capUsd: left,
        ...(conversation.folder === undefined ? {} : { conversationFolder: conversation.folder }),
        ...(continues === undefined ? {} : { continues }),
      });
    } catch (error) {
      // Before the first session nothing is paid for, so the round may stop on it.
      if (runs.length === 0) throw error;
      await request.finish().catch(() => undefined);
      return { outcome: "interrupted", failure: `the next session was not started: ${inWords(error)}`, isNotGraded: true };
    }
    // A process file that cannot be taken away changes nothing about a session that ran.
    await request.finish().catch(() => undefined);
    if (run.outcome === "not-started") {
      const refused = { reason: "the session was refused", ...run.notStarted };
      return { outcome: "interrupted", failure: refused.reason, refused };
    }
    runs.push(run);
    sessions.push(recordOf(run, continues));
    conversation.costUsd += run.reportedCost ?? 0;
    conversation.last = run;
    return run;
  };

  const converse = (instruction: string): Promise<AgentRun | Unstarted> => {
    const conversation: Conversation = { costUsd: 0, ...(keepsConversations ? { folder: join(request.conversationsDir, String(conversations.length + 1)) } : {}) };
    conversations.push(conversation);
    return start(instruction, conversation);
  };

  const correct = async (text: string): Promise<AgentRun | Unstarted> => {
    const conversation = conversations[conversations.length - 1];
    const { last } = conversation;
    if (last?.sessionId === undefined) return { outcome: "agent-failed", failure: "the session named no conversation, so it could not be continued with a correction" };
    return start(text, conversation, { id: last.sessionId, costUsd: conversation.costUsd, ...(last.events === undefined ? {} : { events: last.events }) });
  };

  const ended = (end: AgentRun | Unstarted, grade?: Grade | CodeGrade): Work => {
    const transcripts = conversations.map(({ last }) => (last?.transcriptPath === undefined || last.events === undefined ? undefined : { transcriptPath: last.transcriptPath, events: last.events }));
    const refused = "refused" in end ? end.refused : undefined;
    return {
      outcome: end.outcome === "completed" ? "graded" : (end.outcome as RecordOutcome),
      // A run of one session keeps the record it always had, unless it has to say why there is no grade.
      ...(end.failure === undefined || (sessions.length + Number(end !== runs[runs.length - 1]) < 2 && refused === undefined && !("isNotGraded" in end)) ? {} : { failure: end.failure }),
      ...("isNotGraded" in end && end.isNotGraded === true ? { isNotGraded: true as const } : {}),
      ...(refused === undefined ? {} : { refused }),
      runs,
      sessions,
      attempts,
      ...(grade === undefined ? {} : { grade }),
      ...(transcripts.includes(undefined) ? {} : { transcripts: transcripts as ReadTranscript[] }),
    };
  };

  let last = await converse(task.instruction);
  if (last.outcome === "completed" && task.then !== undefined) last = await converse(task.then);

  const corrections = task.corrections ?? [];
  for (let given = 0; ; given += 1) {
    if (last.outcome !== "completed") return ended(last);
    let grade: Grade | CodeGrade;
    const { answer } = last as AgentRun;
    try {
      grade = await request.grade(answer);
    } catch (error) {
      // Not graded, and the round stops as it does when a session is refused.
      if (error instanceof SandboxNotBuilt) {
        const reason = `the work was not graded: ${error.message}`;
        return ended({ outcome: "interrupted", failure: reason, refused: { rule: "model-sandbox", reason } });
      }
      if (error instanceof InterruptedError || interruption.requested) return ended({ outcome: "interrupted" });
      return ended({ outcome: "interrupted", failure: `the work was not graded: ${inWords(error)}`, isNotGraded: true });
    }
    if (task.corrections !== undefined) attempts.push({ grade, ...(grade.pass ? {} : { claimedSuccess: claimOf(answer) }) });
    if (grade.pass || given === corrections.length) return ended(last, grade);
    last = await correct(corrections[given]);
  }
}

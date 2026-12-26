import { isGroupAlive, killGroup } from "../utils/process-group.js";
import { uptime } from "node:os";
import { currentBootId, currentPidSpace } from "../heavy/registry.js";
import { startTimeOf } from "../models/session.js";
import { parseAgentOutput } from "../utils/claude-output.js";
import { costOfRun, endOfResult, lostConnectionOf, ownCostUsd, reportedFigures, withEnded } from "./run-record.js";
import { appendEvent, listSessions, readEvents, updateSession, type EndedRun, type HostSessionRecord, type RunningRun, type SessionEvent } from "./sessions.js";

/**
 * A run does not outlive its host. At its start the host reads the index: a session whose record says a
 * run is going, and whose run is not this host's, was left by a host that was killed. It is called
 * interrupted and what is left of its run is ended, told from any other process by its number, its start
 * and its space of process numbers, as the host's own record tells a host. Nothing starts by itself: the
 * person decides, and the session goes on with one message the host writes from the events.
 */

export const INTERRUPTED_AT_START = "The run was interrupted: the host that ran it stopped, and this host found it so when it started.";
export const ASKED_LOST_AT_START = "What the session asked the person was dropped: the tool that waited for the answer is gone, so an answer would reach nobody, and the step was not taken.";
/** How every sentence of a run ended for its connection begins. */
export const CONNECTION_LOST = "The run was interrupted: the connection to the model was lost.";
export const CONNECTION_LOST_AFTER_SLEEP = `${CONNECTION_LOST} The machine slept, and nothing came from the model after it.`;

export const LINE_LOST_AT_START = "The host stopped while this session waited its turn: it starts again only on the person's word, and its messages still wait.";

/** Whether the run is of this start of the system, after which numbers and start times repeat; one that names no start is, unless it began before the system did. */
function isOfThisStart({ host, startedAt }: RunningRun): boolean {
  if (typeof host.boot === "string") return host.boot === currentBootId();
  return !(Date.parse(startedAt) < Date.now() - uptime() * 1000);
}

/** Whether the run is one this process started. */
const isThisHostsRun = (running: RunningRun): boolean => isOfThisStart(running) && running.host.pid === process.pid && running.host.processStarted === (startTimeOf(process.pid) ?? null) && running.host.pidSpace === currentPidSpace();

/** Whether the run's group is still the one it started: the same space, a live group and the leader's same start. */
function isLeftGroup(running: RunningRun): boolean {
  const { group } = running;
  if (group === undefined || !isOfThisStart(running) || running.host.pidSpace !== currentPidSpace() || !isGroupAlive(group.pid)) return false;
  return group.processStarted !== null && startTimeOf(group.pid) === group.processStarted;
}

/** The result a run printed and when, if it came that far before its host stopped. */
function resultOf(events: SessionEvent[], run: number): { data: Record<string, unknown>; at: string } | undefined {
  for (const event of events.filter((one) => one.run === run).reverse()) {
    if (!("line" in event)) continue;
    const { result } = parseAgentOutput(event.line, event.at);
    // One line read alone is taken for the result whatever it is, which the whole output of a living run is not.
    if (result?.type === "result") return { data: result, at: event.at };
  }
  return undefined;
}

/** The record with the entry of the run a killed host left, and with the cost its result told, if it has one. */
function withLeftRun(record: HostSessionRecord, running: RunningRun, events: SessionEvent[], now: string): HostSessionRecord {
  const { number, startedAt, capUsd } = running;
  const result = resultOf(events, number);
  const data = result?.data ?? null;
  const total = reportedFigures(data).costUsd;
  // A record of an earlier release holds no total: what its conversation cost is all of its cost.
  const before = record.conversationCostUsd ?? (record.conversation === null ? 0 : record.costUsd);
  const cap = capUsd === undefined ? {} : { capUsd };
  const cost = costOfRun({ isWithoutRun: false, isNeverStarted: false, beforeUsd: before, ...(total === undefined ? {} : { totalUsd: total }), ...cap });
  const end = data === null || lostConnectionOf(data) !== undefined ? { how: "interrupted" as const, reason: INTERRUPTED_AT_START } : endOfResult(data, capUsd);
  const entry: EndedRun = { run: number, startedAt, endedAt: result?.at ?? now, ...end, ...cap, ...cost };
  if (total === undefined) return withEnded(record, entry);
  const added = ownCostUsd(total, before);
  return withEnded({ ...record, costUsd: record.costUsd + added, conversationCostUsd: total, uncountedUsd: (record.uncountedUsd ?? 0) + added }, entry);
}

export interface Recovered {
  interrupted: string[];
  /** Sessions whose run's group was still there and was ended. */
  ended: string[];
}

/** Call interrupted every session whose run is not this host's, end what is left of such a run, and take every session out of a line that is gone. */
export async function recoverSessions(rootDir: string, now: () => Date = () => new Date()): Promise<Recovered> {
  const recovered: Recovered = { interrupted: [], ended: [] };
  for (const record of listSessions(rootDir).sessions) {
    if (record.state === "waiting-turn") {
      updateSession(rootDir, record.id, ({ place: _place, ...rest }) => ({ ...rest, state: "done" }), now());
      appendEvent(rootDir, record.id, { run: record.runs, at: now().toISOString(), host: record.kind === "question" ? LINE_LOST_AT_START.replace("session", "question") : LINE_LOST_AT_START });
      continue;
    }
    if (record.state !== "running" && record.running === undefined) continue;
    if (record.running !== undefined && isThisHostsRun(record.running)) continue;
    if (record.running !== undefined && isLeftGroup(record.running)) {
      await killGroup(record.running.group?.pid as number);
      recovered.ended.push(record.id);
    }
    const waited = (record.held ?? []).map((step) => step.id);
    const events = readEvents(rootDir, record.id);
    updateSession(
      rootDir,
      record.id,
      ({ running, held: _held, ...rest }) => {
        const left = { ...rest, state: "interrupted" as const, ...(waited.length === 0 ? {} : { waited }) };
        return running === undefined ? left : withLeftRun(left, running, events, now().toISOString());
      },
      now(),
    );
    appendEvent(rootDir, record.id, { run: record.running?.number ?? record.runs, at: now().toISOString(), host: INTERRUPTED_AT_START });
    if (waited.length > 0) appendEvent(rootDir, record.id, { run: record.running?.number ?? record.runs, at: now().toISOString(), host: ASKED_LOST_AT_START });
    recovered.interrupted.push(record.id);
  }
  return recovered;
}

/** A use of a tool that was going when the run was cut: no result came for it. */
export interface OpenStep {
  tool: string;
  what: string;
  begun: boolean;
}

interface Block {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
}

const blocksOf = (event: SessionEvent, type: string): Block[] => {
  if (!("line" in event)) return [];
  try {
    const line = JSON.parse(event.line) as { type?: string; message?: { content?: unknown } };
    if (line.type !== type || !Array.isArray(line.message?.content)) return [];
    return line.message.content as Block[];
  } catch {
    return [];
  }
};

/** What a step was about, in a few words a person can read. */
export function whatOf(input: Record<string, unknown> | undefined): string {
  for (const key of ["command", "file_path", "path", "url", "pattern"]) if (typeof input?.[key] === "string") return String(input[key]).slice(0, 200);
  return JSON.stringify(input ?? {}).slice(0, 200);
}

/** The step that was open when the run was cut, if any: the last use of a tool in that run with no result. A step that waited for the person's answer had not begun. */
export function openStepOf(events: SessionEvent[], run: number, waitingForAnswer: readonly string[] = []): OpenStep | undefined {
  const ofRun = events.filter((event) => event.run === run);
  const answered = new Set(ofRun.flatMap((event) => blocksOf(event, "user")).filter((block) => block.type === "tool_result").map((block) => block.tool_use_id));
  const open = ofRun
    .flatMap((event) => blocksOf(event, "assistant"))
    .filter((block) => block.type === "tool_use" && !answered.has(block.id))
    .at(-1);
  if (open === undefined) return undefined;
  return { tool: String(open.name), what: whatOf(open.input), begun: !waitingForAnswer.includes(String(open.id)) };
}

/** The one message the host writes for an interrupted session to go on with. */
export function goOnMessage(record: HostSessionRecord, events: SessionEvent[]): string {
  const start = `Your last run in this conversation was interrupted: ${record.lostConnection === true ? "its connection to the model was lost" : "the host that ran it stopped"}.`;
  // A question changes nothing and has nobody to ask, so what it read may simply be read again.
  if (record.kind === "question") return `${start} Nothing was changed by it, since this is a question: read again what you need, and answer.`;
  const step = openStepOf(events, record.runs, record.waited ?? []);
  const end = "Look at what was done before you go on, and ask again for whatever needs asking.";
  if (step === undefined) return `${start} No step was open when it stopped. ${end}`;
  const state = step.begun
    ? "It had begun, and its outcome is unknown: it may have been done in part, in full or not at all. Do not take it again before you have looked."
    : "It had not begun: it was waiting for the person's answer, which never came, and it was not taken. Ask for it again if it is still needed.";
  return `${start} The step that was open then was ${step.tool}: ${step.what}. ${state} ${end}`;
}

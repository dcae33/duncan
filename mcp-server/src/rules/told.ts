import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What each conversation, and each subagent of it, was told already; it loads little, since a hook reads it on every message. */

export const cleanId = (value: string): string => value.replace(/[^A-Za-z0-9-]/g, "").slice(0, 80);

/** Who is told: a session, or one of its subagents, which has heard nothing of what its session was told. */
export const listenerOf = (session: string, agent?: string): string => `${cleanId(session) || "no-session"}${agent === undefined || cleanId(agent) === "" ? "" : `-${cleanId(agent)}`}`;

export function readSaid(path: string): Record<string, number> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** What a listener was told, kept with the machine's temporary files until the conversation is compacted. */
export const saidFile = (listener: string, stateDir = tmpdir()): string => join(stateDir, `duncan-reminders-${listener}.json`);

/** What a listener was given from the records with its messages, kept beside it. */
export const givenFile = (listener: string, stateDir = tmpdir()): string => join(stateDir, `duncan-passages-${listener}.json`);

/** After a compaction the conversation holds none of it any more, so all may be said and given again. */
export function forgetSaid(session: string, stateDir?: string): void {
  for (const file of [saidFile(listenerOf(session), stateDir), givenFile(listenerOf(session), stateDir)]) rmSync(file, { force: true });
}

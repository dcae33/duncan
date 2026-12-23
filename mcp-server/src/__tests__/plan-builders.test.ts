import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "../metrics/agent-event";
import { buildersOfPlan, sessionOfRunningClose } from "../metrics/builders";
import { readTranscriptFile } from "../metrics/hosts/claude-transcripts";
import { listTranscriptFiles } from "../utils/claude-transcripts";
import { at, bash, message, prompt, result, sessionPath, toolUse, usage, writeLines, writeSubagent, type Line } from "./helpers/claude-transcript";

/**
 * Who calls the close and who built the plan, read from fixture records in the shape the host
 * writes: a call still running is in the record with no result after it.
 */

const DIR = "-work-shop";
const PROJECT = "shop";
const MILESTONE = "orders";
const SIX = ["P1.1", "P1.2", "P1.3", "P1.4", "P1.5", "P1.6"];
const PLANS = { plans: { [PROJECT]: { [MILESTONE]: SIX } } };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "plan-builders-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const workflow = (command: string, fields: Record<string, string>): string =>
  `./duncan ${command} '${JSON.stringify({ project: PROJECT, milestone: MILESTONE, ...fields })}'`;

interface Anchors {
  sessionId: string;
  agentId?: string;
}

let clock = 0;
let ids = 0;
/** One call and, unless it is still running, its result. */
function call(anchors: Anchors, command: string, running = false): Line[] {
  const id = `tu_${++ids}`;
  const lines: Line[] = [...message(anchors, at(++clock), `msg_${ids}`, usage(1, 0, 100, 10), [bash(id, command)])];
  if (!running) lines.push(result(anchors, at(++clock), id));
  return lines;
}
const claims = (anchors: Anchors, tasks: string[]): Line[] =>
  tasks.flatMap((task) => [...call(anchors, workflow("claim-task", { taskId: task })), ...call(anchors, workflow("update-status", { taskId: task, status: "done" }))]);
const close = (anchors: Anchors, running = true): Line[] => call(anchors, workflow("complete", { reader: "second reader" }), running);
const spawn = (anchors: Anchors, running: boolean): Line[] => {
  const id = `tu_${++ids}`;
  const lines: Line[] = [...message(anchors, at(++clock), `msg_${ids}`, usage(1, 0, 100, 10), [toolUse(id, "Agent", { subagent_type: "general-purpose", prompt: "build" })])];
  if (!running) lines.push(result(anchors, at(++clock), id));
  return lines;
};

/** Every event of the records under the root, as the import reads them. */
async function eventsUnder(): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for (const file of await listTranscriptFiles(join(root, DIR))) events.push(...(await readTranscriptFile(file)).events);
  return events;
}

const MAIN = { sessionId: "session-main" };
const AGENT = { sessionId: "session-main", agentId: "agent-builder" };

describe("the session that calls the close and the sessions that built the plan", () => {
  it("one session that claims every task and closes", async () => {
    await writeLines(sessionPath(root, DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...claims(MAIN, SIX), ...close(MAIN)]);
    expect(await sessionOfRunningClose(root, PROJECT, MILESTONE)).toEqual({ found: "one", sessionId: "session-main" });
    expect(buildersOfPlan(await eventsUnder(), PLANS, PROJECT, MILESTONE)).toEqual([{ sessionId: "session-main", tasks: SIX }]);
  });

  it("a subagent that claims while the session that started it closes", async () => {
    await writeSubagent(root, DIR, MAIN.sessionId, AGENT.agentId, [prompt(AGENT, at(++clock)), ...claims(AGENT, SIX)], { toolUseId: "tu_spawn" });
    await writeLines(sessionPath(root, DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...spawn(MAIN, false), ...close(MAIN)]);
    expect(await sessionOfRunningClose(root, PROJECT, MILESTONE)).toEqual({ found: "one", sessionId: "session-main" });
    expect(buildersOfPlan(await eventsUnder(), PLANS, PROJECT, MILESTONE)).toEqual([{ sessionId: "agent-builder", parentSessionId: "session-main", tasks: SIX }]);
  });

  it("a subagent that claims and closes, while the session that started it waits on it", async () => {
    await writeSubagent(root, DIR, MAIN.sessionId, AGENT.agentId, [prompt(AGENT, at(++clock)), ...claims(AGENT, SIX), ...close(AGENT)], { toolUseId: "tu_spawn" });
    await writeLines(sessionPath(root, DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...spawn(MAIN, true)]);
    expect(await sessionOfRunningClose(root, PROJECT, MILESTONE)).toEqual({ found: "one", sessionId: "agent-builder" });
    expect(buildersOfPlan(await eventsUnder(), PLANS, PROJECT, MILESTONE)).toEqual([{ sessionId: "agent-builder", parentSessionId: "session-main", tasks: SIX }]);
  });

  it("a session that claimed two of six, beside a subagent that claimed the rest", async () => {
    await writeSubagent(root, DIR, MAIN.sessionId, AGENT.agentId, [prompt(AGENT, at(++clock)), ...claims(AGENT, SIX.slice(2))], { toolUseId: "tu_spawn" });
    await writeLines(sessionPath(root, DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...claims(MAIN, SIX.slice(0, 2)), ...spawn(MAIN, false), ...close(MAIN)]);
    expect(await sessionOfRunningClose(root, PROJECT, MILESTONE)).toEqual({ found: "one", sessionId: "session-main" });
    expect(buildersOfPlan(await eventsUnder(), PLANS, PROJECT, MILESTONE)).toEqual([
      { sessionId: "agent-builder", parentSessionId: "session-main", tasks: SIX.slice(2) },
      { sessionId: "session-main", tasks: SIX.slice(0, 2) },
    ]);
  });

  it("a root that is missing", async () => {
    expect(await sessionOfRunningClose(join(root, "gone"), PROJECT, MILESTONE)).toEqual({ found: "no-record" });
    expect(await sessionOfRunningClose(undefined, PROJECT, MILESTONE)).toEqual({ found: "no-record" });
  });

  it("a record that cannot be read", async () => {
    const notAFolder = join(root, "records");
    await writeFile(notAFolder, "not a folder of records");
    expect(await sessionOfRunningClose(notAFolder, PROJECT, MILESTONE)).toEqual({ found: "unreadable", reason: expect.stringContaining("ENOTDIR") });
  });

  it("no running call", async () => {
    await writeLines(sessionPath(root, DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...claims(MAIN, SIX), ...close(MAIN, false)]);
    expect(await sessionOfRunningClose(root, PROJECT, MILESTONE)).toEqual({ found: "none" });
  });

  it("two running calls", async () => {
    const other = { sessionId: "session-other" };
    await writeLines(sessionPath(root, DIR, MAIN.sessionId), [prompt(MAIN, at(0)), ...claims(MAIN, SIX), ...close(MAIN)]);
    await writeLines(sessionPath(root, DIR, other.sessionId), [prompt(other, at(++clock)), ...close(other)]);
    expect(await sessionOfRunningClose(root, PROJECT, MILESTONE)).toEqual({ found: "many", sessionIds: ["session-main", "session-other"] });
  });
});

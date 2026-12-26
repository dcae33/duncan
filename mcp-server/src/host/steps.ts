/**
 * The steps one run began and has not ended, read from the lines the command line prints, so that the
 * host can tell whether a run that asks its person only waits for the answer. A step is a use of a tool,
 * named by its identifier; its result ends it. Work that goes on after its step's result, as an agent or
 * a command in the background does, is told by the command line as a task that starts and ends. A step
 * of an agent names the step that started the agent. The first agent is the one of no step: it has ended
 * for now once it has printed its result, until a line of its own follows.
 */

export interface RunSteps {
  /** Read the next line of the run. */
  read: (line: string) => void;
  /**
   * Whether the run only waits for its person: each held step is begun and has no result, every other
   * step has ended but those that started the agents they stand in, and each of these agents, the first
   * one too, has ended or has such a step open.
   */
  isOnlyWaiting: (held: readonly string[]) => boolean;
}

interface Line {
  type?: unknown;
  subtype?: unknown;
  parent_tool_use_id?: unknown;
  message?: { content?: unknown };
  task_id?: unknown;
  tool_use_id?: unknown;
  status?: unknown;
  patch?: { status?: unknown };
}

interface Block {
  type?: unknown;
  id?: unknown;
  tool_use_id?: unknown;
}

const ENDED_TASK = new Set<unknown>(["completed", "failed", "killed", "stopped"]);

function parsed(text: string): Line {
  try {
    return (JSON.parse(text) as Line | null) ?? {};
  } catch {
    return {};
  }
}

const isBlock = (block: unknown): block is Block => typeof block === "object" && block !== null;
const blocksOf = (line: Line): Block[] => (Array.isArray(line.message?.content) ? line.message.content.filter(isBlock) : []);

/** A line the first agent prints as it goes on; the command line says it has begun anew before the agent says a word. */
const isOfFirstAgent = (line: Line): boolean =>
  line.type === "system" ? line.subtype === "init" : (line.type === "assistant" || line.type === "user") && typeof line.parent_tool_use_id !== "string";

export function createRunSteps(): RunSteps {
  /** Each step begun, with the step that started the agent it stands in. */
  const begun = new Map<string, string | undefined>();
  const resulted = new Set<string>();
  /** The work going on by the command line's own word, each with the step that started it. */
  const tasks = new Map<string, string>();
  /** The steps whose task ended, and with it the agent such a step started. */
  const overSteps = new Set<string>();
  let hasFirstResult = false;

  function readTask(line: Line): void {
    const task = String(line.task_id);
    if (line.subtype === "task_started") tasks.set(task, typeof line.tool_use_id === "string" ? line.tool_use_id : task);
    else if (line.subtype === "task_notification" || (line.subtype === "task_updated" && ENDED_TASK.has(line.patch?.status))) {
      const step = tasks.get(task);
      if (step !== undefined) overSteps.add(step);
      tasks.delete(task);
    }
  }

  function readBlock(block: Block, parent: unknown): void {
    if (block.type === "tool_use" && typeof block.id === "string") begun.set(block.id, typeof parent === "string" ? parent : undefined);
    if (block.type === "tool_result" && typeof block.tool_use_id === "string") resulted.add(block.tool_use_id);
  }

  /** The held steps and, for each, every step it stands inside. */
  function heldAndAbove(held: readonly string[]): Set<string> {
    const found = new Set<string>();
    for (const step of held) {
      for (let at: string | undefined = step; at !== undefined && !found.has(at); at = begun.get(at)) found.add(at);
    }
    return found;
  }

  const isOpen = (step: string): boolean => begun.has(step) && !resulted.has(step);
  const hasEnded = (agent: string | undefined): boolean => (agent === undefined ? hasFirstResult : overSteps.has(agent));

  /** Whether the agent goes no further: it has ended, or one of these steps of its own is still open. */
  const isHeldUp = (agent: string | undefined, steps: Set<string>): boolean => hasEnded(agent) || [...steps].some((step) => isOpen(step) && begun.get(step) === agent);

  return {
    read: (text) => {
      const line = parsed(text);
      if (line.type === "result") hasFirstResult = true;
      else if (isOfFirstAgent(line)) hasFirstResult = false;
      if (line.type === "system") return readTask(line);
      for (const block of blocksOf(line)) readBlock(block, line.parent_tool_use_id);
    },
    isOnlyWaiting: (held) => {
      if (!held.every(isOpen)) return false;
      const excused = heldAndAbove(held);
      const working = [...[...begun.keys()].filter(isOpen), ...tasks.values()];
      const agents = [...excused].map((step) => begun.get(step));
      return working.every((step) => excused.has(step)) && agents.every((agent) => isHeldUp(agent, excused));
    },
  };
}

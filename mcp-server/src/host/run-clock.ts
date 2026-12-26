/**
 * The time limits of one run, counted on the time of day in ticks, since a timer of the process says
 * nothing about a machine that slept. A tick that comes far too late is a sleep. The run's own cap
 * counts the time the host ran and not the time it slept. After a sleep the connection to the model may
 * be dead without anybody being told, so a run that then waits for the model and shows nothing is given
 * up; a run that waits for a tool, a hook or the person may be silent for as long as it likes.
 */

/** Longer than a busy machine holds a timer back, shorter than a sleep worth the name. */
const SLEEP_GAP_MS = 60_000;
export const TICK_MS = 5_000;

/** Longer than the command line's own limits on a silent connection (5 minutes), so that it has tried to recover by itself first. */
export const SILENT_AFTER_SLEEP_MS = 6 * 60_000;

interface Block {
  type?: string;
  id?: string;
  tool_use_id?: string;
}

interface Line {
  type?: string;
  subtype?: string;
  hook_id?: string;
  message?: { content?: unknown };
}

/** Calls the tick again and again until the answer is called. */
export type Every = (ms: number, tick: () => void) => () => void;

const onTimer: Every = (ms, tick) => {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
};

export interface RunClockOptions {
  now: () => Date;
  tickMs: number;
  every?: Every;
  limitMs: number;
  silentMs: number;
  /** Whether a step of the run is held for the person's answer. */
  isHeld: () => boolean;
  onLimit: () => void;
  onLost: () => void;
}

export interface RunClock {
  /** Every line of the run's output, which tells what the run waits for. */
  line: (text: string) => void;
  stop: () => void;
}

export function startRunClock(options: RunClockOptions): RunClock {
  /** The tools and hooks that are at work, by their identifiers. */
  const atWork = new Set<string>();
  let last = options.now().getTime();
  let ran = 0;
  let silent = 0;
  /** A sleep was seen, and nothing has come from the model since. */
  let isDoubted = false;

  const stop = (options.every ?? onTimer)(options.tickMs, () => {
    const time = options.now().getTime();
    const passed = time - last;
    last = time;
    const isSleep = passed > SLEEP_GAP_MS;
    // A clock set back counts for nothing.
    const counted = isSleep ? options.tickMs : Math.max(0, passed);
    ran += counted;
    if (isSleep) {
      isDoubted = true;
      silent = 0;
    }
    silent = isDoubted && atWork.size === 0 && !options.isHeld() ? silent + (isSleep ? 0 : counted) : 0;
    if (ran >= options.limitMs) options.onLimit();
    else if (silent >= options.silentMs) options.onLost();
    else return;
    stop();
  });

  return {
    line: (text) => {
      let line: Line;
      try {
        line = JSON.parse(text) as Line;
      } catch {
        return;
      }
      if (line.type === "assistant" || line.type === "result" || line.subtype === "thinking_tokens") isDoubted = false;
      // The command line says it tries again: it is at work on the connection, so the count starts anew.
      if (line.subtype === "api_retry") silent = 0;
      if (line.subtype === "hook_started" && line.hook_id !== undefined) atWork.add(line.hook_id);
      if (line.subtype === "hook_response" && line.hook_id !== undefined) atWork.delete(line.hook_id);
      if (!Array.isArray(line.message?.content)) return;
      for (const block of line.message.content as Block[]) {
        if (block.type === "tool_use" && block.id !== undefined) atWork.add(block.id);
        if (block.type === "tool_result" && block.tool_use_id !== undefined) atWork.delete(block.tool_use_id);
      }
    },
    stop,
  };
}

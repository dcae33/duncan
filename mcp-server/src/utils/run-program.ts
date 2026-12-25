import { spawn } from "node:child_process";
import { HOOK_VARIABLES } from "../tests-for/run.js";
import { interruption, killGroup, trackGroup, untrackGroup } from "./process-group.js";

/**
 * Running a command as a process group of its own, so the whole tree can be ended and nothing it
 * started outlives it.
 */

/** The longest agent output kept, so a runaway process cannot fill memory. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

/**
 * Variables of the operator's shell or hook that would point the run's own CLI and hooks back at the
 * operator's repository: the run finds its root from where its CLI is built, and an override would defeat that.
 */
const INHERITED_UNSET: NodeJS.ProcessEnv = Object.fromEntries(HOOK_VARIABLES.map((name) => [name, undefined]));

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Ended by a signal that was not the timeout's: the runner was interrupted or the group was stopped. */
  interrupted: boolean;
  /** Why the caller that followed the output ended the process, when it did. */
  endedEarly?: string;
  spawnError?: string;
}

/** Told each line of the output as it comes, and given the means to end the process there with a reason. */
export type OutputFollower = (line: string, end: (reason: string) => void) => void;

export interface RunOptions {
  /** The environment given is the whole of it: nothing of the starter's own is passed on. */
  environmentAlone?: boolean;
}

/** Run a command in its own process group with a timeout, or until it is stopped with a reason; its end, however it comes, is data. */
export function runProcess(argv: string[], cwd: string, timeoutMs: number, environment: NodeJS.ProcessEnv, pidFile?: string, follow?: OutputFollower, stop?: AbortSignal, options: RunOptions = {}): Promise<ProcessResult> {
  return new Promise((resolve) => {
    // Its own process group, so the whole tree can be ended and nothing the agent started outlives the run.
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: options.environmentAlone === true ? environment : { ...process.env, ...INHERITED_UNSET, ...environment },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    // With no file handle left there is a child without streams, whose error comes a moment later.
    if ((child.stdout as typeof child.stdout | undefined) === undefined) {
      child.once("error", (error) => resolve({ stdout: "", stderr: "", timedOut: false, exitCode: null, interrupted: false, spawnError: error.message }));
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let endedEarly: string | undefined;
    let unfinishedLine = "";
    // Set on the streams, so a character that arrives in two chunks is read whole.
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    const collect = (current: string, chunk: string): string => (current.length < MAX_OUTPUT_BYTES ? current + chunk : current);
    child.stdout.on("data", (chunk: string) => {
      stdout = collect(stdout, chunk);
      if (follow !== undefined) followLines(chunk);
    });
    child.stderr.on("data", (chunk: string) => (stderr = collect(stderr, chunk)));

    const group = child.pid;
    if (group !== undefined) void trackGroup(group, pidFile);

    const timer = setTimeout(() => {
      timedOut = true;
      if (group !== undefined) void killGroup(group);
    }, timeoutMs);

    const endEarly = (reason: string): void => {
      if (endedEarly !== undefined || timedOut) return;
      endedEarly = reason;
      if (group !== undefined) void killGroup(group);
    };
    const stopEarly = (): void => endEarly(String(stop?.reason));
    stop?.addEventListener("abort", stopEarly);
    // A stop asked before the process started is not told again.
    if (stop?.aborted === true) stopEarly();
    const followLines = (chunk: string): void => {
      const lines = `${unfinishedLine}${chunk}`.split("\n");
      unfinishedLine = lines.pop() ?? "";
      for (const line of lines) {
        if (endedEarly !== undefined) return;
        follow?.(line, endEarly);
      }
    };

    const finish = async (result: Omit<ProcessResult, "stdout" | "stderr" | "timedOut" | "endedEarly">): Promise<void> => {
      clearTimeout(timer);
      stop?.removeEventListener("abort", stopEarly);
      if (unfinishedLine !== "" && endedEarly === undefined) follow?.(unfinishedLine, endEarly);
      if (group !== undefined) await untrackGroup(group, pidFile);
      resolve({ stdout, stderr, timedOut, ...(endedEarly === undefined ? {} : { endedEarly }), ...result });
    };
    child.on("error", (error) => void finish({ exitCode: null, interrupted: false, spawnError: error.message }));
    child.on("close", (exitCode, signal) =>
      void finish({ exitCode, interrupted: !timedOut && endedEarly === undefined && (interruption.requested || (exitCode === null && signal !== null)) }),
    );
  });
}

import { spawn } from "node:child_process";
import { join } from "node:path";
import { killGroup } from "../utils/process-group.js";
import { runProgram, type RunResult } from "./archive.js";

/** What a step of the walk is, how steps are taken one after the other, and what they use to read an answer. */

/** Why a step was not tried: a step it needs went wrong, the archive's version lacks the command, or this system lacks what it takes. */
export type NotTriedBecause = "earlier-step" | "version" | "system";

export type StepResult = { name: string; expects: string } & ({ outcome: "right" } | { outcome: "wrong"; came: string } | { outcome: "not-tried"; because: NotTriedBecause; reason: string });

export interface WalkStep {
  /** In kebab-case. */
  name: string;
  expects: string;
  /** The steps that have to be right before this one can be tried. */
  needs?: string[];
  /** The commands of Duncan it uses; an older version that lacks one is not tried. */
  uses?: string[];
  /** Why this system cannot try it, or nothing when it can. */
  lacking?: (walk: Walk) => string | undefined;
  /** It changes nothing another step reads, so it is taken side by side with its neighbours that say the same. */
  isApart?: boolean;
  /** Ends when what came is what was expected, and throws WrongStep when not. */
  run: (walk: Walk) => Promise<void>;
}

export class WrongStep extends Error {}

export interface StartOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  /** Kills the started program once this is true. */
  killWhen?: () => boolean;
}

/** What the steps share: the temporary install and the ways a person or a host starts something in it. */
export interface Walk {
  /** Holds the install, the home and the register of heavy jobs. */
  base: string;
  root: string;
  engineDir: string;
  version: string;
  system: NodeJS.Platform;
  environment: NodeJS.ProcessEnv;
  /** Start any program in the install, without a network where the system allows it. */
  start: (command: string, args: string[], options?: StartOptions) => Promise<RunResult>;
  /** Start the command inside the engine folder, as the first command of a new install is given. */
  engineCommand: (command: string, input: unknown, options?: StartOptions) => Promise<RunResult>;
  /** Start a line as it is typed: in bash, which is the one of Git on Windows. */
  shell: (line: string, options?: StartOptions) => Promise<RunResult>;
  /** Type `./duncan command 'input'`; an input that is text goes as it is. */
  duncan: (command: string, input: unknown, options?: StartOptions) => Promise<RunResult>;
  /** The PATH of a machine that is the same but for one missing program. */
  pathWithout: (program: string) => Promise<string>;
}

const LONGEST_STEP_MS = 180_000;
const SHOWN = 1200;
const LONGEST_REFUSAL = 2500;

export function startProgram(command: string, args: string[], options: StartOptions): Promise<RunResult> {
  return new Promise((settle) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, windowsHide: true });
    let stdout = "";
    let stderr = "";
    // On Windows the first process is only the bash that started the rest, so its children go with it.
    const kill = (): void => {
      if (process.platform === "win32" && child.pid !== undefined) void killGroup(child.pid);
      else child.kill("SIGKILL");
    };
    const limit = setTimeout(kill, LONGEST_STEP_MS);
    const watch = options.killWhen === undefined ? undefined : setInterval(() => {
      if (options.killWhen?.() !== true) return;
      clearInterval(watch);
      kill();
    }, 25);
    const settleWith = (status: number | null, error = ""): void => {
      clearTimeout(limit);
      clearInterval(watch);
      settle({ status, stdout, stderr: `${error}${stderr}` });
    };
    child.stdout.setEncoding("utf-8").on("data", (text: string) => (stdout += text));
    child.stderr.setEncoding("utf-8").on("data", (text: string) => (stderr += text));
    child.on("error", (error) => settleWith(null, `${error.message}\n`));
    // A killed command may leave a child that holds its output open, so its own end counts then.
    child.on(options.killWhen === undefined ? "close" : "exit", (status) => settleWith(status));
    child.stdin.on("error", () => {
      // A program that ends without reading its input is no fault of the walk.
    });
    child.stdin.end(options.input ?? "");
  });
}

/** What a person saw, short enough for a report. */
export function shown(result: RunResult): string {
  const text = [result.stderr, result.stdout].map((part) => part.trim()).filter((part) => part !== "").join("\n");
  return `exit ${result.status}: ${text.length > SHOWN ? `${text.slice(0, SHOWN / 2)}\n[...]\n${text.slice(-SHOWN / 2)}` : text}`;
}

/** The answer of a command that has to end well. */
export function answerOf(result: RunResult): any {
  if (result.status !== 0) throw new WrongStep(shown(result));
  // A close prints what its checks printed before its answer, which begins on a line of its own.
  const start = result.stdout.startsWith("{") ? 0 : result.stdout.lastIndexOf("\n{\n") + 1;
  try {
    return JSON.parse(result.stdout.slice(start));
  } catch {
    throw new WrongStep(`an answer that is no JSON, ${shown(result)}`);
  }
}

export function expectThat(isSo: boolean, came: string): void {
  if (!isSo) throw new WrongStep(came);
}

/** Why a step that needs a program cannot be tried here, or nothing when the program is there. */
export function lacksProgram(name: string): string | undefined {
  return runProgram(name, ["--version"]).status === 0 ? undefined : `${name} is not on this machine`;
}

/** An answer to wrong use has to be a refusal in plain words: it says what was expected, is short, and shows no error of the program itself. */
export function expectPlainRefusal(result: RunResult, says: string): void {
  const text = `${result.stderr}${result.stdout}`;
  const isRaw = /\n\s+at .+:\d+:\d+|\b(?:TypeError|ReferenceError|SyntaxError|ZodError|ENOENT|EACCES)\b|undefined is not/.test(text);
  expectThat(result.status !== 0 && result.status !== null && !isRaw && text.length <= LONGEST_REFUSAL && text.includes(says), shown(result));
}

/** The commands the archive's command line lists; none when it cannot say, and then nothing is taken as lacking. */
async function commandsOf(walk: Walk): Promise<Set<string>> {
  const usage = await walk.start(process.execPath, [join(walk.engineDir, "mcp-server", "dist", "cli.js"), "--help"]);
  return new Set(usage.status === 0 ? [...usage.stdout.matchAll(/^ {2}([a-z][a-z-]+)\s/gm)].map((match) => match[1]) : []);
}

const SIDE_BY_SIDE = 4;

/** The steps as they are taken: one at a time, and those that stand apart a few together. */
function batchesOf(steps: WalkStep[]): WalkStep[][] {
  const batches: WalkStep[][] = [];
  for (const step of steps) {
    const last = batches.at(-1);
    if (step.isApart === true && last !== undefined && last[0].isApart === true && last.length < SIDE_BY_SIDE) last.push(step);
    else batches.push([step]);
  }
  return batches;
}

/** Why a step is not tried, or nothing when it can be. */
function heldBack(walk: Walk, step: WalkStep, commands: Set<string>, results: StepResult[]): { because: NotTriedBecause; reason: string } | undefined {
  const missing = (step.uses ?? []).filter((command) => commands.size > 0 && !commands.has(command));
  if (missing.length > 0) return { because: "version", reason: `version ${walk.version} has no command ${missing.join(", ")}` };
  const lacking = step.lacking?.(walk);
  if (lacking !== undefined) return { because: "system", reason: lacking };
  const needed = results.filter((result) => step.needs?.includes(result.name) && result.outcome !== "right");
  if (needed.length === 0) return undefined;
  // What only this system or this version lacks stays so for the steps that build on it.
  const cause = needed.find((result) => result.outcome === "wrong" || (result.outcome === "not-tried" && result.because === "earlier-step")) ?? needed[0];
  return { because: cause.outcome === "not-tried" ? cause.because : "earlier-step", reason: `it needs ${needed.map((result) => result.name).join(", ")}` };
}

async function takeStep(walk: Walk, step: WalkStep): Promise<StepResult> {
  const head = { name: step.name, expects: step.expects };
  try {
    await step.run(walk);
    return { ...head, outcome: "right" };
  } catch (error) {
    return { ...head, outcome: "wrong", came: error instanceof WrongStep ? error.message : `the step itself failed: ${(error as Error).stack ?? String(error)}` };
  }
}

/** Try each step in turn; what needs a step that was not right is named as not tried, and the others go on. */
export async function takeSteps(walk: Walk, steps: WalkStep[]): Promise<StepResult[]> {
  const commands = await commandsOf(walk);
  const results: StepResult[] = [];
  for (const batch of batchesOf(steps)) {
    results.push(
      ...(await Promise.all(
        batch.map(async (step): Promise<StepResult> => {
          const held = heldBack(walk, step, commands, results);
          return held === undefined ? takeStep(walk, step) : { name: step.name, expects: step.expects, outcome: "not-tried", ...held };
        }),
      )),
    );
  }
  return results;
}

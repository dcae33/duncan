import { spawn, type ChildProcess } from "node:child_process";

/** Node's own options that make a spawned command believe its error output is a terminal, where a test is about what a person at one is told. */
export const AS_IN_A_TERMINAL = ["--import", "data:text/javascript,process.stderr.isTTY=true"];

const quoted = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

/** The command on a real pseudo-terminal, made by the system's `script`: what it shows arrives on the child's output. */
export function inPseudoTerminal(program: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }): ChildProcess {
  return spawn("script", ["-qfec", `exec ${[program, ...args].map(quoted).join(" ")}`, "/dev/null"], { ...options, stdio: ["pipe", "pipe", "pipe"] });
}

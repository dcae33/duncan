import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { constants } from "node:os";
import { join } from "node:path";

/**
 * The first program inside a sandbox, run by node from the built engine and needing nothing but node.
 * It opens each door on the sandbox's own loopback and leads every connection to the door's socket
 * outside, then runs the session's command, whose output, exit code and signals pass through as they
 * are. A door that cannot be opened ends it before the command starts.
 *
 * Its arguments: the doors as JSON, then `--`, then the command.
 */

export interface InsideDoor {
  name: string;
  port: number;
  socket: string;
}

/** The built program, under the engine's mcp-server folder. */
export const INSIDE_PROGRAM = join("dist", "sandbox", "inside.js");

/** The arguments for node that run a command inside behind its doors. */
export function insideArguments(programPath: string, doors: readonly InsideDoor[], command: readonly string[]): string[] {
  return [programPath, JSON.stringify(doors.map(({ name, port, socket }) => ({ name, port, socket }))), "--", ...command];
}

const DOOR_HOST = "127.0.0.1";

/** As env and the shells end when they cannot run what they were given. */
const DOOR_FAILED = 125;
const NOT_STARTED = 127;

const FORWARDED_SIGNALS: NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP", "SIGQUIT", "SIGUSR1", "SIGUSR2", "SIGWINCH"];

function openDoor(door: InsideDoor): Promise<Server> {
  return new Promise((resolve, reject) => {
    try {
      if (!statSync(door.socket).isSocket()) return reject(new Error(`${door.socket} is not a socket`));
    } catch {
      return reject(new Error(`${door.socket} cannot be reached from inside`));
    }
    const server = createServer((incoming) => {
      const outgoing = connect(door.socket);
      incoming.pipe(outgoing);
      outgoing.pipe(incoming);
      outgoing.on("error", () => incoming.destroy());
      incoming.on("error", () => outgoing.destroy());
    });
    server.once("error", (error: NodeJS.ErrnoException) => reject(new Error(`${DOOR_HOST}:${door.port} cannot be listened on (${error.code ?? error.message})`)));
    server.listen(door.port, DOOR_HOST, () => resolve(server));
  });
}

function parsedArguments(argv: readonly string[]): { doors: InsideDoor[]; command: string[] } | string {
  const separator = argv.indexOf("--");
  if (separator !== 1 || argv.length < 3) return "expected the doors as JSON, then --, then the command";
  try {
    const doors = JSON.parse(argv[0]) as unknown;
    if (!Array.isArray(doors) || !doors.every((door) => typeof door?.name === "string" && Number.isInteger(door?.port) && typeof door?.socket === "string")) return "the doors are not a list of a name, a port and a socket each";
    return { doors: doors as InsideDoor[], command: argv.slice(2) };
  } catch {
    return "the doors are not JSON";
  }
}

async function main(argv: readonly string[]): Promise<void> {
  const parsed = parsedArguments(argv);
  if (typeof parsed === "string") {
    process.stderr.write(`sandbox: ${parsed}\n`);
    process.exit(DOOR_FAILED);
  }
  for (const door of parsed.doors) {
    try {
      // Kept open by its listener for as long as the command runs.
      await openDoor(door);
    } catch (error) {
      process.stderr.write(`sandbox: the door ${door.name} cannot be opened: ${(error as Error).message}\n`);
      process.exit(DOOR_FAILED);
    }
  }

  const [program, ...rest] = parsed.command;
  const child = spawn(program, rest, { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals): void => void child.kill(signal);
  for (const signal of FORWARDED_SIGNALS) process.on(signal, forward);
  child.on("error", (error) => {
    process.stderr.write(`sandbox: ${program} could not be started: ${error.message}\n`);
    process.exit(NOT_STARTED);
  });
  child.on("exit", (code, signal) => {
    if (signal === null) process.exit(code ?? 1);
    // Ended the same way, so the starter sees the signal and not a number in its place.
    for (const forwarded of FORWARDED_SIGNALS) process.removeListener(forwarded, forward);
    process.kill(process.pid, signal);
    // A signal whose default is to go on would leave this running.
    setTimeout(() => process.exit(128 + (constants.signals[signal] ?? 0)), 100);
  });
}

if (process.argv[1]?.endsWith("/inside.js")) void main(process.argv.slice(2));

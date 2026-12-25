import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { constants } from "node:os";
import { join } from "node:path";

/**
 * The first program inside a sandbox, run by node from the built engine and needing nothing but node.
 * It opens each door on the sandbox's own loopback and leads every connection to the door's socket
 * outside, then runs the session's command, whose output, exit code and signals pass through as they
 * are. A door that cannot be opened ends it before the command starts, and so does a mount that shows
 * another folder than the starter meant: what was worked out by path is mounted by path a moment later,
 * and another session may change the folder between the two. The kernel's table of mounts, read here,
 * says what is really shown, and no session can change that any more.
 *
 * Its arguments: the doors as JSON, then optionally `--mounts` and the file of what is expected, then `--`, then the command.
 */

export interface InsideDoor {
  name: string;
  port: number;
  socket: string;
}

export interface Mount {
  place: string;
  /** The device and the folder on it that the mount shows. */
  shows: string;
}

/** What the mounts of a sandbox are expected to show, as the starter works it out from its own table. */
export interface ExpectedMounts {
  /** What the session writes: every mount under these is judged. */
  written: string[];
  /** Each place that must have a mount, with what it shows. */
  required: Record<string, string>;
  /** What else a place may show: what the machine has mounted there, which is carried along. */
  carried: Record<string, string[]>;
}

const unescaped = (text: string): string => text.replace(/\\([0-7]{3})/g, (_, digits: string) => String.fromCharCode(Number.parseInt(digits, 8)));

export function mountTable(text: string): Mount[] {
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [, , device, folder, place] = line.split(" ");
      return { place: unescaped(place), shows: `${device} ${unescaped(folder)}` };
    });
}

/** The first place whose mounts are not what was expected. */
export function changedPlace(expected: ExpectedMounts, mounts: readonly Mount[]): string | undefined {
  const isWritten = (place: string): boolean => expected.written.some((folder) => place === folder || place.startsWith(`${folder}/`));
  const unexpected = mounts.find((mount) => isWritten(mount.place) && expected.required[mount.place] !== mount.shows && !expected.carried[mount.place]?.includes(mount.shows));
  if (unexpected !== undefined) return unexpected.place;
  return Object.keys(expected.required).find((place) => !mounts.some((mount) => mount.place === place && mount.shows === expected.required[place]));
}

export const CHANGED_FOLDER = "sandbox: a folder changed while the sandbox was being built: ";

/** The built program, under the engine's mcp-server folder. */
export const INSIDE_PROGRAM = join("dist", "sandbox", "inside.js");

/** The arguments for node that run a command inside behind its doors. */
export function insideArguments(programPath: string, doors: readonly InsideDoor[], command: readonly string[], mountsFile?: string): string[] {
  return [programPath, JSON.stringify(doors.map(({ name, port, socket }) => ({ name, port, socket }))), ...(mountsFile === undefined ? [] : ["--mounts", mountsFile]), "--", ...command];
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

function parsedArguments(argv: readonly string[]): { doors: InsideDoor[]; command: string[]; mountsFile?: string } | string {
  const mountsFile = argv[1] === "--mounts" ? argv[2] : undefined;
  const separator = argv.indexOf("--");
  if (separator !== (mountsFile === undefined ? 1 : 3) || argv.length < separator + 2) return "expected the doors as JSON, then --, then the command";
  try {
    const doors = JSON.parse(argv[0]) as unknown;
    if (!Array.isArray(doors) || !doors.every((door) => typeof door?.name === "string" && Number.isInteger(door?.port) && typeof door?.socket === "string")) return "the doors are not a list of a name, a port and a socket each";
    return { doors: doors as InsideDoor[], command: argv.slice(separator + 1), ...(mountsFile === undefined ? {} : { mountsFile }) };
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
  if (parsed.mountsFile !== undefined) {
    const changed = changedPlace(JSON.parse(readFileSync(parsed.mountsFile, "utf-8")) as ExpectedMounts, mountTable(readFileSync("/proc/self/mountinfo", "utf-8")));
    if (changed !== undefined) {
      process.stderr.write(`${CHANGED_FOLDER}${changed}\n`);
      process.exit(DOOR_FAILED);
    }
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

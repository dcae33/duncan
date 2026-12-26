import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CLAUDE_PROGRAM } from "../models/claude-adapter.js";
import { BUBBLEWRAP_PROGRAM } from "../sandbox/bubblewrap.js";
import { findProgram } from "../sandbox/rules.js";
import { commandAt } from "../self-improving/paths.js";
import { SERVE_ENDS } from "./ends.js";

/**
 * The description of the host's service for systemd, of the account that runs the command. It is
 * printed and never installed: the person reads it and puts it in. A service has none of a terminal's
 * paths, so every program is named by its full path. Nothing in it is a secret.
 */

export class ServiceError extends Error {}

export interface ServiceContext {
  rootDir: string;
  /** The folder of the engine in use. */
  engineDir: string;
  /** Its path finds the programs; nothing else of it enters the description. */
  environment: NodeJS.ProcessEnv;
  home?: string;
  nodePath?: string;
  hasSystemd?: boolean;
}

const SYSTEM_PATHS = ["/usr/local/bin", "/usr/bin", "/bin"];

/** One name for each install, so that two installs of one account do not take each other's place. */
export const serviceName = (rootDir: string): string => `duncan-host-${createHash("sha256").update(rootDir).digest("hex").slice(0, 8)}.service`;

export const servicePath = (rootDir: string, home: string = homedir()): string => join(home, ".config", "systemd", "user", serviceName(rootDir));

/** A value as systemd reads it back: its percent sign starts no specifier and, in a quoted value, its quote ends none. */
const plain = (value: string): string => value.replace(/%/g, "%%");
const quoted = (value: string): string => `"${plain(value).replace(/"/g, '\\"')}"`;

/** The line that prints the description over the one in place: the shell empties a file it prints into before the command has run. */
const printedOver = (command: string, file: string): string => `${command} host-service > ${file}.new && mv ${file}.new ${file}`;

const commandLine = (context: ServiceContext): string => join(context.engineDir, "mcp-server", "dist", "cli.js");

export function describeService(context: ServiceContext): string {
  if (!(context.hasSystemd ?? existsSync("/run/systemd/system"))) throw new ServiceError("This command knows systemd alone, and this machine does not run it: describe the service to yours yourself, to run the command serve with this install as DUNCAN_ROOT.");
  const node = context.nodePath ?? process.execPath;
  const found = (name: string): string | undefined => findProgram(name, context.environment.PATH)?.foundAt;
  const claude = found(CLAUDE_PROGRAM);
  if (claude === undefined) throw new ServiceError(`The command line ${CLAUDE_PROGRAM} is not on the path of this terminal, and without it the service could start no session. Run this where \`${CLAUDE_PROGRAM}\` starts.`);
  const bubblewrap = found(BUBBLEWRAP_PROGRAM);
  const { rootDir } = context;
  const values = [rootDir, context.engineDir, node, claude, bubblewrap ?? ""];
  if (values.some((value) => /[\u0000-\u001f]/.test(value))) throw new ServiceError("A path of the install or of a program holds a control character, which a description of a service cannot carry.");
  // The service manager does not read either back as it is in the line that starts a program.
  const odd = values.find((value) => /[$\\]/.test(value));
  if (odd !== undefined) throw new ServiceError(`The path ${odd} holds a dollar sign or a backslash, which the service manager would not read back: give the install or the program a path without one.`);
  const paths = [...new Set([node, claude, ...(bubblewrap === undefined ? [] : [bubblewrap])].map((path) => dirname(path)).concat(SYSTEM_PATHS))];
  const name = serviceName(rootDir);
  const file = `~/.config/systemd/user/${name}`;
  const command = commandAt(rootDir);
  return [
    `# The service of the host of the install ${rootDir}, for systemd and the account that runs this.`,
    "# Printing it installs nothing. To put it in, type these in the install's folder:",
    "#   mkdir -p ~/.config/systemd/user",
    `#   ${printedOver(command, file)}`,
    `#   systemctl --user daemon-reload && systemctl --user enable --now ${name}`,
    "#   loginctl enable-linger      (it then runs with nobody signed in, from the system's start)",
    `# Its log:     journalctl --user -u ${name}`,
    `# Stop it:     systemctl --user stop ${name}`,
    `# Take it out: systemctl --user disable --now ${name} && rm ${file} && systemctl --user daemon-reload`,
    `# After an upgrade: print it again as above, then systemctl --user daemon-reload && systemctl --user restart ${name}`,
    `# Programs: node ${node}, ${CLAUDE_PROGRAM} ${claude}, ${BUBBLEWRAP_PROGRAM} ${bubblewrap ?? "not found"}.`,
    `# bubblewrap (${BUBBLEWRAP_PROGRAM}), which holds a session in its sandbox, makes namespaces of its own, the user's among them: so this service takes away no right (no RestrictNamespaces, PrivateUsers, NoNewPrivileges, SystemCallFilter, Protect or Private line), and none is to be added.`,
    "# systemd before 254 does not know the two lines that make the pause grow, and pauses 10 seconds each time.",
    "",
    "[Unit]",
    `Description=Duncan host of ${plain(rootDir)}`,
    "StartLimitIntervalSec=1200",
    "StartLimitBurst=8",
    "",
    "[Service]",
    "Type=exec",
    `WorkingDirectory=${plain(rootDir)}`,
    `Environment=${quoted(`PATH=${paths.join(delimiter)}`)}`,
    `Environment=${quoted(`DUNCAN_ROOT=${rootDir}`)}`,
    `ExecStart=${quoted(node)} ${quoted(commandLine(context))} serve`,
    "Restart=on-failure",
    "RestartSec=10",
    "RestartSteps=5",
    "RestartMaxDelaySec=120",
    `RestartPreventExitStatus=${SERVE_ENDS.willNotPass}`,
    "# The stop asks the host alone, which ends its runs; what is left after the limit is ended with it.",
    "KillMode=mixed",
    "TimeoutStopSec=45",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** What to tell of the description that is in place, or nothing when there is none or it is the one that would be printed. */
export function serviceFinding(context: ServiceContext): string | undefined {
  const path = servicePath(context.rootDir, context.home);
  let placed: string;
  try {
    placed = readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
  const again = `Once the engine in use is the one to run, print it again with ${printedOver(commandAt(context.rootDir), path)}, then systemctl --user daemon-reload && systemctl --user restart ${serviceName(context.rootDir)}.`;
  if (!placed.includes(` ${quoted(commandLine(context))} serve`)) return `The service of the host, ${path}, names an old engine and not ${context.engineDir}. ${again}`;
  try {
    return placed === describeService(context) ? undefined : `The service of the host, ${path}, is not the one host-service would print now. ${again}`;
  } catch {
    // A terminal that cannot find the programs cannot say what the description would be.
    return undefined;
  }
}

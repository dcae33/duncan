import { commandAt } from "../self-improving/paths.js";
import { STARTED_SESSION_VARIABLE } from "../tests-for/send-back.js";
import { agentVariableOf } from "../utils/agent-session.js";
import type { HostNetwork } from "../workspaces/part-settings.js";
import { isWayShut, readDevices, removeAllDevices, removeDevice, reopenWay, shutWay, type Device } from "./devices.js";
import { ownNameOf } from "./network.js";
import { dropTerminalCode, openTerminalCode, spacedCode } from "./pairing.js";

/**
 * The devices from a terminal. `devices` lists and closes: it names them, takes one or all off and
 * shuts the way from the network, which an agent may do on the person's word, since it only closes.
 * `devices-code` shows the code that pairs one and opens a shut way again: the person's alone, in a
 * terminal of their own, refused to whatever an agent or a session could be running.
 */

export class DevicesCommandError extends Error {}

const ACTIONS = ["list", "remove", "remove-all", "shut"] as const;

export interface DevicesContext {
  rootDir: string;
  network: HostNetwork;
  /** Set where a program runs the host, which pairs no device. */
  isRunByProgram?: boolean;
  /** Why the host that runs keeps the way closed for now, if one runs and does. */
  closedBecause?: () => string | undefined;
  now?: () => Date;
}

const markOfAgent = (environment: NodeJS.ProcessEnv): string | undefined => agentVariableOf(environment, [STARTED_SESSION_VARIABLE]);

/** Git Bash on Windows gives Node no terminal though a person sits at it, and names itself in MSYSTEM; else no terminal means nobody, as under a service manager or a task scheduler. */
export function hasPersonsTerminal(platform: NodeJS.Platform, isTerminal: { stdin: boolean; stdout: boolean; stderr: boolean }, environment: NodeJS.ProcessEnv): boolean {
  if (isTerminal.stderr) return true;
  return platform === "win32" && (environment.MSYSTEM ?? "") !== "" && !isTerminal.stdin && !isTerminal.stdout && markOfAgent(environment) === undefined;
}

export interface CodeContext extends DevicesContext {
  environment: NodeJS.ProcessEnv;
  terminal: { isTerminal: boolean; show: (text: string) => void };
  isHostRunning: () => boolean;
}

function addressOf(network: HostNetwork): string | undefined {
  return "setting" in network && network.setting !== undefined ? ownNameOf(network.setting.name, network.setting.port).origin : undefined;
}

const NOTHING_TO_PAIR = "A program runs this host (hostProgram in config.json), so no device is paired with it.";

/** Where a code is shown, for whoever asked for something here. */
function toPair(context: DevicesContext): string {
  if (context.isRunByProgram === true) return NOTHING_TO_PAIR;
  const address = addressOf(context.network);
  const first = `the first one, and one after all are lost, gets its code from \`${commandAt(context.rootDir)} devices-code\`, typed by the person in their own terminal`;
  return address === undefined ? `No way from the network is set (hostNetwork in config.json), so there is nothing to pair.` : `A paired device shows a code on its page of devices (${address}/devices); ${first}.`;
}

function wayOf(context: DevicesContext): { way: "open" | "shut" | "not set" } | { way: "closed"; why: string } {
  if (isWayShut(context.rootDir)) return { way: "shut" };
  if (addressOf(context.network) === undefined) return { way: "not set" };
  const why = context.closedBecause?.();
  return why === undefined ? { way: "open" } : { way: "closed", why };
}

function listed(context: DevicesContext): Device[] {
  const read = readDevices(context.rootDir);
  if ("problem" in read) throw new DevicesCommandError(read.problem);
  return read.devices;
}

/** A session the host started cannot write the host's records, and is told where the person can. */
function writing<T>(context: DevicesContext, act: () => T): T {
  try {
    return act();
  } catch (error) {
    if (!["EROFS", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    throw new DevicesCommandError(`This session cannot change the host's records, so nothing was changed: the person takes the device off on the page of devices${addressOf(context.network) === undefined ? "" : ` (${addressOf(context.network)}/devices)`}.`);
  }
}

export function devicesCommand(given: Record<string, unknown>, context: DevicesContext): Record<string, unknown> {
  const unknown = Object.keys(given).filter((field) => !["action", "device"].includes(field));
  if (unknown.length > 0) throw new DevicesCommandError(`Unknown field: ${unknown.join(", ")}. devices takes action (${ACTIONS.join(", ")}) and, with remove, device.`);
  const action = given.action ?? "list";
  const way = (): Record<string, unknown> => ({ ...wayOf(context), ...(addressOf(context.network) === undefined ? {} : { address: addressOf(context.network) }) });
  if (action === "list") {
    return { ...way(), devices: listed(context).map(({ id, name, pairedAt, lastUsedAt }) => ({ id, name, pairedAt, lastUsedAt })), toPair: toPair(context) };
  }
  if (action === "remove") {
    const devices = listed(context);
    const byId = devices.filter((device) => device.id === given.device);
    const found = byId.length > 0 ? byId : devices.filter((device) => device.name === given.device);
    if (found.length === 0) throw new DevicesCommandError(`No device has the id or name ${JSON.stringify(given.device ?? null)}; nothing was taken off. The devices: ${devices.map((device) => `${device.id} (${device.name})`).join(", ") || "none"}.`);
    if (found.length > 1) throw new DevicesCommandError(`Several devices are named ${JSON.stringify(given.device)}; nothing was taken off. Name one by its id: ${found.map((device) => `${device.id} (paired ${device.pairedAt}, last used ${device.lastUsedAt})`).join(", ")}.`);
    writing(context, () => removeDevice(context.rootDir, found[0].id));
    return { removed: [found[0].name], toPair: toPair(context) };
  }
  if (action === "remove-all" || action === "shut") {
    const read = readDevices(context.rootDir);
    const names = "problem" in read ? [] : read.devices.map((device) => device.name);
    writing(context, () => {
      // Shut first, so that a host that runs stops answering the network while the rest is done.
      if (action === "shut") shutWay(context.rootDir, context.now?.() ?? new Date());
      removeAllDevices(context.rootDir);
      dropTerminalCode(context.rootDir);
    });
    return { removed: names, ...way(), ...(action === "shut" && context.isRunByProgram !== true ? { toOpenAgain: `${commandAt(context.rootDir)} devices-code '{"reopen":true}', typed by the person in their own terminal` } : { toPair: toPair(context) }) };
  }
  throw new DevicesCommandError(`devices takes the actions ${ACTIONS.join(", ")}. It shows no code and opens nothing. ${toPair(context)}`);
}

export function devicesCodeCommand(given: Record<string, unknown>, context: CodeContext): Record<string, unknown> {
  const refuse = (why: string): DevicesCommandError => new DevicesCommandError(`Refused, no code was made and nothing was changed: ${why}. ${toPair(context)}`);
  const variable = markOfAgent(context.environment);
  if (variable !== undefined) throw refuse(`${variable} says an agent is running this command, and the code is the person's alone`);
  if (!context.terminal.isTerminal) throw refuse("there is no terminal to show it in, and only a person at one is shown a code");
  if (Object.keys(given).some((field) => field !== "reopen")) throw refuse("devices-code takes reopen:true and nothing else");
  if (context.isRunByProgram === true) throw new DevicesCommandError(NOTHING_TO_PAIR);
  const address = addressOf(context.network);
  if (address === undefined) throw new DevicesCommandError("problem" in context.network ? context.network.problem : "No way from the network is set (hostNetwork in config.json), so there is nothing to pair.");
  const reopens = isWayShut(context.rootDir);
  if (reopens && given.reopen !== true) throw new DevicesCommandError(`The way from the network is shut. To open it again: ${commandAt(context.rootDir)} devices-code '{"reopen":true}'.`);
  if (reopens) reopenWay(context.rootDir);
  const now = context.now?.() ?? new Date();
  const { code, until } = openTerminalCode(context.rootDir, now);
  const host = !context.isHostRunning() ? "Start the host (serve) before the code ends." : reopens ? "Start the host again (serve) before the code ends: the one that runs stays on this machine alone." : "";
  const way = wayOf(context);
  const closed = way.way === "closed" ? `The way from the network is closed for now: ${way.why} Nothing answers at that address until the host opens it.` : "";
  context.terminal.show(
    [`Code: ${spacedCode(code)}`, `Open ${address} on the new device and type it there. Type it nowhere else, and never into a chat. It is for one device and ends in five minutes, at ${new Date(until).toLocaleTimeString()}.`, ...[closed, host].filter((line) => line !== "")].join("\n"),
  );
  return { shown: true, address, until, ...(way.way === "closed" ? way : {}) };
}

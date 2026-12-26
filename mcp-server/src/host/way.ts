import { networkInterfaces } from "node:os";
import { startServer, type ServeHandle } from "../dashboard/server.js";
import type { NetworkSetting } from "../workspaces/part-settings.js";
import { isWayShut } from "./devices.js";
import { AddressFault, checkNetwork, listenedAddress, netmaskOf, type Closure, type Interfaces, type NetworkHost } from "./network.js";

/**
 * The way from the network of a running host. It is open on one address, or closed while that address is
 * not there or would not pass the checks of a start. The host looks now and then, closes what listens,
 * and opens again only through the whole of those checks; while closed nothing listens and nothing falls
 * back to another address. Who is paired and what the sessions do is not of this module.
 */

export const ADDRESS_LOOKED_FOR_EVERY_MS = 5_000;
/** How long the pages say that the way was closed. */
const CLOSURE_SAID_MS = 24 * 60 * 60_000;

export interface FollowedWay {
  /** Stays the same while the server behind it comes and goes. */
  handle: ServeHandle;
  /** Why the way is closed now. */
  closedBecause: () => string | undefined;
  /** Begin looking; told whenever the reason the way is closed changes. */
  watch: (onChange: (closed: string | undefined) => void) => void;
  stop: () => void;
}

export interface WayContext {
  rootDir: string;
  setting: NetworkSetting;
  outside: readonly string[];
  refusals: NetworkHost["refusals"];
  /** Start the server on what passed the checks. */
  serve: (network: NetworkHost) => ReturnType<typeof startServer>;
  interfaces?: () => Interfaces;
  lookEveryMs?: number;
  /** True from the moment the host is to end, before it stops the way. */
  isHostEnding?: () => boolean;
}

const isWaitedOut = (error: unknown): boolean => error instanceof AddressFault || (error as NodeJS.ErrnoException).code === "EADDRNOTAVAIL";

/** Open the way, or wait closed for a fault of the addresses; every other fault of this first opening is the caller's. */
export async function followWay(context: WayContext): Promise<FollowedWay> {
  const { setting, rootDir } = context;
  const interfaces = context.interfaces ?? networkInterfaces;
  let server: ServeHandle | undefined;
  let listening: { listen: string; netmask: string } | undefined;
  let closed: string | undefined;
  let closedSince: string | undefined;
  let closure: Closure | undefined;
  let timer: NodeJS.Timeout | undefined;
  let looking: Promise<void> | undefined;
  let isOver = false;
  let tell: (closed: string | undefined) => void = () => {};
  let isUntold = false;

  /** After the end or a shut nothing is opened, said or recorded: the record is another's. */
  const isDone = (): boolean => isOver || context.isHostEnding?.() === true || isWayShut(rootDir);

  /** A record that cannot be written, as on a full disk, must not end the host: it is written at a later look. */
  const report = (): void => {
    try {
      tell(closed);
      isUntold = false;
    } catch (error) {
      if (!isUntold) console.error(`The record of the host could not be written: ${(error as Error).message}. The host goes on and tries again.`);
      isUntold = true;
    }
  };

  /** Open through the whole of the checks of a start; the address it listens on then. */
  const openWay = async (): Promise<string> => {
    const network = checkNetwork(setting, context.outside, undefined, interfaces());
    server = await context.serve({
      ...network,
      outside: context.outside,
      refusals: context.refusals,
      closure: () => (closure !== undefined && Date.now() - Date.parse(closure.until) < CLOSURE_SAID_MS ? closure : undefined),
    });
    listening = network;
    return network.listen;
  };

  /** Say a reason once, when it is new. */
  const sayClosed = (why: string): void => {
    if (why === closed) return;
    closed = why;
    if (isDone()) return;
    closedSince ??= new Date().toISOString();
    console.error(`The way from the network is closed: ${why} Nothing listens; the host looks for it and opens it when it can.`);
    report();
  };

  /** Why what listens must not go on listening, if it must not. */
  const faultOfOpen = (present: { listen: string; netmask: string }): string | undefined => {
    try {
      const table = interfaces();
      const address = listenedAddress(setting, table);
      const netmask = netmaskOf(address, table, setting.address);
      if (netmask === undefined) return `The address ${address} of the setting is one no network interface of this machine has.`;
      return address === present.listen && netmask === present.netmask ? undefined : `The address of this machine changed from ${present.listen} to ${address}, or its network did.`;
    } catch (error) {
      return (error as Error).message;
    }
  };

  const look = async (): Promise<void> => {
    // A shut way is never opened again from here.
    if (isDone()) return;
    if (isUntold) report();
    let why: string | undefined;
    if (listening !== undefined) {
      why = faultOfOpen(listening);
      if (why === undefined) return;
      listening = undefined;
      await server?.close();
      server = undefined;
      sayClosed(why);
    }
    // The end or the shut may have come while the old address closed.
    if (isDone()) return;
    let opened: string;
    try {
      opened = await openWay();
    } catch (error) {
      sayClosed((error as Error).message);
      return;
    }
    // The end or the shut may have come while it opened: nothing of it stays.
    if (isDone()) {
      listening = undefined;
      await server?.close();
      server = undefined;
      return;
    }
    closure = { from: String(closedSince), until: new Date().toISOString(), why: String(closed) };
    closed = undefined;
    closedSince = undefined;
    console.error(`The way from the network is open again, on ${opened}.`);
    report();
  };

  try {
    await openWay();
  } catch (error) {
    if (!isWaitedOut(error)) throw error;
    sayClosed((error as Error).message);
  }

  const stop = (): void => {
    isOver = true;
    clearInterval(timer);
  };
  return {
    handle: {
      get server() {
        return server?.server as ServeHandle["server"];
      },
      get broadcaster() {
        return server?.broadcaster as ServeHandle["broadcaster"];
      },
      get network() {
        return server?.network;
      },
      get port() {
        return server?.port ?? setting.port;
      },
      // A look that is opening when the end comes is waited for, so that nothing it opens stays behind.
      close: async () => {
        stop();
        await looking;
        await server?.close();
        server = undefined;
      },
    },
    closedBecause: () => closed,
    watch: (onChange) => {
      tell = onChange;
      // Not unreferenced: with the way closed this is all that keeps the host alive.
      timer = setInterval(() => {
        looking ??= look().finally(() => (looking = undefined));
      }, context.lookEveryMs ?? ADDRESS_LOOKED_FOR_EVERY_MS);
    },
    stop,
  };
}

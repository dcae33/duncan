import { createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";
import { statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { BlockList, isIP, isIPv6, type Socket } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { readOwnedFile } from "../models/credential.js";
import type { OwnName } from "../utils/local-request.js";
import type { NetworkSetting } from "../workspaces/part-settings.js";
import type { RefusalLog } from "./refusals.js";

/**
 * The one encrypted address other devices use. The setting names the name, the one address to listen
 * on (in numbers, or as the network interface whose one private address it is), the port and the files of a certificate and its key, which are read by the rule a credential's
 * file has. Every fault closes the host and none opens it. Before a request is read, a sender from
 * outside the network is dropped, and strangers are held to their own places, apart from those of
 * known devices: a new connection pushes out the oldest stranger, so a flood does not keep anybody out.
 */

export class NetworkProblem extends Error {
  constructor(
    message: string,
    /** Whether the same start may succeed later with nothing changed by a person, as when a network comes up late. */
    readonly mayPass = false,
  ) {
    super(message);
  }
}

/** A fault of the machine's addresses, which time or another network puts right: the host waits it out by itself. */
export class AddressFault extends NetworkProblem {
  constructor(message: string) {
    super(message, true);
  }
}

const DAY_MS = 86_400_000;
const WARNING_DAYS = 30;
const TLS = { minVersion: "TLSv1.2", maxVersion: "TLSv1.3" } as const;

export interface NetworkLimits {
  headerBytes: number;
  headerCount: number;
  bodyBytes: number;
  headersMs: number;
  requestMs: number;
  keepAliveMs: number;
  /** How long a connection may stay without a checked request of a known device. */
  strangerMs: number;
  strangersPerAddress: number;
  strangers: number;
  /** The places of an address a known device used lately, which strangers elsewhere cannot fill. */
  knownPerAddress: number;
}

export const NETWORK_LIMITS: NetworkLimits = {
  headerBytes: 16 * 1024,
  headerCount: 64,
  bodyBytes: 1024 * 1024,
  headersMs: 10_000,
  requestMs: 30_000,
  keepAliveMs: 5_000,
  strangerMs: 30_000,
  strangersPerAddress: 8,
  strangers: 64,
  knownPerAddress: 32,
};

export interface Certificate {
  certificatePem: string;
  keyPem: string;
  validFrom: Date;
  validTo: Date;
}

export interface CheckedNetwork extends Certificate {
  setting: NetworkSetting;
  /** The one address to listen on, and the mask of its network, by which the senders are judged. */
  listen: string;
  netmask: string;
  isOfNetwork: (address: string | undefined) => boolean;
}

/** The certificate and its key as read and checked, or why the host must not use them. */
export function readCertificate(setting: NetworkSetting, outside: readonly string[], now: () => Date = () => new Date()): Certificate {
  const read = (path: string, what: string): string => readOwnedFile(path, outside, (why) => new NetworkProblem(`The ${what} file ${path} ${why}.`)).text;
  const certificatePem = read(setting.certificateFile, "certificate");
  const keyPem = read(setting.keyFile, "key");
  let parsed: X509Certificate;
  try {
    parsed = new X509Certificate(certificatePem);
  } catch {
    throw new NetworkProblem(`The certificate file ${setting.certificateFile} cannot be read as a certificate in PEM form.`);
  }
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(keyPem);
  } catch {
    // The reader's own message is left out: it must not carry any of the file.
    throw new NetworkProblem(`The key file ${setting.keyFile} cannot be read as a key without a passphrase in PEM form.`);
  }
  if (!parsed.checkPrivateKey(privateKey)) throw new NetworkProblem(`The key file ${setting.keyFile} does not belong to the certificate ${setting.certificateFile}.`);
  const validFrom = new Date(parsed.validFrom);
  const validTo = new Date(parsed.validTo);
  if (now() < validFrom) throw new NetworkProblem(`The certificate ${setting.certificateFile} is not valid before ${validFrom.toISOString()}: check it, and the machine's clock.`, true);
  if (now() >= validTo) throw new NetworkProblem(`The certificate ${setting.certificateFile} expired on ${validTo.toISOString()}: renew it.`);
  const isForName = isIP(setting.name) === 0 ? parsed.checkHost(setting.name) !== undefined : parsed.checkIP(setting.name) !== undefined;
  if (!isForName) throw new NetworkProblem(`The certificate ${setting.certificateFile} is not for ${setting.name}, the name the setting gives the devices.`);
  return { certificatePem, keyPem, validFrom, validTo };
}

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8);
PRIVATE.addSubnet("172.16.0.0", 12);
PRIVATE.addSubnet("192.168.0.0", 16);
PRIVATE.addSubnet("169.254.0.0", 16);
PRIVATE.addSubnet("127.0.0.0", 8);
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addAddress("::1", "ipv6");

/** What a machine gives itself when nobody gave it one, which leads no device to it. */
const SELF_GIVEN = new BlockList();
SELF_GIVEN.addSubnet("169.254.0.0", 16);

const family = (address: string): "ipv4" | "ipv6" => (isIPv6(address) ? "ipv6" : "ipv4");
const unmapped = (address: string): string => address.replace(/^::ffff:(?=\d+\.)/i, "");
const isPrivate = (address: string): boolean => isIP(address) !== 0 && PRIVATE.check(address, family(address));
const isSelfGiven = (address: string): boolean => isIP(address) !== 0 && SELF_GIVEN.check(address, family(address));
const bitsOf = (netmask: string): number =>
  netmask
    .split(netmask.includes(":") ? ":" : ".")
    .map((part) => (parseInt(part || "0", netmask.includes(":") ? 16 : 10).toString(2).match(/1/g) ?? []).length)
    .reduce((sum, ones) => sum + ones, 0);

export type Interfaces = Record<string, NetworkInterfaceInfo[] | undefined>;

/** An own key alone: a name such as "constructor" is no interface. */
const hasInterface = (interfaces: Interfaces, name: string): boolean => Object.prototype.hasOwnProperty.call(interfaces, name);

/** The entry of the address: of the interface the setting names, since another may hold the same address with another mask. */
function entryOf(address: string, interfaces: Interfaces, named: string): NetworkInterfaceInfo | undefined {
  const entries = isIP(named) !== 0 ? Object.values(interfaces).flatMap((given) => given ?? []) : hasInterface(interfaces, named) ? (interfaces[named] ?? []) : [];
  return entries.find((entry) => entry.address === address);
}

/** Whether an address is a private one of the network the listened address is on, or of this machine itself. */
export function networkOf(listened: string, interfaces: Interfaces = networkInterfaces(), named: string = listened): (address: string | undefined) => boolean {
  const own = entryOf(listened, interfaces, named);
  if (own === undefined) throw new AddressFault(`The address ${listened} of the setting is one no network interface of this machine has.`);
  const network = new BlockList();
  network.addSubnet(listened, bitsOf(own.netmask), family(listened));
  const itself = new BlockList();
  itself.addSubnet("127.0.0.0", 8);
  itself.addAddress("::1", "ipv6");
  return (given) => {
    const address = unmapped(given ?? "");
    return isPrivate(address) && (network.check(address, family(address)) || itself.check(address, family(address)));
  };
}

const NEVER_PUBLIC = "The host never listens on every address or on a public one.";

/** The one address to listen on: the setting's own, or the one private IPv4 address of the interface it names. */
export function listenedAddress(setting: NetworkSetting, interfaces: Interfaces): string {
  const named = setting.address;
  if (isIP(named) !== 0) {
    if (isSelfGiven(named)) throw new NetworkProblem(`The address ${named} of the setting is one a machine gave itself for want of another: name the one address the home network or the tunnel gives this machine.`);
    if (!isPrivate(named)) throw new NetworkProblem(`The address ${named} of the setting is not a private address of a network: name the one address this machine has on the home network. ${NEVER_PUBLIC}`);
    return named;
  }
  // The host listens on the one chosen address alone, so what else the interface has does not matter, except a public one of the same kind.
  const isThere = hasInterface(interfaces, named);
  const found = (isThere ? (interfaces[named] ?? []) : []).map((entry) => entry.address).filter((address) => isIP(address) === 4 && !isSelfGiven(address));
  // The system lists only the interfaces that have an address.
  const others = isThere ? "" : ` The interfaces that have one: ${Object.keys(interfaces).sort().join(", ") || "none"}.`;
  if (found.length === 0) throw new AddressFault(`The interface ${named} of the setting has no address: it is not there, or it has none yet.${others}`);
  const open = found.find((address) => !isPrivate(address));
  if (open !== undefined) throw new AddressFault(`The interface ${named} of the setting has a public address, ${open}. ${NEVER_PUBLIC}`);
  if (found.length > 1) throw new AddressFault(`The interface ${named} of the setting has more than one private address (${found.join(", ")}): name the one to listen on, in numbers.`);
  if (isIP(setting.name) !== 0 && setting.name !== found[0]) throw new AddressFault(`The name ${setting.name} of the setting is an address, and the interface ${named} has ${found[0]}: the devices would not be led to the host.`);
  return found[0];
}

export const netmaskOf = (address: string, interfaces: Interfaces, named: string = address): string | undefined => entryOf(address, interfaces, named)?.netmask;

/** Everything of the setting checked, before anything listens. */
export function checkNetwork(setting: NetworkSetting, outside: readonly string[], now: () => Date = () => new Date(), interfaces: Interfaces = networkInterfaces()): CheckedNetwork {
  const listen = listenedAddress(setting, interfaces);
  const isOfNetwork = networkOf(listen, interfaces, setting.address);
  return { setting, listen, netmask: String(netmaskOf(listen, interfaces, setting.address)), isOfNetwork, ...readCertificate(setting, outside, now) };
}

/** From when the pages say that the certificate ends. */
export const warnsFrom = (validFrom: Date, validTo: Date): Date => new Date(validTo.getTime() - Math.min(WARNING_DAYS * DAY_MS, (validTo.getTime() - validFrom.getTime()) / 3));

/** The host header and the origin a browser sends for the setting's name. */
export function ownNameOf(name: string, port: number): OwnName {
  const host = isIPv6(name) ? `[${name}]` : name.toLowerCase();
  return port === 443 ? { hosts: [host, `${host}:443`], origin: `https://${host}` } : { hosts: [`${host}:${port}`], origin: `https://${host}:${port}` };
}

/** A time the way was closed while the host ran, for its pages to say once it is open again. */
export interface Closure {
  from: string;
  until: string;
  why: string;
}

export interface NetworkHost extends CheckedNetwork {
  closure?: () => Closure | undefined;
  /** The folders the certificate and its key must lie outside of. */
  outside: readonly string[];
  refusals: RefusalLog;
  /** How often the files are looked at for a renewed certificate. */
  reloadMs?: number;
  limits?: Partial<NetworkLimits>;
  now?: () => Date;
}

export interface NetworkServer {
  server: Server;
  limits: NetworkLimits;
  /** A request of this connection was checked and a known device sent it: it gives up its stranger's place. */
  admit: (request: IncomingMessage) => void;
  /** When the certificate in use ends, and whether that is near. */
  ends: () => { at: string; isNear: boolean };
  close: () => void;
}

interface Place {
  socket: Socket;
  address: string;
  timer: NodeJS.Timeout;
}

const connectionOf = (socket: { remoteAddress?: string; remotePort?: number }): string => `${socket.remoteAddress} ${socket.remotePort}`;

export function createNetworkServer(network: NetworkHost, onRequest: (request: IncomingMessage, response: ServerResponse) => void): NetworkServer {
  const limits = { ...NETWORK_LIMITS, ...network.limits };
  const now = network.now ?? (() => new Date());
  let current: Certificate = network;
  const server = createServer(
    {
      ...TLS,
      cert: current.certificatePem,
      key: current.keyPem,
      maxHeaderSize: limits.headerBytes,
      headersTimeout: limits.headersMs,
      requestTimeout: limits.requestMs,
      keepAliveTimeout: limits.keepAliveMs,
      handshakeTimeout: limits.headersMs,
      connectionsCheckingInterval: Math.min(1000, limits.headersMs),
    },
    onRequest,
  );
  server.maxHeadersCount = limits.headerCount;

  /** Connections that have shown no known device yet, oldest first. */
  const unchecked = new Map<string, Place>();
  /** Addresses a known device asked from. */
  const known = new Set<string>();
  const leave = (connection: string): void => {
    clearTimeout(unchecked.get(connection)?.timer);
    unchecked.delete(connection);
  };
  const push = (connection: string): void => {
    const place = unchecked.get(connection);
    if (place === undefined) return;
    leave(connection);
    network.refusals.note(place.address);
    place.socket.destroy();
  };
  server.prependListener("connection", (socket: Socket) => {
    const address = socket.remoteAddress ?? "";
    if (!network.isOfNetwork(address)) {
      network.refusals.note(address);
      socket.destroy();
      return;
    }
    const pool = [...unchecked].filter(([, place]) => known.has(place.address) === known.has(address));
    const ofAddress = pool.filter(([, place]) => place.address === address);
    if (ofAddress.length >= (known.has(address) ? limits.knownPerAddress : limits.strangersPerAddress)) push(ofAddress[0][0]);
    else if (!known.has(address) && pool.length >= limits.strangers) push(pool[0][0]);
    const connection = connectionOf(socket);
    unchecked.set(connection, { socket, address, timer: setTimeout(() => push(connection), limits.strangerMs).unref() });
    socket.once("close", () => leave(connection));
  });

  const stamp = (): string =>
    [network.setting.certificateFile, network.setting.keyFile]
      .map((path) => {
        try {
          const stats = statSync(path);
          return `${stats.ino} ${stats.size} ${stats.mtimeMs} ${stats.mode}`;
        } catch {
          return "gone";
        }
      })
      .join("|");
  let taken = stamp();
  const reload = setInterval(() => {
    const present = stamp();
    if (present === taken) return;
    taken = present;
    try {
      current = readCertificate(network.setting, network.outside, now);
      server.setSecureContext({ ...TLS, cert: current.certificatePem, key: current.keyPem });
    } catch (error) {
      // The one in use stays while the new one is faulty or half written.
      console.error(`The renewed certificate was not taken up: ${(error as Error).message}`);
    }
  }, network.reloadMs ?? 60_000).unref();

  return {
    server,
    limits,
    admit: (request) => {
      known.add(request.socket.remoteAddress ?? "");
      leave(connectionOf(request.socket));
    },
    ends: () => ({ at: current.validTo.toISOString(), isNear: now() >= warnsFrom(current.validFrom, current.validTo) }),
    close: () => {
      clearInterval(reload);
      for (const [connection, place] of unchecked) {
        leave(connection);
        place.socket.destroy();
      }
    },
  };
}

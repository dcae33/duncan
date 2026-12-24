import { createHash, randomBytes, randomInt, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { addDevice, deviceHolds, noteTold, readDevices, removeDevice, replaceOwnedFile, replaceSecond, touchDevice, type Device } from "./devices.js";
import type { RefusalLog } from "./refusals.js";
import { PASS_HEADER, PASS_STORAGE } from "./pass.js";
import type { Asker, StrangerAnswer, WhoAsks } from "./who-asks.js";

/**
 * Pairing, the second way of saying who asks. A code is shown to the person, on a paired device or in
 * their own terminal, and typed on the new device, which is given two values: a cookie no script reads
 * and a second value its browser keeps for the host's address. A code holds for five minutes, one
 * device and five wrong tries; ten wrong tries in an hour, over all codes, end all taking of codes for
 * an hour, which only a new code from the terminal ends sooner. A page's code lives in the host's
 * memory. The terminal is another process, so its code reaches the host as a slow digest in a file of
 * the owner's alone: a door into the host that a session could knock at would be worse.
 */

export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 10;
export const CODE_LIFE_MS = 5 * 60_000;
export const CODE_TRIES = 5;
export const PAUSE_AFTER_TRIES = 10;
export const PAUSE_MS = 60 * 60_000;
export const PAIR_PATH = "/pair";
export const CODE_NOT_TAKEN = "That code was not taken. A code lasts five minutes and is for one device. After many wrong tries none is taken for an hour, unless it is a new one from the terminal.";
const BODY_BYTES = 1024;
/** The longest a browser keeps a cookie; it is set again at every use. */
const COOKIE_SECONDS = 400 * 24 * 60 * 60;
const VALUE_BYTES = 32;

export const pendingCodeFile = (rootDir: string): string => join(rootDir, "assistant", "host", "pairing-code.json");

const stretch = promisify(scrypt) as (code: string, salt: string, length: number) => Promise<Buffer>;
const digestOf = (value: string): string => createHash("sha256").update(value).digest("hex");
const isSame = (given: string, kept: string): boolean => given.length === kept.length && timingSafeEqual(Buffer.from(given), Buffer.from(kept));
const typed = (code: string): string => code.replace(/[\s-]/g, "").toUpperCase();
const newCode = (): string => Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

/** A code as the person reads it, in two halves. */
export const spacedCode = (code: string): string => `${code.slice(0, CODE_LENGTH / 2)}-${code.slice(CODE_LENGTH / 2)}`;

interface OpenCode {
  salt: string;
  digest: string;
  until: number;
  tries: number;
}

function codeFor(now: Date): { code: string; salt: string; digest: string; until: number } {
  const code = newCode();
  const salt = randomBytes(16).toString("hex");
  return { code, salt, digest: scryptSync(code, salt, 32).toString("hex"), until: now.getTime() + CODE_LIFE_MS };
}

/** The terminal's code, for the running host to take up; the code itself is in the answer alone. */
export function openTerminalCode(rootDir: string, now: Date): { code: string; until: string } {
  const { code, salt, digest, until } = codeFor(now);
  mkdirSync(join(rootDir, "assistant", "host"), { recursive: true });
  replaceOwnedFile(pendingCodeFile(rootDir), { salt, digest, openedAt: now.toISOString(), until: new Date(until).toISOString() });
  return { code, until: new Date(until).toISOString() };
}

export const dropTerminalCode = (rootDir: string): void => rmSync(pendingCodeFile(rootDir), { force: true });

export type PairingAnswer = { paired: { device: Device; token: string; second: string } } | { refused: true };

export interface Pairing {
  /** A code for a paired device to show, unless wrong tries have paused the taking of codes. */
  openCode: () => { code: string; until: string } | { pausedUntil: string };
  take: (code: string, name: string) => Promise<PairingAnswer>;
  forget: () => void;
}

export function createPairing(rootDir: string, now: () => Date = () => new Date()): Pairing {
  let open: OpenCode | undefined;
  let wrong: number[] = [];
  let pausedUntil = 0;

  /** A code from the terminal replaces what is open and ends a pause: whoever typed it in the terminal is the person. */
  const takeUpTerminalCode = (): void => {
    let held: { salt?: unknown; digest?: unknown; openedAt?: unknown; until?: unknown };
    try {
      held = JSON.parse(readFileSync(pendingCodeFile(rootDir), "utf-8"));
    } catch {
      return;
    }
    dropTerminalCode(rootDir);
    const until = Math.min(Date.parse(String(held.until)), Date.parse(String(held.openedAt)) + CODE_LIFE_MS);
    if (typeof held.salt !== "string" || typeof held.digest !== "string" || !(until > now().getTime())) return;
    open = { salt: held.salt, digest: held.digest, until, tries: 0 };
    wrong = [];
    pausedUntil = 0;
  };

  const noteWrong = (): void => {
    const at = now().getTime();
    wrong = [...wrong.filter((time) => at - time < PAUSE_MS), at];
    if (wrong.length >= PAUSE_AFTER_TRIES) {
      pausedUntil = at + PAUSE_MS;
      wrong = [];
      open = undefined;
    }
  };

  return {
    openCode: () => {
      takeUpTerminalCode();
      if (now().getTime() < pausedUntil) return { pausedUntil: new Date(pausedUntil).toISOString() };
      const { code, salt, digest, until } = codeFor(now());
      open = { salt, digest, until, tries: 0 };
      return { code, until: new Date(until).toISOString() };
    },
    take: async (given, name) => {
      takeUpTerminalCode();
      const code = open;
      if (code === undefined || now().getTime() >= code.until || now().getTime() < pausedUntil) return { refused: true };
      // Counted before the slow comparison, so tries that arrive at once get no more than the five.
      if (code.tries >= CODE_TRIES) return { refused: true };
      code.tries += 1;
      const digest = (await stretch(typed(given).slice(0, 2 * CODE_LENGTH), code.salt, 32)).toString("hex");
      if (!isSame(digest, code.digest)) {
        noteWrong();
        return { refused: true };
      }
      // Another try that arrived at the same moment may have used it.
      if (open !== code) return { refused: true };
      open = undefined;
      const token = randomBytes(VALUE_BYTES).toString("base64url");
      const second = randomBytes(VALUE_BYTES).toString("base64url");
      const device = addDevice(rootDir, { name, tokenDigest: digestOf(token), secondDigest: digestOf(second), at: now() });
      return { paired: { device, token, second } };
    },
    forget: () => {
      open = undefined;
      dropTerminalCode(rootDir);
    },
  };
}

function cookieOf(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** A body of a stranger, read no further than a code and a name need; undefined when it is longer. */
function smallBody(request: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve) => {
    if (Number(request.headers["content-length"] ?? 0) > BODY_BYTES) {
      resolve(undefined);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_BYTES) resolve(undefined);
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    request.on("error", () => resolve(undefined));
    request.on("close", () => resolve(undefined));
  });
}

export interface PairedOptions {
  pairing: Pairing;
  now?: () => Date;
  stranger: StrangerAnswer;
  /** Why a request that changes something may not come from where it came from, or null. */
  refusalOfWrite: (request: IncomingMessage) => string | null;
  /** A try that was refused: a wrong code, or a cookie of no device. Nothing of what was tried is handed on. */
  onRefused?: (request: IncomingMessage) => void;
}

export interface PairedWhoAsks extends WhoAsks {
  readonly cookieName: string;
  /** End at once what a device that was just taken off holds open. */
  sweep: () => void;
  close: () => void;
}

export const NOT_A_PAIRED_DEVICE = "This browser is not a paired device of this host any more, or it lost what lets it change things: pair it again with a code.";

export function pairedWhoAsks(rootDir: string, options: PairedOptions): PairedWhoAsks {
  const now = options.now ?? (() => new Date());
  // Cookies go to a name whatever its port, so each install's has a name of its own.
  const cookieName = `__Host-duncan-device-${digestOf(rootDir).slice(0, 8)}`;
  const holds = deviceHolds(rootDir);
  const cookie = (token: string): string => `${cookieName}=${token}; Path=/; Max-Age=${COOKIE_SECONDS}; Secure; HttpOnly; SameSite=Strict`;

  const deviceOf = (request: IncomingMessage): Device | undefined => {
    const token = cookieOf(request, cookieName);
    const digest = digestOf(token ?? "");
    const read = readDevices(rootDir);
    let found: Device | undefined;
    // Every device is compared, so the time taken says nothing of which one came near.
    for (const device of "devices" in read ? read.devices : []) if (isSame(digest, device.tokenDigest) && token !== undefined) found = device;
    return found;
  };
  const askerOf = (device: Device): Asker => ({ id: device.id, name: device.name });

  const asks = (request: IncomingMessage): Asker | undefined => {
    const device = deviceOf(request);
    if (device === undefined) return undefined;
    try {
      touchDevice(rootDir, device.id, now());
    } catch {
      // A use that cannot be noted takes nothing from the device.
    }
    return askerOf(device);
  };

  const pair = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const answer = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", connection: "close", ...headers });
      response.end(JSON.stringify(body));
    };
    const text = await smallBody(request);
    if (text === undefined) {
      options.onRefused?.(request);
      answer(413, { error: CODE_NOT_TAKEN });
      return;
    }
    let given: { code?: unknown; name?: unknown } = {};
    try {
      given = JSON.parse(text) ?? {};
    } catch {
      // Not of the form: no code to try.
    }
    let taken: PairingAnswer = { refused: true };
    try {
      if (typeof given.code === "string") taken = await options.pairing.take(given.code, typeof given.name === "string" ? given.name : "");
    } catch {
      // A devices file that cannot be used pairs nobody.
    }
    if ("refused" in taken) {
      options.onRefused?.(request);
      answer(403, { error: CODE_NOT_TAKEN });
      return;
    }
    answer(200, { second: taken.paired.second, keep: PASS_STORAGE, name: taken.paired.device.name }, { "set-cookie": cookie(taken.paired.token) });
  };

  return {
    cookieName,
    everyAddress: true,
    asks,
    mayChange: (request) => {
      const device = deviceOf(request);
      const second = request.headers[PASS_HEADER];
      return device !== undefined && typeof second === "string" && isSame(digestOf(second), device.secondDigest) ? askerOf(device) : undefined;
    },
    // Safe on the cookie alone: it goes only to an encrypted server holding a certificate the phone trusts for this name, so it is the stronger of the two here.
    newSecond: (request) => {
      const device = deviceOf(request);
      if (device === undefined) return undefined;
      const second = randomBytes(VALUE_BYTES).toString("base64url");
      return replaceSecond(rootDir, device.id, digestOf(second)) ? second : undefined;
    },
    ownAddress: async (request, response) => {
      if (request.method !== "POST" || request.url !== PAIR_PATH || options.refusalOfWrite(request) !== null) return false;
      await pair(request, response);
      return true;
    },
    stranger: options.stranger,
    refusal: NOT_A_PAIRED_DEVICE,
    hold: (asker, end) => holds.hold(asker.id, end),
    renew: (request, response) => {
      const token = cookieOf(request, cookieName);
      if (token !== undefined && deviceOf(request) !== undefined) response.setHeader("set-cookie", cookie(token));
    },
    sweep: holds.sweep,
    close: holds.close,
  };
}

/** What the pages of a paired person's devices ask of the pairing; the server is handed this and reads no file of it itself. */
export interface DevicePages {
  list: () => { devices: Device[] } | { problem: string };
  /** A code for one more device, and the address it is to open. */
  openCode: () => { code: string; address: string } | { pausedUntil: string };
  /** False when there is no such device; what it held open is ended before this returns. */
  remove: (id: string) => boolean;
  /** The devices paired since this one was last told, each once. */
  newFor: (id: string) => Device[];
  refusals: Pick<RefusalLog, "unseen" | "seen">;
}

export function pairedDevices(rootDir: string, given: { pairing: Pairing; sweep: () => void; refusals: RefusalLog; address: () => string; now?: () => Date }): DevicePages {
  const now = given.now ?? (() => new Date());
  return {
    list: () => readDevices(rootDir),
    openCode: () => {
      const opened = given.pairing.openCode();
      return "pausedUntil" in opened ? opened : { code: spacedCode(opened.code), address: given.address() };
    },
    remove: (id) => {
      const removed = removeDevice(rootDir, id);
      given.sweep();
      return removed !== undefined;
    },
    newFor: (id) => {
      const read = readDevices(rootDir);
      if (!("devices" in read)) return [];
      const told = read.devices.find((device) => device.id === id)?.toldAt;
      if (told === undefined) return [];
      const fresh = read.devices.filter((device) => device.id !== id && device.pairedAt > told);
      if (fresh.length > 0) noteTold(rootDir, id, now());
      return fresh;
    },
    refusals: given.refusals,
  };
}

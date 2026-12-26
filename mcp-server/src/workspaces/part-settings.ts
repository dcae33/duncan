import { isIP } from "node:net";
import { isAbsolute, join, resolve } from "node:path";
import { DEFAULT_MODEL_CLASS, isModelClass, MODEL_CLASSES, type ModelClass } from "../utils/model-classes.js";

/**
 * The settings of the benchmark, the night shift and the console's sessions, as the configuration
 * reads them for every command. They lie here so that reading them needs none of those parts.
 */

const usable = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? resolve(value.trim()) : null);

export const BENCHMARK_RUNS_DIR_ENV = "AI_BENCHMARK_RUNS_DIR";

/**
 * The runs root: the environment override when set, else the file's value, else the user cache
 * directory. An empty value at either layer is skipped.
 */
export function resolveBenchmarkRunsDir(
  fileValue: unknown,
  envValue: string | undefined,
  cacheBase: string,
): string {
  return usable(envValue) ?? usable(fileValue) ?? join(cacheBase, "duncan", "benchmark-runs");
}

export const BENCHMARK_ROUND_BUDGET_ENV = "AI_BENCHMARK_ROUND_BUDGET_TOKENS";

const usableBudget = (value: unknown): number | null => {
  const parsed = typeof value === "string" ? Number(value.trim()) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

/** The round's token budget: the environment value when usable, else the file's, else none. An unusable value is skipped. */
export function resolveBenchmarkRoundBudget(fileValue: unknown, envValue: string | undefined): number | null {
  return usableBudget(envValue) ?? usableBudget(fileValue);
}

export const NIGHT_SHIFT_DIR_ENV = "AI_NIGHT_SHIFT_DIR";
export const NIGHT_WORK_DIR_ENV = "AI_NIGHT_WORK_DIR";

/** The folder of every night's records under the records root, which the memory looks into for a night that ran. */
export const NIGHTS_DIR = "nights";

/** The records root: the environment override when set, else the file's value, else assistant/night-shift/ under the root. */
export function resolveNightShiftDir(fileValue: unknown, envValue: string | undefined, rootDir: string): string {
  return usable(envValue) ?? usable(fileValue) ?? join(rootDir, "assistant", "night-shift");
}

/** The work root: the environment override when set, else the file's value, else the user cache directory. */
export function resolveNightWorkDir(fileValue: unknown, envValue: string | undefined, cacheBase: string): string {
  return usable(envValue) ?? usable(fileValue) ?? join(cacheBase, "duncan", "night-shift");
}

/** The install's setting of how many sessions run at once, in config.json at the root. */
export const SESSIONS_AT_ONCE_KEY = "hostSessionsAtOnce";
export const DEFAULT_SESSIONS_AT_ONCE = 3;

/** The setting as read: a count, or what is wrong with it, which the host refuses to start on. */
export type SessionsAtOnce = { count: number } | { problem: string };

export function resolveSessionsAtOnce(fileValue: unknown): SessionsAtOnce {
  if (fileValue === undefined || fileValue === null) return { count: DEFAULT_SESSIONS_AT_ONCE };
  if (typeof fileValue === "number" && Number.isInteger(fileValue) && fileValue >= 1) return { count: fileValue };
  return { problem: `${SESSIONS_AT_ONCE_KEY} in config.json is ${JSON.stringify(fileValue)}: it must be a whole number of at least 1, the most sessions the host runs at once (${DEFAULT_SESSIONS_AT_ONCE} when it is not set).` };
}

/** The setting that opens the host to other devices, one entry of config.json at the root; absent is a host for this machine alone. */
export const HOST_NETWORK_KEY = "hostNetwork";

export interface NetworkSetting {
  /** The name or address the devices use. */
  name: string;
  /** The one address of this machine to listen on. */
  address: string;
  port: number;
  certificateFile: string;
  keyFile: string;
}

/** The setting as read, nothing when it is absent, or what is wrong with it, which the host refuses to start on. */
export type HostNetwork = { setting?: NetworkSetting } | { problem: string };

const INTERFACE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,14}(\.\d{1,4})?$/;

export function resolveHostNetwork(value: unknown): HostNetwork {
  if (value === undefined || value === null) return {};
  const wrong = (what: string): HostNetwork => ({ problem: `${HOST_NETWORK_KEY} in config.json ${what}. It names "name" (what the devices use), "address" (the one address of this machine to listen on), "port", "certificateFile" and "keyFile" (both from the root of the file system).` });
  if (typeof value !== "object" || Array.isArray(value)) return wrong("is not an object");
  const { name, address, port, certificateFile, keyFile, ...others } = value as Record<string, unknown>;
  if (Object.keys(others).length > 0) return wrong(`has the entry ${Object.keys(others).join(", ")}, which nothing reads`);
  if (typeof name !== "string" || !(isIP(name) !== 0 || /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(name))) return wrong("needs a name that is a host name or an address");
  if (typeof address !== "string" || (isIP(address) === 0 && !INTERFACE_NAME.test(address))) return wrong("needs an address to listen on, written as numbers, or the name of one network interface");
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535) return wrong("needs a port from 1 to 65535");
  if (typeof certificateFile !== "string" || !isAbsolute(certificateFile) || typeof keyFile !== "string" || !isAbsolute(keyFile)) return wrong("needs the two files by their full paths");
  return { setting: { name, address, port, certificateFile, keyFile } };
}

/** The setting that says another program runs the host, one entry of config.json at the root; absent is a host its person runs. */
export const HOST_PROGRAM_KEY = "hostProgram";

export interface ProgramSetting {
  passFile: string;
  /** The most sessions of one name that work at once. */
  atOncePerName?: number;
  /** A session that waits for its person counts neither for the host nor for its name. */
  waitingHoldsNoPlace?: boolean;
  /** How many waiting sessions of one name hold no place; only beside waitingHoldsNoPlace. */
  waitingAtMost?: number;
}

/** Each waiting session keeps a process, so only so many of a name leave their places to others. */
export const DEFAULT_WAITING_AT_MOST = 5;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;

/** The setting as read, nothing when it is absent, or what is wrong with it, which the host refuses to start on. */
export type HostProgram = { setting?: ProgramSetting } | { problem: string };

/** The pass file the setting names, also where the host would refuse the setting: what keeps the file from sessions holds all the same. */
export function namedPassFile(value: unknown): string | undefined {
  const passFile = (value as { passFile?: unknown } | null | undefined)?.passFile;
  return typeof passFile === "string" && isAbsolute(passFile) ? passFile : undefined;
}

export function resolveHostProgram(value: unknown, network: unknown): HostProgram {
  if (value === undefined || value === null) return {};
  const wrong = (what: string): HostProgram => ({ problem: `${HOST_PROGRAM_KEY} in config.json ${what}. It names "passFile", the file that holds the pass of the program that runs the host, by its full path.` });
  const wrongInLine = (what: string): HostProgram => ({ problem: `${HOST_PROGRAM_KEY} in config.json ${what}.` });
  if (typeof value !== "object" || Array.isArray(value)) return wrong("is not an object");
  const { passFile, atOncePerName, waitingHoldsNoPlace, waitingAtMost, ...others } = value as Record<string, unknown>;
  if (Object.keys(others).length > 0) return wrong(`has the entry ${Object.keys(others).join(", ")}, which nothing reads`);
  if (typeof passFile !== "string" || !isAbsolute(passFile)) return wrong("needs the pass file by its full path");
  if (atOncePerName !== undefined && !isCount(atOncePerName)) return wrongInLine('has atOncePerName, which must be a whole number of at least 1: the most sessions of one name that work at once');
  if (waitingHoldsNoPlace !== undefined && typeof waitingHoldsNoPlace !== "boolean") return wrongInLine('has waitingHoldsNoPlace, which must be true or false');
  if (waitingAtMost !== undefined && !isCount(waitingAtMost)) return wrongInLine('has waitingAtMost, which must be a whole number of at least 1');
  if (waitingAtMost !== undefined && waitingHoldsNoPlace !== true) return wrongInLine('has waitingAtMost, which only counts where waitingHoldsNoPlace is true');
  if (network !== undefined && network !== null) return { problem: `${HOST_PROGRAM_KEY} and ${HOST_NETWORK_KEY} are both set in config.json: a host a program runs is for this machine alone, so take one of the two out.` };
  const line = { ...(atOncePerName === undefined ? {} : { atOncePerName }), ...(waitingHoldsNoPlace === undefined ? {} : { waitingHoldsNoPlace }), ...(waitingAtMost === undefined ? {} : { waitingAtMost }) };
  return { setting: { passFile, ...line } };
}

/** The install's default class for the console's sessions of all projects, and the defaults of single projects, in config.json at the root. */
export const SESSION_CLASS_KEY = "hostSessionClass";
export const PROJECT_CLASSES_KEY = "hostProjectClasses";

/** The defaults as read; a project named that the install does not hold is kept, since its workspace may be mounted again. */
export interface SessionClasses {
  install?: ModelClass;
  projects: Record<string, ModelClass>;
}

/** The defaults as read, or what is wrong with them, which the host refuses to start on. */
export type SessionClassesSetting = { classes: SessionClasses } | { problem: string };

const CLASSES_IN_WORDS = MODEL_CLASSES.join(", ");

export function resolveSessionClasses(installValue: unknown, projectValues: unknown): SessionClassesSetting {
  if (installValue !== undefined && installValue !== null && !isModelClass(installValue)) {
    return { problem: `${SESSION_CLASS_KEY} in config.json is ${JSON.stringify(installValue)}: it must be one of ${CLASSES_IN_WORDS}, the class of the console's sessions of every project (${DEFAULT_MODEL_CLASS} when it is not set).` };
  }
  const install = isModelClass(installValue) ? { install: installValue } : {};
  if (projectValues === undefined || projectValues === null) return { classes: { ...install, projects: {} } };
  if (typeof projectValues !== "object" || Array.isArray(projectValues)) {
    return { problem: `${PROJECT_CLASSES_KEY} in config.json is ${JSON.stringify(projectValues)}: it must name, for each project, one of ${CLASSES_IN_WORDS}.` };
  }
  const projects: Record<string, ModelClass> = {};
  for (const [project, value] of Object.entries(projectValues)) {
    if (!isModelClass(value)) return { problem: `${PROJECT_CLASSES_KEY} in config.json gives the project ${project} ${JSON.stringify(value)}: it must be one of ${CLASSES_IN_WORDS}.` };
    projects[project] = value;
  }
  return { classes: { ...install, projects } };
}

/** Whose install it is, as the pages say it: one entry of config.json at the root; absent is a host that names nobody. */
export const HOST_PERSON_KEY = "hostPerson";
const PERSON_SIGNS = 40;

/** The name as read, nothing when none is set, or what is wrong with it, which the host refuses to start on. */
export type HostPerson = { name?: string } | { problem: string };

// Signs a reader cannot see, which would make two names look alike.
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
// Where such a sign changes what is shown: the joiners inside an emoji and between letters of a script that joins its letters, and the mark that draws a sign as an emoji.
const OTHER_LETTER = "(?![\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}])[\\p{L}\\p{M}]";
const SHAPING = new RegExp(`(?<=\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]*)\\u200D(?=\\p{Extended_Pictographic})|(?<=\\p{Extended_Pictographic})\\uFE0F|(?<=${OTHER_LETTER})[\\u200C\\u200D](?=${OTHER_LETTER})`, "gu");
// The empty Braille sign is no white space to the engine and shows as one.
const BLANK = /[\s\u2800\p{M}\p{Default_Ignorable_Code_Point}]/gu;

export function resolveHostPerson(value: unknown): HostPerson {
  if (value === undefined || value === null) return {};
  const wrong = (what: string): HostPerson => ({ problem: `${HOST_PERSON_KEY} in config.json ${what}: it is the name the pages show, plain text of at most ${PERSON_SIGNS} signs.` });
  if (typeof value !== "string") return wrong("is not a text");
  if (UNSEEN.test(value.replace(SHAPING, ""))) return wrong("holds signs that are not seen");
  const name = value.trim();
  if (name === "") return wrong("is empty");
  if (name.replace(BLANK, "") === "") return wrong("shows nothing");
  if ([...name].length > PERSON_SIGNS) return wrong(`is longer than ${PERSON_SIGNS} signs`);
  return { name };
}

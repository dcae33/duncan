import { STARTED_SESSION_VARIABLE, WRITES_NOTHING_VARIABLE } from "../tests-for/send-back.js";

/**
 * A sandboxed session's environment: a short list taken from the starter's, the sandbox's own, then what the job adds,
 * then what the host adapter gives for the sign-in. Nothing else of the starter's is inherited, so a
 * token another tool keeps in a person's shell never reaches a session.
 */

/** Taken from the starter's environment: the path, the home, the language and its related settings, the time zone, the terminal. */
const TAKEN_NAMES = ["PATH", "HOME", "LANG", "LANGUAGE", "TZ", "TERM"];
const TAKEN_PATTERNS = [/^LC_[A-Z]+$/];

/** The sandbox's own: npm asks its registry for a newer version of itself on every run, a host no door lists. */
const SANDBOX_OWN: Readonly<Record<string, string>> = { NPM_CONFIG_UPDATE_NOTIFIER: "false" };

export const isTakenFromStarter = (name: string): boolean => TAKEN_NAMES.includes(name) || TAKEN_PATTERNS.some((pattern) => pattern.test(name));

export interface EnvironmentParts {
  starter: NodeJS.ProcessEnv;
  /** What the job sets, which wins over the list's. */
  job?: NodeJS.ProcessEnv;
  /** What the host adapter gives for the sign-in, which nothing overrides. */
  adapter?: Record<string, string>;
  /** The names the host adapter takes away, since they would point a session at another account, address or model: a job cannot give them either. */
  takenAway?: readonly string[];
  /** True for a session that writes nothing in its working folder, which the send-back hook then does not check. */
  writesNothing?: boolean;
}

const defined = (environment: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(Object.entries(environment).filter((entry): entry is [string, string] => entry[1] !== undefined));

export function sandboxEnvironment(parts: EnvironmentParts): Record<string, string> {
  const unsetByJob = Object.keys(parts.job ?? {}).filter((name) => parts.job?.[name] === undefined);
  const taken = Object.fromEntries(Object.entries(defined(parts.starter)).filter(([name]) => isTakenFromStarter(name) && !unsetByJob.includes(name)));
  const job = Object.fromEntries(Object.entries(defined(parts.job ?? {})).filter(([name]) => !(parts.takenAway ?? []).includes(name)));
  // The send-back hook knows a session Duncan started by this variable, and leaves a person's own alone.
  return { ...taken, ...SANDBOX_OWN, ...job, ...parts.adapter, [STARTED_SESSION_VARIABLE]: "1", ...(parts.writesNothing === true ? { [WRITES_NOTHING_VARIABLE]: "1" } : {}) };
}

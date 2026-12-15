/** Read by the configuration of every command, so it imports nothing: the host's runs are loaded only by the host. */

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

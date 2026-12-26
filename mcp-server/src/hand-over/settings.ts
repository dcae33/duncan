import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { loadSettings } from "../config-root.js";
import { issueLines } from "../utils/errors.js";
import { UNSEEN } from "../utils/unseen-signs.js";

/**
 * The setting of hand-over in an install's config.json. It is read here and not with the other settings,
 * so that a mistake in it stops no other command.
 */

export const HAND_OVER_KEY = "handOver";

export class HandOverSettingError extends Error {}

/** A name stands in the question, where a line end or a sign nobody sees would say more than a name. */
const isOneLine = (value: string): boolean => !/[\n\t]/.test(value) && value.search(UNSEEN) === -1;
const ONE_LINE = "one line, with no sign nobody sees";

const name = z.string({ error: "a name is needed" }).trim().min(1, "a name is needed").refine(isOneLine, ONE_LINE);
const folder = z.string({ error: "a folder is needed" }).refine(isOneLine, ONE_LINE).refine(isAbsolute, "a path from the root of the file system, such as /srv/duncan/grace");
const receiver = z.strictObject({ name, folder, own: z.boolean().default(false) });
const source = z.strictObject({ name, folder });

const setting = z.strictObject({
  name: z.string({ error: "the name others know you by is needed" }).trim().min(1, "the name others know you by is needed").refine(isOneLine, ONE_LINE),
  receivers: z.array(receiver).default([]),
  takesFrom: z.array(source).default([]),
});

export type HandOverSetting = z.output<typeof setting>;
export type Receiver = HandOverSetting["receivers"][number];
export type Source = HandOverSetting["takesFrom"][number];

const EXAMPLE = `"${HAND_OVER_KEY}": {"name": "<how others know you>", "receivers": [{"name": "<the other>", "folder": "/srv/duncan/to-them"}], "takesFrom": [{"name": "<the other>", "folder": "/srv/duncan/from-them"}]}`;

export function parseHandOverSetting(value: unknown): HandOverSetting {
  const checked = setting.safeParse(value);
  const faults = checked.success ? clashes(checked.data) : issueLines(checked.error);
  if (!checked.success || faults.length > 0) throw new HandOverSettingError(`${HAND_OVER_KEY} in config.json: ${faults.join("; ")}. Write it as ${EXAMPLE}`);
  return checked.data;
}

function clashes({ receivers, takesFrom }: HandOverSetting): string[] {
  const twice = (entries: { name: string }[], list: string): string[] =>
    entries.filter((entry, at) => entries.findIndex((other) => other.name === entry.name) !== at).map((entry) => `${list}: two entries are named ${entry.name}`);
  const taken = new Set(takesFrom.map((entry) => resolve(entry.folder)));
  return [
    ...twice(receivers, "receivers"),
    ...twice(takesFrom, "takesFrom"),
    ...receivers.filter((entry) => taken.has(resolve(entry.folder))).map((entry) => `the folder ${entry.folder} is in receivers and in takesFrom, and a folder serves one direction`),
  ];
}

export function readHandOverSetting(rootDir: string): HandOverSetting {
  const value = loadSettings(rootDir)[HAND_OVER_KEY];
  if (value === undefined) throw new HandOverSettingError(`config.json of this install has no ${HAND_OVER_KEY}. Write it as ${EXAMPLE}`);
  return parseHandOverSetting(value);
}

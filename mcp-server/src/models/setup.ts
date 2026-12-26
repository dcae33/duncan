import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSettings } from "../config-root.js";
import { commandAt } from "../self-improving/paths.js";
import { SETTINGS_FILE } from "../workspaces/settings.js";
import { claudeAdapter } from "./claude-adapter.js";
import { readCredential } from "./credential.js";
import { liftHold } from "./hold.js";
import { MODELS_KEY, joinModelSetting, type ModelSetting, type SignIn, type WorkspaceFolder } from "../workspaces/model-setting.js";

/**
 * Setting up where an install's models come from: the machine's part is checked and its credential
 * tried, with no model run, and only then written. Nothing goes to a gateway's address before the
 * operator has confirmed it.
 */

export class ModelSetupError extends Error {}

export const SETUP_FIELDS = ["signIn", "credentialFile", "workspace", "address", "credentialKind", "names", "nameHeader", "takenOut", "confirm"] as const;

export interface SetupContext {
  rootDir: string;
  workspaces: readonly WorkspaceFolder[];
  /** Replaces the vendor's address: the tests give a stand-in's. */
  vendorAddress?: string;
  /** How long the service may take to answer. */
  timeoutMs?: number;
}

export type SetupResult =
  | { configured: true; signIn: SignIn; notes: string[]; settingsFile: string; holdLifted: boolean }
  | { configured: false; address: string; from: string; confirm: string; notes: string[] };

const ANSWER_TIMEOUT_MS = 15_000;

/** The entries a set-up that is not given them leaves as they are. */
const KEPT_WHEN_NOT_GIVEN = ["nameHeader", "takenOut"] as const;

function keptEntries(rootDir: string): Record<string, unknown> {
  const present = (loadSettings(rootDir)[MODELS_KEY] ?? {}) as Record<string, unknown>;
  return Object.fromEntries(KEPT_WHEN_NOT_GIVEN.filter((entry) => present[entry] !== undefined).map((entry) => [entry, present[entry]]));
}

/** Ask the service for its models with the credential; what there is to say of an answer that will do. */
async function tryCredential(setting: ModelSetting, credential: string, context: SetupContext): Promise<string[]> {
  const address = setting.address ?? context.vendorAddress;
  const { url, headers } = claudeAdapter.modelListRequest({ ...setting, ...(address === undefined ? {} : { address }) }, credential);
  const service = new URL(url).origin;

  let status: number;
  let body: unknown;
  try {
    // A redirect would carry the credential to an address nobody confirmed.
    const response = await fetch(url, { headers, redirect: "manual", signal: AbortSignal.timeout(context.timeoutMs ?? ANSWER_TIMEOUT_MS) });
    status = response.status;
    body = await response.json().catch(() => null);
  } catch (error) {
    // The message of a failed request can quote its headers, so only the code is passed on.
    const code = (error as { cause?: { code?: unknown } }).cause?.code;
    throw new ModelSetupError(`${service} did not answer${typeof code === "string" ? ` (${code})` : ""}. Nothing was written.`);
  }

  if (status === 401 || status === 403) throw new ModelSetupError(`${service} refused the credential (status ${status}). Nothing was written.`);
  const listed = (body as { data?: unknown } | null)?.data;
  const hasNoList = [404, 405, 501].includes(status) || (status === 200 && !Array.isArray(listed));
  const namesSet = Object.entries(setting.namesSet);
  if (hasNoList) return [`${service} answered and has no list of models, so neither the credential nor the names were checked.`];
  if (status !== 200) throw new ModelSetupError(`${service} answered with status ${status}, so the credential could not be checked. Nothing was written.`);

  const ids = (listed as { id?: unknown }[]).map((model) => model?.id);
  const missing = namesSet.filter(([, name]) => !ids.includes(name));
  if (missing.length > 0) {
    throw new ModelSetupError(`${service} does not have ${missing.map(([modelClass, name]) => `"${name}" (${modelClass})`).join(", ")} in its list of models. Nothing was written.`);
  }
  return [`${service} accepted the credential${namesSet.length === 0 ? "" : " and has every model named"}.`];
}

/** Write the machine's part into the settings file, every other key as it was, whole or not at all. */
function writeMachinePart(rootDir: string, part: Record<string, unknown>): string {
  const named = join(rootDir, SETTINGS_FILE);
  const file = existsSync(named) ? realpathSync(named) : named;
  let settings: unknown = {};
  let mode = 0o644;
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, "utf-8"));
      mode = statSync(file).mode & 0o777;
    } catch {
      settings = null;
    }
  }
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) throw new ModelSetupError(`${named} cannot be read as JSON, so nothing was written.`);
  const partial = `${file}.tmp`;
  try {
    writeFileSync(partial, `${JSON.stringify({ ...settings, [MODELS_KEY]: part }, null, 2)}\n`, { mode });
    renameSync(partial, file);
  } finally {
    rmSync(partial, { force: true });
  }
  return named;
}

export async function setUpModels(input: Record<string, unknown>, context: SetupContext): Promise<SetupResult> {
  const { confirm, ...given } = input;
  const unknown = Object.keys(given).filter((field) => !(SETUP_FIELDS as readonly string[]).includes(field));
  if (unknown.length > 0) throw new ModelSetupError(`Unknown field: ${unknown.join(", ")}. The fields are ${SETUP_FIELDS.join(", ")}.`);

  const part = { ...keptEntries(context.rootDir), ...given };
  const first = joinModelSetting({ ...part, confirmedAddress: confirm }, context.workspaces);
  const address = first.gateway?.address;
  const isUnconfirmed = confirm === undefined && first.gateway?.confirmed === false;
  const { setting, problems } = isUnconfirmed ? joinModelSetting({ ...part, confirmedAddress: address }, context.workspaces) : first;
  // The person typed confirm, which the setting holds as confirmedAddress.
  if (setting === null) throw new ModelSetupError(problems.join("; ").replace(`${MODELS_KEY}.confirmedAddress`, `${MODELS_KEY}.confirmedAddress (your confirm)`));
  // What an earlier set-up left in the file stays for the way back to a gateway; only what this command names is refused.
  const stray = KEPT_WHEN_NOT_GIVEN.filter((entry) => setting.signIn !== "gateway" && given[entry] !== undefined).map((entry) => `${MODELS_KEY}.${entry}`);
  if (stray.length > 0) throw new ModelSetupError(`${stray.join(", ")}: ${stray.length === 1 ? "does" : "do"} not count with the sign-in "${setting.signIn}", which tells no gateway a session's name; leave ${stray.length === 1 ? "it" : "them"} out of the command, or set signIn to "gateway". Nothing was written.`);

  const credential =
    setting.credentialFile === undefined ? undefined : readCredential(setting.credentialFile, [context.rootDir, ...context.workspaces.map((workspace) => workspace.dir)]);
  if (isUnconfirmed && first.gateway !== undefined) {
    return {
      configured: false,
      address: first.gateway.address,
      from: first.gateway.from,
      confirm: `${commandAt(context.rootDir)} models-setup '${JSON.stringify({ ...given, confirm: address })}'`,
      notes: ["Nothing was sent and nothing was written. The credential goes to this address, so confirm it only if it is the right one."],
    };
  }

  const notes = credential === undefined ? ["The subscription is not tested here: the first session is the test."] : await tryCredential(setting, credential.value, context);
  const settingsFile = writeMachinePart(context.rootDir, { ...part, ...(address === undefined ? {} : { confirmedAddress: address }) });
  return { configured: true, signIn: setting.signIn, notes, settingsFile, holdLifted: liftHold(context.rootDir) };
}

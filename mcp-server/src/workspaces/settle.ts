import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LoadedInstance } from "./instance.js";
import { resolveNamedItems, workspacesHolding, type LayerClash } from "./layers.js";
import { SETTINGS_FILE, SETTLED_CLASHES_KEY, readSettledClashes, type SettledClash } from "./settings.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Records the operator's choice for a name two workspaces hold in the root's settings file, which
 * the layers rule then honours. Config-free like its neighbours: the loaded instance and the engine
 * folder arrive as arguments.
 */

export interface SettleRequest {
  kind: string;
  name: string;
  winner: string;
  approved?: boolean;
}

export interface SettleResult {
  record: SettledClash;
  /** The clash as the resolution sees it after the record was written. */
  clash: LayerClash | undefined;
  settingsFile: string;
}

/** Only skills are made of named items so far; the other kinds add up and cannot clash. */
const SETTLEABLE_KINDS = ["skills"] as const;

/** The file's own indentation, so a settled record does not reformat the rest of it. */
function indentOf(text: string): string | number {
  return /^([ \t]+)"/m.exec(text)?.[1] ?? 2;
}

function readFileText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf-8") : undefined;
}

export function settleClash(instance: LoadedInstance, engineDir: string, request: SettleRequest): SettleResult {
  const { kind, name, winner } = request;
  if (request.approved !== true) throw new Error("Settling a clash needs the operator's confirmation: pass approved:true.");
  if (!(SETTLEABLE_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`Only ${SETTLEABLE_KINDS.join(", ")} can be settled: "${kind}" is not made of named items.`);
  }
  if (instance.mode === "legacy") throw new Error("This root has no instance.yaml, so it has one layer and nothing to settle.");
  const holders = workspacesHolding(instance, "skills", name);
  if (holders.length < 2) {
    throw new Error(
      `The ${kind} item "${name}" is held by ${holders.length === 0 ? "no workspace" : `one workspace, "${holders[0]}"`}, and a clash needs at least two.`,
    );
  }
  if (!holders.includes(winner)) {
    throw new Error(`Workspace "${winner}" does not hold the ${kind} item "${name}"; the workspaces holding it are ${holders.map((holder) => `"${holder}"`).join(", ")}.`);
  }

  const record: SettledClash = { kind, name, winner };
  const settingsFile = join(instance.rootDir, SETTINGS_FILE);
  const text = readFileText(settingsFile);
  let settings: Record<string, unknown> = {};
  if (text !== undefined) {
    try {
      settings = JSON.parse(text);
    } catch (error) {
      throw new Error(`${settingsFile} is not valid JSON, so the record was not written (${(error as Error).message}).`);
    }
    if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
      throw new Error(`${settingsFile} does not hold a JSON object, so the record was not written.`);
    }
  }
  const others = readSettledClashes(instance.rootDir).filter((existing) => !(existing.kind === kind && existing.name === name));
  settings[SETTLED_CLASHES_KEY] = [...others, record];
  writePlain(settingsFile, `${JSON.stringify(settings, null, text === undefined ? 2 : indentOf(text))}\n`);

  const settled = { ...instance, settledClashes: [...others, record] };
  return { record, clash: resolveNamedItems(settled, engineDir, "skills").clashes.find((clash) => clash.name === name), settingsFile };
}

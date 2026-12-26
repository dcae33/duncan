import { isAbsolute, join } from "node:path";
import { contentHash } from "../utils/hash.js";
import type { Card, CardPremise } from "./cards.js";
import { readInstallText } from "../utils/plain-read.js";

/**
 * Card staleness check — does a card's decision still rest on the ground it was
 * filed against? Each premise is a file path plus its content fingerprint at
 * filing time; the check re-fingerprints the file now and reports which premises
 * are fresh, changed, or missing, plus an overall stale verdict.
 *
 * Pure and config-free like the card module: an explicit root resolves relative
 * premise paths, the check never writes, and a missing premise file is reported
 * (never thrown) — warn-and-decide is the operator's flow, not an automatic
 * invalidation. A card with no premises is `not-checkable`, not fresh: absence
 * of premises is absence of evidence, not evidence the answer still holds.
 */

export type PremiseState = "fresh" | "changed" | "missing";

export interface PremiseReport {
  path: string;
  state: PremiseState;
}

export interface StalenessReport {
  /** True only when at least one premise is changed or missing. */
  stale: boolean;
  /** False for a card with no premises — nothing to check against. */
  checkable: boolean;
  premises: PremiseReport[];
  /** The changed/missing premise paths, for the warning message. */
  changed: string[];
}

async function premiseState(premise: CardPremise, root: string): Promise<PremiseState> {
  const resolved = isAbsolute(premise.path) ? premise.path : join(root, premise.path);
  let content: string;
  try {
    content = readInstallText(resolved);
  } catch {
    return "missing";
  }
  return contentHash(content) === premise.hash ? "fresh" : "changed";
}

/**
 * Check one card against the current tree. `root` resolves relative premise
 * paths (absolute paths are used as-is). A card without premises is not
 * checkable and never stale.
 */
export async function checkCardStaleness(card: Card, root: string): Promise<StalenessReport> {
  const premises = card.premises ?? [];
  if (premises.length === 0) {
    return { stale: false, checkable: false, premises: [], changed: [] };
  }

  const reports: PremiseReport[] = [];
  for (const premise of premises) {
    reports.push({ path: premise.path, state: await premiseState(premise, root) });
  }
  const changed = reports.filter((report) => report.state !== "fresh").map((report) => report.path);
  return { stale: changed.length > 0, checkable: true, premises: reports, changed };
}

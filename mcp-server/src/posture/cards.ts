import { mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse as parseYaml, parseDocument, stringify as stringifyYaml } from "yaml";
import { replacePlain } from "../utils/plain-write.js";
import { readInstallTextLater } from "../utils/plain-read.js";

/**
 * Decision-card inbox — the file-canonical bus of the control-posture protocol.
 * One YAML file per milestone at domains/{domain}/projects/{project}/state/
 * cards/{milestone}.yaml; the terminal head and the web companion are both
 * renderers/writers of the same file, so this module is the single contract
 * (schema + tolerant load + round-tripping save) every head goes through.
 *
 * Like the activity store, the module is config-free: functions take an explicit
 * file path and the CLI resolves it via `cardFilePath` with config values, so
 * tests run against a temp root they own.
 *
 * The reader is tolerant the same way the activity reader is: a missing file is
 * an empty inbox, and an invalid card is rejected with a field-level reason
 * while its valid siblings still load — one bad card never poisons the inbox.
 */

/** Card-file schema version, stamped on the file envelope. */
export const CARD_SCHEMA_VERSION = 1;

/** The v1 decision-class taxonomy (spec FR-003). */
export const CARD_CLASSES = [
  "data-shape",
  "pattern",
  "dependency",
  "file-placement",
  "error-handling",
  "edge-case",
  "naming",
] as const;

export type CardClass = (typeof CARD_CLASSES)[number];

export const CARD_STATUSES = ["open", "answered", "superseded"] as const;

export type CardStatus = (typeof CARD_STATUSES)[number];

/**
 * Card origin: `filed` is a decision point the agent recognized and carded up
 * front; `audit` is a retro card raised by the adversarial audit pass for a
 * decision that was made without a card. Absent means `filed`, so every
 * existing card parses unchanged and the file stays schema version 1.
 */
export const CARD_ORIGINS = ["filed", "audit"] as const;

export type CardOrigin = (typeof CARD_ORIGINS)[number];

export interface CardOption {
  label: string;
  /** The real trade-off of picking this option — never a hollow pro/con. */
  tradeoff: string;
}

/**
 * One thing a card's decision depends on: a file path and its content
 * fingerprint (via utils/hash `contentHash`) taken at filing time. The
 * staleness check re-fingerprints the file at answer time to tell whether the
 * premise still holds. The filing agent chooses the files (the slice's targets,
 * the contracts the decision reads), guided by the rules, not the schema.
 */
export interface CardPremise {
  path: string;
  /** contentHash of the file at filing time. */
  hash: string;
}

export interface Card {
  /** Milestone-scoped id, C{n}. */
  id: string;
  /** The plan task the decision belongs to (e.g. "P1.2"). */
  taskRef: string;
  class: CardClass;
  /** One line of situating context. */
  context: string;
  options: CardOption[];
  recommendation: { option: string; why: string };
  /** Option applied if the operator shrugs. */
  default: string;
  status: CardStatus;
  /** How the card came to exist; absent means `filed` (see CARD_ORIGINS). */
  origin?: CardOrigin;
  /** Files the decision depends on, fingerprinted at filing; absent = exempt from the staleness check. */
  premises?: CardPremise[];
  /** Option label or free text, written by whichever head answers. */
  answer?: string;
  /** Which head answered (e.g. a terminal marker or a web identity); optional — tier-3 non-preclusion. */
  answeredBy?: string;
  /** ISO timestamp the card was filed. */
  ts: string;
}

/** The on-disk file shape: a versioned envelope around the card list. */
export interface CardFile {
  v: number;
  cards: Card[];
}

export interface InvalidCard {
  /** Position in the file's card list. */
  index: number;
  /** The card's id when one was readable, for addressing in messages. */
  id?: string;
  /** Field-level reason, e.g. "cards[2].class: must be one of ...". */
  reason: string;
}

export interface LoadResult {
  cards: Card[];
  invalid: InvalidCard[];
}

/** Conventional inbox home for a milestone, under the projects dir the CLI resolves from config. */
export function cardFilePath(projectsDir: string, project: string, milestone: string): string {
  return join(projectsDir, project, "state", "cards", `${milestone}.yaml`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validate one raw card, returning the field-level reason of the first failure
 * or null when the card is valid. Reasons name the exact field path so a bad
 * card fails loudly and addressably.
 */
function cardError(raw: unknown, index: number): string | null {
  const at = (field: string) => `cards[${index}].${field}`;
  if (!isRecord(raw)) return `cards[${index}]: must be a mapping`;

  if (typeof raw.id !== "string" || !/^C\d+$/.test(raw.id)) {
    return `${at("id")}: must be a milestone-scoped id of the form C{n}`;
  }
  if (typeof raw.taskRef !== "string" || raw.taskRef === "") {
    return `${at("taskRef")}: must be a non-empty string`;
  }
  if (!CARD_CLASSES.includes(raw.class as CardClass)) {
    return `${at("class")}: must be one of ${CARD_CLASSES.join(", ")}`;
  }
  if (typeof raw.context !== "string" || raw.context === "") {
    return `${at("context")}: must be a non-empty string`;
  }
  if (!Array.isArray(raw.options) || raw.options.length < 2) {
    return `${at("options")}: must be a list of at least two options`;
  }
  for (const [optionIndex, option] of raw.options.entries()) {
    if (!isRecord(option) || typeof option.label !== "string" || option.label === "") {
      return `${at(`options[${optionIndex}].label`)}: must be a non-empty string`;
    }
    if (typeof option.tradeoff !== "string" || option.tradeoff === "") {
      return `${at(`options[${optionIndex}].tradeoff`)}: must be a non-empty string`;
    }
  }
  if (
    !isRecord(raw.recommendation) ||
    typeof raw.recommendation.option !== "string" ||
    typeof raw.recommendation.why !== "string"
  ) {
    return `${at("recommendation")}: must carry option and why as strings`;
  }
  if (typeof raw.default !== "string" || raw.default === "") {
    return `${at("default")}: must be a non-empty string`;
  }
  if (!CARD_STATUSES.includes(raw.status as CardStatus)) {
    return `${at("status")}: must be one of ${CARD_STATUSES.join(", ")}`;
  }
  if (raw.origin !== undefined && !CARD_ORIGINS.includes(raw.origin as CardOrigin)) {
    return `${at("origin")}: must be one of ${CARD_ORIGINS.join(", ")}`;
  }
  if (raw.premises !== undefined) {
    if (!Array.isArray(raw.premises)) {
      return `${at("premises")}: must be a list of { path, hash } entries`;
    }
    for (const [premiseIndex, premise] of raw.premises.entries()) {
      if (!isRecord(premise) || typeof premise.path !== "string" || premise.path === "") {
        return `${at(`premises[${premiseIndex}].path`)}: must be a non-empty string`;
      }
      if (typeof premise.hash !== "string" || premise.hash === "") {
        return `${at(`premises[${premiseIndex}].hash`)}: must be a non-empty string`;
      }
    }
  }
  if (raw.answer !== undefined && typeof raw.answer !== "string") {
    return `${at("answer")}: must be a string when present`;
  }
  if (raw.answeredBy !== undefined && typeof raw.answeredBy !== "string") {
    return `${at("answeredBy")}: must be a string when present`;
  }
  if (typeof raw.ts !== "string" || raw.ts === "") {
    return `${at("ts")}: must be an ISO timestamp string`;
  }
  return null;
}

/**
 * Load a milestone's card inbox tolerantly. A missing file is an empty inbox
 * (the milestone simply has no cards yet). An unparseable file or a wrong
 * envelope yields no cards plus one file-level invalid entry. An invalid card
 * is reported with its field-level reason; valid siblings still load.
 */
export async function loadCards(cardPath: string): Promise<LoadResult> {
  let content: string;
  try {
    content = await readInstallTextLater(cardPath);
  } catch {
    return { cards: [], invalid: [] };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(content);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { cards: [], invalid: [{ index: -1, reason: `file: not valid YAML (${detail})` }] };
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.cards)) {
    return {
      cards: [],
      invalid: [{ index: -1, reason: "file: must be a mapping with a cards list" }],
    };
  }

  const cards: Card[] = [];
  const invalid: InvalidCard[] = [];
  for (const [index, raw] of parsed.cards.entries()) {
    const reason = cardError(raw, index);
    if (reason === null) {
      cards.push(raw as unknown as Card);
    } else {
      const id = isRecord(raw) && typeof raw.id === "string" ? raw.id : undefined;
      invalid.push({ index, id, reason });
    }
  }
  unreadCards.set(cards, invalid.length);
  return { cards, invalid };
}

/** Kept beside the list a load gives, so that a page drawn from it can say what it leaves out. */
const unreadCards = new WeakMap<Card[], number>();

export const unreadOf = (cards: Card[]): number => unreadCards.get(cards) ?? 0;

/**
 * Save the full card list, creating the directory and file on the first card.
 * Cards are written whole (answered cards keep their complete record) under the
 * versioned envelope, atomically (tmp + rename) like every YAML write here.
 */
export async function saveCards(cardPath: string, cards: Card[]): Promise<void> {
  const record: CardFile = { v: CARD_SCHEMA_VERSION, cards };
  await mkdir(dirname(cardPath), { recursive: true });
  replacePlain(cardPath, stringifyYaml(record, { indent: 2 }));
}

/** Write the answer into the one card the load found; every other entry, key and remark of the file stays. */
export async function answerInFile(cardPath: string, cardId: string, answer: string, answeredBy: string): Promise<void> {
  const document = parseDocument(await readInstallTextLater(cardPath));
  const index = (document.toJS() as CardFile).cards.findIndex((card, at) => cardError(card, at) === null && card.id === cardId);
  for (const [key, value] of Object.entries({ status: "answered", answer, answeredBy })) document.setIn(["cards", index, key], value);
  replacePlain(cardPath, document.toString({ lineWidth: 0 }));
}

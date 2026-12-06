import { ACTIVITY_KINDS, type ActivityEvent } from "../activity/store.js";
import { MAX_ASSERTION_LENGTH, MAX_DESCRIPTION_LENGTH, type EvalProperty, type EvalRow } from "./rows.js";
import type { KeyLookup } from "../self-improving/propose.js";
import type { SkillEntry } from "../self-improving/skills-map.js";

/**
 * The drift miner: recorded `plan-drift` events become draft eval rows.
 *
 * Every drift event is a place where a plan met reality and lost, which is exactly the material a
 * regression row is made of — the GEPA pattern: production failures becoming
 * eval cases. The log holds a dozen and more of them from a single week, and until now they were read
 * once and never again.
 *
 * The miner proposes. It has no write of any kind — no filesystem call, no store — so a row joining
 * the corpus without an operator putting it there is not something this module could do wrong; it is
 * something it cannot do. Drafts carry the funnel's dedup keys, so a draft the operator has declined
 * comes back suppressed and one declined repeatedly comes back blacklisted, exactly as a proposal
 * from any other producer does.
 *
 * What it will not do is guess. A drift whose record does not state a property this repo can check
 * deterministically comes back as a stated `cannot` with the reason — an honest empty answer, the same
 * posture the retrieval layer takes on a question it cannot seed.
 */

/** A drift the miner recognised, and the surface whose answer could have caught it. */
export type DraftClass = "undeclared-files" | "corrected-verify";

/**
 * The surface a drafted row tests.
 *
 * `review-plan` for both recognised classes, because both are failures of plan review: a file the
 * plan should have declared and a verify that could never have passed are the two things a draft
 * review is supposed to find before the work starts.
 */
const REVIEW_SURFACE = "review-plan";

/**
 * The skills map as the miner reads it. Type-only, and passed in: this module reads no file, and a
 * miner that went and built the index would be a miner that could go and write one.
 */
export type SkillsIndex = readonly Pick<SkillEntry, "name">[];

/**
 * Which skill's substrate a drafted surface is — declared here, resolved through the skills map.
 *
 * The tier gate counts the rows tagged to a skill before that skill's tier may move, so an adopted
 * draft with no tag is coverage the gate cannot see. Tagging it is therefore worth doing and worth
 * doing exactly: this table is the derivation, and the map is what confirms the skill it names is a
 * skill this repo actually has.
 *
 * A table rather than a reading of the drift's prose. The detail line of a drift event says what went
 * wrong, in sentences, and a miner that inferred "this sounds like catch-up" from one of them would
 * be tagging rows with a guess — which the coverage check would then count as evidence. The one thing
 * a draft knows for certain is the surface it targets, so the surface is what resolves.
 */
const SURFACE_SKILLS: Readonly<Record<string, readonly string[]>> = {
  [REVIEW_SURFACE]: ["plan-review"],
};

/** A draft's tags, and what has to be settled when there are none. */
interface SkillTags {
  readonly skills: readonly string[];
  /** Why the draft carries no tag, in the words the operator needs to act on it. */
  readonly need?: string;
}

/**
 * Resolve a surface to the skills a row over it would cover.
 *
 * Every unresolved case is named rather than silently untagged, because an untagged draft is exactly
 * what this exists to stop shipping: the operator who adopts one has to know it will not count toward
 * any skill's coverage until a tag is added by hand.
 */
function skillsFor(surface: string, index: SkillsIndex | undefined): SkillTags {
  const declared = SURFACE_SKILLS[surface] ?? [];
  if (declared.length === 0) {
    return { skills: [], need: `no skills tag: nothing declares which skill reads the "${surface}" surface` };
  }
  if (index === undefined) {
    return {
      skills: [],
      need:
        `no skills tag: the skills map was not read, so "${declared.join(", ")}" could not be ` +
        `resolved to a skill this repo has`,
    };
  }

  const known = new Set(index.map((entry) => entry.name));
  const resolved = declared.filter((skill) => known.has(skill));
  if (resolved.length === 0) {
    return {
      skills: [],
      need:
        `no skills tag: the skills map has no "${declared.join(", ")}" playbook, and the tier gate ` +
        `counts rows per skill — tag it by hand or the coverage will not show`,
    };
  }
  return { skills: resolved };
}

/** Where a draft came from, so a reader can go back to the event. */
export interface DriftRef {
  readonly ts: string;
  readonly project: string;
  readonly milestone?: string;
  readonly task?: string;
}

/** How the funnel is currently treating this draft's dedup key. */
export type DraftDisposition = "surfaced" | "suppressed" | "blacklisted";

export interface DraftRow {
  /** The row id proposed. A slug, so it is a legal row id the moment it is accepted. */
  readonly id: string;
  /** The funnel's key. Repeat rejections of this key blacklist it, as for any other proposal. */
  readonly dedupKey: string;
  readonly disposition: DraftDisposition;
  readonly class: DraftClass;
  /** What the plan claimed. */
  readonly claim: string;
  /** What reality was. */
  readonly reality: string;
  /** The property that would have caught it. */
  readonly property: EvalProperty;
  /** The draft as a row — schema-valid, so accepting it is a file write and not an authoring job. */
  readonly row: EvalRow;
  /** What the operator has to settle before the row can run. */
  readonly needs?: string;
  /** How many drift events this one draft stands for. */
  readonly occurrences: number;
  readonly events: readonly DriftRef[];
}

/** A drift that cannot become a row, and why. Never dropped: an unminable drift is a finding too. */
export interface CannotDraft {
  readonly reason: string;
  readonly event: DriftRef;
  /** The deviation as recorded, when the event stated one. */
  readonly deviation?: string;
}

export interface MineResult {
  /** Drift events read. Every one is either behind a draft or listed in `cannot`. */
  readonly scanned: number;
  readonly drafts: readonly DraftRow[];
  readonly cannot: readonly CannotDraft[];
}

export interface MineOptions {
  /** Dedup keys the operator recently declined — surfaced again only as suppressed. */
  readonly rejectedKeys?: KeyLookup;
  /** Keys declined past the blacklist threshold. Hard-suppressed, as everywhere else in the funnel. */
  readonly blacklistedKeys?: KeyLookup;
  /**
   * The skills map, for tagging a draft with the skill whose substrate it measures. Absent, drafts
   * come back untagged and say so — the miner reads no directory to find one.
   */
  readonly skills?: SkillsIndex;
}

/** What the plan claimed and what happened instead, as the event recorded it. */
interface Deviation {
  readonly claim: string;
  readonly reality: string;
  /** The short label, when the event carried one. */
  readonly deviation?: string;
}

/**
 * Read a drift event's two shapes.
 *
 * The log holds both: the early events carry `declared` / `instead` / `why`, the later ones a
 * `deviation` label with a `detail` narrative. Neither is wrong, and rewriting the log to one shape
 * would edit history to make a reader's life easier. So both are read, and an event carrying neither
 * is not forced into a shape it does not have.
 */
function deviationOf(event: ActivityEvent): Deviation | null {
  const meta = event.meta ?? {};
  const declared = typeof meta.declared === "string" ? meta.declared : "";
  const instead = typeof meta.instead === "string" ? meta.instead : "";
  if (declared && instead) {
    return { claim: declared, reality: instead };
  }

  const deviation = typeof meta.deviation === "string" ? meta.deviation : "";
  const detail = typeof meta.detail === "string" ? meta.detail : "";
  if (deviation) {
    return { claim: deviation, reality: detail, deviation };
  }
  return null;
}

/** Collapse whitespace and cut to a length the row schema accepts, marking that it was cut. */
function fit(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/** A legal row id from arbitrary text. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

/**
 * The first source file named in the record.
 *
 * Deterministic on purpose: the detail is prose, and anything cleverer than "find the file path"
 * would be a guess about what the sentence meant. A record naming no file yields no draft of this
 * class, which the caller reports rather than papering over.
 */
function firstFile(text: string): string | null {
  const match = text.match(/[\w.@/-]+\.(?:ts|tsx|js|md|ya?ml|json|sh|css)\b/);
  return match ? match[0] : null;
}

/** The recognised drift classes, in the order they are tried. */
const CLASSES: readonly {
  readonly name: DraftClass;
  readonly matches: RegExp;
  /** The assertion, or the reason this record cannot carry one. */
  readonly draft: (deviation: Deviation, event: ActivityEvent) =>
    | { readonly subject: string; readonly property: EvalProperty }
    | { readonly cannot: string };
}[] = [
  {
    name: "undeclared-files",
    matches: /undeclared|outside (the )?declared files|declared files/i,
    draft(deviation) {
      const file = firstFile(`${deviation.reality} ${deviation.claim}`);
      if (!file) {
        return {
          cannot:
            "an undeclared-file drift needs the file it was about, and the record names no path",
        };
      }
      return {
        subject: file,
        // The review is the surface that should have named the file while the plan was still a draft.
        property: { kind: "contains", text: fit(file, MAX_ASSERTION_LENGTH) },
      };
    },
  },
  {
    name: "corrected-verify",
    matches: /verify corrected|invariant corrected/i,
    draft(_deviation, event) {
      if (!event.task) {
        return { cannot: "a corrected-verify drift needs the task whose verify was wrong, and the event anchors none" };
      }
      return {
        subject: `${event.milestone ?? event.project}-${event.task}`,
        // A review that named the task would have surfaced the verify before it was run.
        property: { kind: "contains", text: fit(event.task, MAX_ASSERTION_LENGTH) },
      };
    },
  },
];

/** The classes a reader is told about when a drift matched none of them. */
const CLASS_NAMES = CLASSES.map((entry) => entry.name).join(", ");

function refOf(event: ActivityEvent): DriftRef {
  return {
    ts: event.ts,
    project: event.project,
    ...(event.milestone ? { milestone: event.milestone } : {}),
    ...(event.task ? { task: event.task } : {}),
  };
}

/**
 * Turn recorded drift into draft rows.
 *
 * Pure over the events it is given — no read, no write, no clock — so the same log always mines to the
 * same drafts and a draft can be reviewed without wondering what else ran. Drafts sharing a dedup key
 * collapse into one carrying every event behind it, because the same failure twice is one row with
 * more evidence, not two rows.
 */
export function mineDriftRows(
  events: readonly ActivityEvent[],
  options: MineOptions = {},
): MineResult {
  const drifts = events.filter((event) => event.kind === ACTIVITY_KINDS.planDrift);
  const drafts = new Map<string, DraftRow>();
  const cannot: CannotDraft[] = [];

  for (const event of drifts) {
    const deviation = deviationOf(event);
    if (!deviation) {
      cannot.push({
        reason:
          "the event records neither declared/instead nor a deviation, so nothing states what the " +
          "plan claimed or what happened instead",
        event: refOf(event),
      });
      continue;
    }

    const text = `${deviation.claim} ${deviation.reality}`;
    const matched = CLASSES.find((entry) => entry.matches.test(text));
    if (!matched) {
      cannot.push({
        reason:
          `no property can be stated: this deviation names no surface answer to assert over ` +
          `(recognised classes: ${CLASS_NAMES})`,
        event: refOf(event),
        ...(deviation.deviation ? { deviation: deviation.deviation } : {}),
      });
      continue;
    }

    const drafted = matched.draft(deviation, event);
    if ("cannot" in drafted) {
      cannot.push({
        reason: drafted.cannot,
        event: refOf(event),
        ...(deviation.deviation ? { deviation: deviation.deviation } : {}),
      });
      continue;
    }

    const dedupKey = `eval-row:${matched.name}:${slug(drafted.subject)}`;
    const existing = drafts.get(dedupKey);
    if (existing) {
      drafts.set(dedupKey, {
        ...existing,
        occurrences: existing.occurrences + 1,
        events: [...existing.events, refOf(event)],
      });
      continue;
    }

    const claim = fit(deviation.claim, MAX_DESCRIPTION_LENGTH);
    const reality = fit(deviation.reality, MAX_DESCRIPTION_LENGTH);
    const id = slug(`drift-${matched.name}-${drafted.subject}`);
    const blacklisted = options.blacklistedKeys?.has(dedupKey) ?? false;
    const rejected = options.rejectedKeys?.has(dedupKey) ?? false;

    const tags = skillsFor(REVIEW_SURFACE, options.skills);

    drafts.set(dedupKey, {
      id,
      dedupKey,
      disposition: blacklisted ? "blacklisted" : rejected ? "suppressed" : "surfaced",
      class: matched.name,
      claim,
      reality,
      property: drafted.property,
      row: {
        id,
        surface: REVIEW_SURFACE,
        description: fit(`Drift ${event.ts}: plan said "${claim}"; reality: ${reality}`, MAX_DESCRIPTION_LENGTH),
        input: {
          project: event.project,
          ...(event.milestone ? { plan: event.milestone } : {}),
        },
        properties: [drafted.property],
        ...(tags.skills.length > 0 ? { skills: [...tags.skills] } : {}),
      },
      // The log anchors a milestone, never the plan file the review command takes, so the one thing
      // the miner cannot fill in is named rather than guessed at — and an unresolved tag joins it,
      // for the same reason: what the operator has to settle is stated, not left to be noticed.
      needs: [
        `confirm the plan file for milestone "${event.milestone ?? "(none recorded)"}"`,
        ...(tags.need ? [tags.need] : []),
      ].join("; "),
      occurrences: 1,
      events: [refOf(event)],
    });
  }

  return {
    scanned: drifts.length,
    drafts: [...drafts.values()].sort((left, right) =>
      left.dedupKey < right.dedupKey ? -1 : left.dedupKey > right.dedupKey ? 1 : 0,
    ),
    cannot,
  };
}

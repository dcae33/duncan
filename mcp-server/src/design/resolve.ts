/**
 * Resolving a project's design-system declaration, and reporting drift against its pin.
 *
 * A project states which design system it uses and which state of that system it was built against.
 * Without the pin, a design system that moves silently changes what every inheriting project is
 * checked against, and an adherence report becomes a statement about the present rather than about
 * the agreement the project made.
 *
 * The pin reuses the mechanism this repo already has for the same problem. A plan stamps a content
 * fingerprint of the spec it was authored against, and the validate engine reports when the spec has
 * moved since. A design-system pin is that same relationship: fingerprint at declaration time,
 * compare at check time. The fingerprint is of the token snapshot rather than of the stylesheet,
 * because the snapshot is what the workflow actually reads.
 *
 * A version is recorded alongside the fingerprint when the design system has one. It is not the
 * mechanism — a version can be bumped without the tokens changing, and tokens can change without a
 * bump — but it is what a human reads, and recording it costs nothing.
 *
 * Most projects have no UI. A project that declares nothing resolves to nothing, which is a supported
 * outcome and never an error.
 */

import { contentHash } from "../utils/hash.js";
import { BEHAVIOUR_KINDS, TEXT_WORK_LEVELS, type BehaviourKind, type TextWorkLevel } from "../validation/schemas.js";
import { BASE_AXES, resolveAxes } from "./axes.js";
import type { Axis, AxisOverride } from "./axes.js";
import type { TokenSnapshot } from "./tokens.js";

/** What a project's `project.md` declares. Absent for every project without UI. */
export interface DesignSystemDeclaration {
  /** Design system name, matching a directory under the domain's design-systems path. */
  readonly designSystem: string;
  /** Fingerprint of the token snapshot when the project declared it. */
  readonly pinnedHash?: string;
  /** The design system's version at declaration time. Human-facing; never the comparison. */
  readonly pinnedVersion?: string;
}

export interface ResolvedDesignSystem {
  readonly name: string;
  readonly version?: string;
  readonly tokens: TokenSnapshot["tokens"];
  readonly axes: readonly Axis[];
  /** Binding product rules, as authored. Surfaced at claim; never inherited by another project. */
  readonly bindingRules?: string;
}

export type PinStatus = "matched" | "drifted" | "unpinned";

export interface PinReport {
  readonly status: PinStatus;
  readonly pinnedHash?: string;
  readonly currentHash: string;
  readonly pinnedVersion?: string;
  readonly currentVersion?: string;
  readonly message?: string;
}

/**
 * The fingerprint a pin compares against.
 *
 * Taken over the token records alone, not the whole snapshot file: the snapshot also carries the date
 * it was taken and the source path, and a refresh that changes no token values would otherwise read
 * as drift. Values are what a project is checked against, so values are what the pin tracks.
 */
export function fingerprintTokens(snapshot: TokenSnapshot): string {
  const canonical = snapshot.tokens
    .map((token) => `${token.scope}|${token.name}|${token.resolved}`)
    .sort()
    .join("\n");
  return contentHash(canonical);
}

/** Compare a project's pin against the design system as it stands now. */
export function checkPin(
  declaration: DesignSystemDeclaration,
  snapshot: TokenSnapshot,
): PinReport {
  const currentHash = fingerprintTokens(snapshot);
  const currentVersion = snapshot.designSystem.version;

  if (!declaration.pinnedHash) {
    return {
      status: "unpinned",
      currentHash,
      currentVersion,
      message:
        `Project declares "${declaration.designSystem}" without a pin, so it is checked against ` +
        `whatever the design system currently holds. Record the fingerprint to pin it.`,
    };
  }

  if (declaration.pinnedHash === currentHash) {
    return {
      status: "matched",
      pinnedHash: declaration.pinnedHash,
      currentHash,
      pinnedVersion: declaration.pinnedVersion,
      currentVersion,
    };
  }

  const versionNote =
    declaration.pinnedVersion && currentVersion && declaration.pinnedVersion !== currentVersion
      ? ` Version moved from ${declaration.pinnedVersion} to ${currentVersion}.`
      : declaration.pinnedVersion === currentVersion && currentVersion
        ? ` Version is unchanged at ${currentVersion}, so the tokens moved without a release.`
        : "";

  return {
    status: "drifted",
    pinnedHash: declaration.pinnedHash,
    currentHash,
    pinnedVersion: declaration.pinnedVersion,
    currentVersion,
    message:
      `Design system "${declaration.designSystem}" has moved since this project pinned it ` +
      `(pinned ${declaration.pinnedHash}, now ${currentHash}).${versionNote} ` +
      `Re-pin once the change has been reviewed.`,
  };
}

/**
 * Parse a design-system declaration out of a project's `project.md`.
 *
 * The line mirrors how posture is declared — a labelled line rather than front matter — so a reader
 * meets one convention rather than two:
 *
 *   Design system: acme@0.1.0 (pin: a1b2c3d4e5f6)
 *
 * The version and the pin are both optional. A project with no such line returns null, which is the
 * ordinary case rather than a failure.
 */
export function parseDesignSystemDeclaration(
  projectContent: string,
): DesignSystemDeclaration | null {
  const match = projectContent.match(
    /^\s*(?:\*\*)?Design system(?:\*\*)?:\s*([A-Za-z0-9._-]+)(?:@([A-Za-z0-9._-]+))?\s*(?:\(pin:\s*([0-9a-f]+)\))?\s*$/m,
  );
  if (!match) return null;

  const [, designSystem, pinnedVersion, pinnedHash] = match;
  return {
    designSystem: designSystem!,
    ...(pinnedVersion ? { pinnedVersion } : {}),
    ...(pinnedHash ? { pinnedHash } : {}),
  };
}

/** Render a declaration back to its canonical line, for writing a pin into `project.md`. */
export function renderDesignSystemDeclaration(declaration: DesignSystemDeclaration): string {
  const version = declaration.pinnedVersion ? `@${declaration.pinnedVersion}` : "";
  const pin = declaration.pinnedHash ? ` (pin: ${declaration.pinnedHash})` : "";
  return `Design system: ${declaration.designSystem}${version}${pin}`;
}

/** The text of one task's block in a plan. */
function taskBlock(planContent: string, taskId: string): string | undefined {
  // Split on task boundaries rather than matching a block with a regex: the plan is YAML-ish text and
  // a lookahead for "the next task or the end" is easy to write in a dialect the runtime does not have.
  return planContent
    .split(/^- task:/m)
    .slice(1)
    .find((candidate) => candidate.trimStart().startsWith(taskId));
}

/**
 * Resolve a declared field for one task: the task's own value if it has one, otherwise the plan's.
 *
 * One implementation for every field that falls through this way. Each new field written as its own
 * copy of this walk is another chance for two surfaces to disagree about what a plan said, which is
 * the defect the shared UI-work resolution exists to close — repeating the pattern per field would
 * reintroduce it one field at a time.
 */
function resolvePlanField(
  planContent: string,
  taskId: string,
  taskKey: string,
  planLabel: string,
): string | null {
  const taskValue = taskBlock(planContent, taskId)?.match(new RegExp(`^\\s+${taskKey}:\\s*(\\S+)`, "m"))?.[1];
  if (taskValue) return taskValue;
  return planContent.match(new RegExp(`^\\*\\*${planLabel}\\*\\*:\\s*(\\S+)`, "m"))?.[1] ?? null;
}

/**
 * Resolve a task's UI-work level: the task's own declaration if it has one, otherwise the plan's.
 *
 * Mirrors how posture falls through, so a reader meets one precedence rule rather than two.
 *
 * Lives here rather than beside `claim-task` because the adherence scan needs the same answer. Two
 * implementations of one precedence rule is how the claim payload and the scan come to disagree about
 * what a task declared, which is exactly the defect this shared home closes.
 */
export function resolveUiWork(planContent: string, taskId: string): string | null {
  return resolvePlanField(planContent, taskId, "uiWork", "UI work");
}

/**
 * Whether a task writes text for people, the task's own declaration before the plan's. Null when
 * neither declares it, or declares what is no level. The claim and the review of a plan both ask here.
 */
export function resolveTextWork(planContent: string, taskId: string): TextWorkLevel | null {
  const declared = resolvePlanField(planContent, taskId, "textWork", "Text work");
  return TEXT_WORK_LEVELS.find((level) => level === declared) ?? null;
}

/** What a task does to behaviour, with the aim of work that keeps it. */
export interface TaskBehaviour {
  kind: BehaviourKind;
  /** Whether the task says its kind; unsaid, it is new. */
  declared: boolean;
  aim?: string;
  aimSeen?: string;
}

/**
 * What a task does to behaviour: its own declaration, else new behaviour or the mending of a fault, as
 * for every plan made before the field. A value that is no kind reads as unsaid. Every reader asks here.
 */
export function resolveBehaviour(planContent: string, taskId: string): TaskBehaviour {
  const block = taskBlock(planContent, taskId) ?? "";
  const line = (key: string): string | undefined => block.match(new RegExp(`^\\s+${key}:[ \\t]*(.+)$`, "m"))?.[1].trim();
  const said = BEHAVIOUR_KINDS.find((candidate) => candidate === line("behaviour"));
  const aim = line("aim");
  const aimSeen = line("aimSeen");
  return { kind: said ?? "new", declared: said !== undefined, ...(aim === undefined ? {} : { aim }), ...(aimSeen === undefined ? {} : { aimSeen }) };
}

/**
 * Resolve the design system a task is checked against, where the plan or task overrides the project's.
 *
 * Returns null when neither declares one, which is the common case: the project's own declaration
 * stands and nothing about it changes. The override exists for the project that builds part of its
 * work against a partner's system, and it resolves through the same chain as the UI level so the two
 * cannot drift apart.
 */
export function resolveDesignSystemOverride(planContent: string, taskId: string): string | null {
  return resolvePlanField(planContent, taskId, "designSystem", "Design system override");
}

export interface ResolveInput {
  readonly declaration: DesignSystemDeclaration | null;
  readonly snapshot: TokenSnapshot | null;
  readonly axisOverrides?: readonly AxisOverride[];
  readonly bindingRules?: string;
}

/**
 * Resolve a declaration into a usable design system with inheritance applied.
 *
 * Returns null for a project that declares none — the common case, and fully supported. Also returns
 * null when a declaration exists but its token snapshot does not, since a design system without
 * tokens cannot be checked against; the contract check is what diagnoses that, not this.
 */
export function resolveDesignSystem(input: ResolveInput): ResolvedDesignSystem | null {
  const { declaration, snapshot } = input;
  if (!declaration || !snapshot) return null;

  return {
    name: declaration.designSystem,
    ...(snapshot.designSystem.version ? { version: snapshot.designSystem.version } : {}),
    tokens: snapshot.tokens,
    axes: resolveAxes(BASE_AXES, input.axisOverrides ?? []),
    ...(input.bindingRules ? { bindingRules: input.bindingRules } : {}),
  };
}

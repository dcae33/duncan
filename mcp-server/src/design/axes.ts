/**
 * The axis registry: the named dimensions along which UI is rendered and discussed.
 *
 * The point is vocabulary, not execution. The matrix of every axis crossed with every other reaches
 * thousands of renders per component and is never enumerated; naming the axes once means `mobile-sm`
 * or `dark` mean the same thing in this session as in the next, and in one project as in another.
 *
 * Two properties follow from that:
 *
 *   - **Values resolve to definitions.** A named viewport gives a width, a named theme gives the
 *     selector that activates it. A name that resolves to nothing is not vocabulary, it is a label.
 *   - **An unregistered value is an error, not a miss.** Quietly accepting an unknown name is exactly
 *     how a shared vocabulary drifts back into private ones.
 *
 * Axes are one-dimensional on purpose. Device-and-orientation names like `mobile-landscape` carry two
 * dimensions in one value, which makes varying only orientation impossible; orientation is therefore
 * its own axis. The design system's brand source documents the guide's own device names as the
 * guide's usage — they are recorded there and are deliberately not the registry's vocabulary.
 *
 * Data fixtures are an axis too, and are absent here. They arrive with the milestone that introduces
 * fixtures, because a fixture name that resolves to no fixture would be a label.
 */

export type AxisId = "viewport" | "orientation" | "theme" | "locale" | "state" | "engine";

export interface AxisValue {
  readonly name: string;
  /** What the name resolves to: a width, a selector, an engine identifier. */
  readonly definition: string;
  /** Why this value exists, where that is not obvious from the definition. */
  readonly note?: string;
}

export interface Axis {
  readonly id: AxisId;
  readonly description: string;
  readonly values: readonly AxisValue[];
  /**
   * Set when the axis is named but has no values, so the distinction between "nothing registered
   * yet" and "no such axis" survives. An empty value set is never silently treated as complete.
   */
  readonly unpopulatedReason?: string;
}

/**
 * The base registry, inherited by any design system that does not override it.
 *
 * The viewport widths come from the brand style guide's grid pages. They are the brand's stated
 * breakpoints, and the implemented design system does not honour them — it declares no breakpoint
 * tokens and no width media queries, which its conformance log records as its largest gap. The
 * registry deliberately follows the guide rather than the implementation: the vocabulary should name
 * what the brand specifies, and the gap between that and any implementation is what an adherence
 * check exists to report.
 */
export const BASE_AXES: readonly Axis[] = [
  {
    id: "viewport",
    description: "Width bands from the brand grid. One dimension: width, not device.",
    values: [
      { name: "small", definition: "<768px", note: "5-column grid, 20px gutter, 16px margin" },
      { name: "medium", definition: "<992px", note: "8-column grid, 20px gutter, 24px margin" },
      { name: "large", definition: "<1440px", note: "12-column grid, 24px gutter, 48px margin" },
      {
        name: "extra-large",
        definition: ">=1920px",
        note: "Margins widen; content stays within the column area",
      },
    ],
  },
  {
    id: "orientation",
    description:
      "Separate from viewport because a device can be wide and portrait. The guide's own device names conflate the two; this keeps them variable independently.",
    values: [
      { name: "portrait", definition: "height > width" },
      { name: "landscape", definition: "width >= height" },
    ],
  },
  {
    id: "theme",
    description: "Token set in effect. Dark is the default; light is opt-in.",
    values: [
      { name: "dark", definition: ":root", note: "Default. No class on the document element." },
      { name: "light", definition: ".light", note: "Class toggled on the document element." },
    ],
  },
  {
    id: "locale",
    description: "Language and writing direction.",
    values: [],
    unpopulatedReason:
      "The design system has no locale mechanism: no text direction handling, no bundled strings, and components take localized copy from their consumer. A registered value would resolve to nothing.",
  },
  {
    id: "state",
    description: "Interaction state of a control.",
    values: [
      { name: "default", definition: "no pseudo-class" },
      { name: "hover", definition: ":hover" },
      { name: "focus", definition: ":focus-visible", note: "Keyboard focus, not pointer focus" },
      { name: "active", definition: ":active" },
      { name: "disabled", definition: ":disabled, [aria-disabled='true']" },
    ],
  },
  {
    id: "engine",
    description: "Browser engine, for rendering differences that are engine-specific.",
    values: [
      { name: "chromium", definition: "Blink" },
      { name: "firefox", definition: "Gecko" },
      { name: "webkit", definition: "WebKit" },
    ],
  },
];

/** A project's overrides, keyed by axis. Replaces or extends the base values for that axis only. */
export interface AxisOverride {
  readonly id: AxisId;
  /** Values added to the inherited set, or replacing a same-named inherited value. */
  readonly values: readonly AxisValue[];
  /** Drop these inherited value names. Applied before additions. */
  readonly remove?: readonly string[];
}

/**
 * Apply a project's overrides to the base registry.
 *
 * Inheritance works per value, not per axis: overriding one viewport keeps the rest. Replacing a
 * whole axis is expressed by removing the inherited values and adding new ones, which is deliberately
 * more verbose than overriding a single value, because wholesale replacement is the rarer intent and
 * the one more likely to be a mistake.
 */
export function resolveAxes(
  base: readonly Axis[] = BASE_AXES,
  overrides: readonly AxisOverride[] = [],
): Axis[] {
  const byId = new Map(overrides.map((override) => [override.id, override]));

  return base.map((axis) => {
    const override = byId.get(axis.id);
    if (!override) return axis;

    const removed = new Set(override.remove ?? []);
    const overridden = new Map(override.values.map((value) => [value.name, value]));

    const kept = axis.values
      .filter((value) => !removed.has(value.name))
      .map((value) => overridden.get(value.name) ?? value);

    const keptNames = new Set(kept.map((value) => value.name));
    const added = override.values.filter((value) => !keptNames.has(value.name));

    // Drop the axis's own reason before rebuilding it: an explanation of why an axis is empty is
    // false the moment a project populates it, and spreading the axis wholesale would carry it over.
    const values = [...kept, ...added];
    const { unpopulatedReason, ...withoutReason } = axis;
    return {
      ...withoutReason,
      values,
      ...(values.length === 0 && unpopulatedReason ? { unpopulatedReason } : {}),
    };
  });
}

export interface AxisLookupError {
  readonly axis: string;
  readonly value: string;
  readonly reason: string;
  /** Registered values for the axis, so the error can suggest rather than only refuse. */
  readonly registered: readonly string[];
}

export type AxisLookup =
  | { readonly ok: true; readonly value: AxisValue }
  | { readonly ok: false; readonly error: AxisLookupError };

/**
 * Resolve `axis:value` to its definition.
 *
 * Returns a result rather than throwing, and never falls back to a default: an unregistered name is
 * reported with the registered alternatives, so the caller either corrects the name or registers it.
 */
export function lookupAxisValue(
  axes: readonly Axis[],
  axisId: string,
  valueName: string,
): AxisLookup {
  const axis = axes.find((candidate) => candidate.id === axisId);
  if (!axis) {
    return {
      ok: false,
      error: {
        axis: axisId,
        value: valueName,
        reason: `Unknown axis "${axisId}".`,
        registered: axes.map((candidate) => candidate.id),
      },
    };
  }

  const value = axis.values.find((candidate) => candidate.name === valueName);
  if (value) return { ok: true, value };

  const reason = axis.unpopulatedReason
    ? `Axis "${axisId}" has no registered values. ${axis.unpopulatedReason}`
    : `"${valueName}" is not a registered value of "${axisId}".`;

  return {
    ok: false,
    error: { axis: axisId, value: valueName, reason, registered: axis.values.map((v) => v.name) },
  };
}

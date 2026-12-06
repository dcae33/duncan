/**
 * What the operator pointed at, described well enough for two different readers.
 *
 * A mark has to serve an agent trying to find the element in source, and a person trying to recognise
 * which thing on the page this was about. Those pull in different directions: the agent wants an
 * identifier, the person wants a description, and the identifier is the part that rots.
 *
 * It rots for a specific reason worth stating rather than discovering. The fix a mark asks for is the
 * single most likely thing to invalidate the mark's own selector — "this button is the wrong red"
 * gets answered by editing the button, and the edit can move it, rename its class, or restructure the
 * markup around it. So the selector is treated as a best effort with a stated basis, and everything
 * else in the mark exists so that the mark is still legible when the selector stops resolving. A mark
 * that has become an orphaned identifier is worthless; a mark that says "the primary call-to-action
 * button reading 'Buy now', 100x40, background rgb(255,45,85)" is still actionable.
 *
 * Two consequences follow, and both are deliberate:
 *
 *   Selector parts are chosen for durability over readability, and every candidate is checked against
 *   the live page before it is used. Anything that looks machine-made — a hashed class, a counted id,
 *   a framework-prefixed test hook — is declined, and anything that names more than one element is
 *   declined too, however well it reads. What is left is an author-written handle that identifies the
 *   element; where there is none, the selector is a position in the tree, which is uglier and more
 *   honest.
 *
 *   Computed styles are captured, and they earn their place specifically because they exist nowhere
 *   else. They are the resolved output of the whole cascade at the moment the operator was looking at
 *   it, they cannot be recovered from the source afterwards, and they are what a deterministic check
 *   compares against token values later — the whole point of the design-system half of this arc.
 *
 * The browser-side half is a source string rather than compiled TypeScript. The overlay is injected
 * into someone else's page and does not go through a build step, so the capture has to arrive as
 * text; keeping it here rather than in overlay.ts is what lets the overlay's isolation be tested with
 * a capture that has no opinions, and the capture be tested without an overlay.
 */

/**
 * Attributes an author writes on purpose, in rough order of how much they mean it.
 *
 * `role` is last because it is the weakest of them: an author does write it deliberately, but a page
 * has many buttons and one navigation, so it identifies an element only sometimes. That is survivable
 * because every candidate here is checked against the page before it is used.
 */
const STABLE_ATTRIBUTES = ["data-testid", "data-test-id", "data-test", "data-cy", "data-qa", "name", "aria-label", "role"];

/**
 * The computed properties a mark carries.
 *
 * Curated, not exhaustive. A browser reports several hundred computed properties and a mark carrying
 * all of them is a mark nobody reads; these are the ones a design-token check actually compares —
 * colour, type, spacing, border and shadow — plus the few layout properties that explain why
 * something looked wrong in the first place.
 */
const CAPTURED_STYLES = [
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "letter-spacing",
  "text-transform",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "gap",
  "border-top-width",
  "border-top-style",
  "border-top-color",
  "border-radius",
  "box-shadow",
  "display",
  "opacity",
];

/** How the selector was arrived at. Recorded because it is what tells a reader how far to trust it. */
export type SelectorBasis = "id" | "attribute" | "class" | "structure";

export interface MarkElement {
  readonly tag: string;
  readonly id?: string;
  /** Every class the element carries, whether or not one of them ended up in the selector. */
  readonly classes: string[];
  readonly attributes: Record<string, string>;
  /** A short excerpt of the element's text, which is usually how a person recognises it. */
  readonly text?: string;
}

export interface AncestorStep {
  readonly tag: string;
  readonly id?: string;
  readonly classes: string[];
  readonly testId?: string;
  readonly role?: string;
  /** Position among same-tag siblings, 1-based, as `:nth-of-type` counts. */
  readonly nthOfType: number;
}

/**
 * One thing that was moving on the element when it was picked.
 *
 * Only the live page knows this, and only while it is happening. A note about a mid-fade artifact is
 * unactionable an hour later, when the element is sitting at its final value and the source shows
 * nothing wrong — so the evidence has to travel with the note or it does not exist.
 */
export interface MarkMotion {
  readonly kind: "animation" | "transition";
  /** The keyframes name, or the property a transition is running on. */
  readonly name: string;
  /** How far through its active phase, 0 to 1, when the browser reports it. */
  readonly progress?: number;
}

export interface MarkGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly devicePixelRatio: number;
}

/** What the browser posts. Untrusted input: it arrives in a request body from a page. */
export interface MarkPayload {
  /**
   * Which project the mark belongs to. The proxy overwrites whatever arrives here with the alias it
   * was started against, for the reason it stamps identity and time itself: a page can say anything,
   * and a mark filed under the wrong project is a mark nobody finds. Absent on marks taken before
   * the proxy required an alias, which is why it is optional rather than refused when missing.
   */
  readonly project?: string;
  readonly note: string;
  readonly url: string;
  readonly selector: string;
  readonly selectorBasis: SelectorBasis;
  /** One line on why this selector and how much to trust it. */
  readonly selectorNote: string;
  readonly element: MarkElement;
  readonly ancestorPath: AncestorStep[];
  readonly computedStyles: Record<string, string>;
  /**
   * What was animating on the element at pick time. An empty list means nothing was; absent
   * altogether means the mark predates this being captured, which is a different thing and is
   * rendered as a different thing.
   */
  readonly motion?: MarkMotion[];
  readonly geometry: MarkGeometry;
}

/** A stored mark: the payload plus the identity and time the proxy stamped on it. */
export interface Mark extends MarkPayload {
  readonly id: string;
  readonly createdAt: string;
}

/** A mark that arrived malformed. Carries a reason the operator can act on rather than a stack. */
export class MarkError extends Error {}

// ---------------------------------------------------------------------------
// Limits. These are bounds on a request body from a page, so they are about not letting a runaway or
// hostile page fill a disk, not about what a well-behaved overlay sends.
// ---------------------------------------------------------------------------
const MAX_NOTE = 4000;
const MAX_STRING = 1000;
const MAX_ANCESTORS = 40;
const MAX_STYLES = 120;
const MAX_CLASSES = 24;
const MAX_ATTRIBUTES = 24;
const MAX_MOTION = 12;

function asString(value: unknown, field: string, limit = MAX_STRING): string {
  if (typeof value !== "string") throw new MarkError(`mark.${field} must be a string`);
  return value.slice(0, limit);
}

function asOptionalString(value: unknown, field: string, limit = MAX_STRING): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return asString(value, field, limit);
}

function asNumber(value: unknown, field: string): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) throw new MarkError(`mark.${field} must be a finite number`);
  return numeric;
}

function asStringArray(value: unknown, field: string, limit: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new MarkError(`mark.${field} must be an array`);
  return value.slice(0, limit).map((item, index) => asString(item, `${field}[${index}]`, 200));
}

function asStringRecord(value: unknown, field: string, limit: number): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new MarkError(`mark.${field} must be an object`);
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, limit)) {
    if (typeof item !== "string") continue;
    out[key.slice(0, 100)] = item.slice(0, 500);
  }
  return out;
}

function asMotion(value: unknown): MarkMotion[] {
  if (!Array.isArray(value)) throw new MarkError("mark.motion must be an array");
  return value.slice(0, MAX_MOTION).map((entry, index) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const progress = item.progress === undefined || item.progress === null
      ? undefined
      : asNumber(item.progress, `motion[${index}].progress`);
    return {
      kind: item.kind === "transition" ? ("transition" as const) : ("animation" as const),
      name: asString(item.name ?? "", `motion[${index}].name`, 200),
      progress,
    };
  });
}

/**
 * Validate and normalise a posted mark.
 *
 * An empty note is accepted rather than refused. The note is the point of a mark, but an operator who
 * points at something and saves without typing has still told the agent which thing they meant, and
 * discarding that is a worse outcome than storing a mark that says only "this one".
 */
export function parseMark(raw: unknown): MarkPayload {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new MarkError("a mark must be a JSON object");
  }
  const input = raw as Record<string, unknown>;

  const selectorBasis = input.selectorBasis;
  if (
    selectorBasis !== "id" &&
    selectorBasis !== "attribute" &&
    selectorBasis !== "class" &&
    selectorBasis !== "structure"
  ) {
    throw new MarkError(`mark.selectorBasis must be one of id | attribute | class | structure`);
  }

  const elementInput = input.element;
  if (typeof elementInput !== "object" || elementInput === null || Array.isArray(elementInput)) {
    throw new MarkError("mark.element must be an object describing the element");
  }
  const element = elementInput as Record<string, unknown>;

  const geometryInput = (input.geometry ?? {}) as Record<string, unknown>;
  const ancestorsInput = Array.isArray(input.ancestorPath) ? input.ancestorPath.slice(0, MAX_ANCESTORS) : [];

  return {
    project: asOptionalString(input.project, "project", 200),
    note: asString(input.note ?? "", "note", MAX_NOTE),
    url: asString(input.url ?? "", "url"),
    selector: asString(input.selector, "selector"),
    selectorBasis,
    selectorNote: asString(input.selectorNote ?? "", "selectorNote"),
    element: {
      tag: asString(element.tag, "element.tag", 100).toLowerCase(),
      id: asOptionalString(element.id, "element.id", 200),
      classes: asStringArray(element.classes, "element.classes", MAX_CLASSES),
      attributes: asStringRecord(element.attributes, "element.attributes", MAX_ATTRIBUTES),
      text: asOptionalString(element.text, "element.text", 300),
    },
    ancestorPath: ancestorsInput.map((step, index) => {
      const entry = (step ?? {}) as Record<string, unknown>;
      return {
        tag: asString(entry.tag ?? "", `ancestorPath[${index}].tag`, 100).toLowerCase(),
        id: asOptionalString(entry.id, `ancestorPath[${index}].id`, 200),
        classes: asStringArray(entry.classes, `ancestorPath[${index}].classes`, MAX_CLASSES),
        testId: asOptionalString(entry.testId, `ancestorPath[${index}].testId`, 200),
        role: asOptionalString(entry.role, `ancestorPath[${index}].role`, 100),
        nthOfType: entry.nthOfType === undefined ? 1 : asNumber(entry.nthOfType, `ancestorPath[${index}].nthOfType`),
      };
    }),
    computedStyles: asStringRecord(input.computedStyles, "computedStyles", MAX_STYLES),
    motion: input.motion === undefined ? undefined : asMotion(input.motion),
    geometry: {
      x: asNumber(geometryInput.x ?? 0, "geometry.x"),
      y: asNumber(geometryInput.y ?? 0, "geometry.y"),
      width: asNumber(geometryInput.width ?? 0, "geometry.width"),
      height: asNumber(geometryInput.height ?? 0, "geometry.height"),
      viewportWidth: asNumber(geometryInput.viewportWidth ?? 0, "geometry.viewportWidth"),
      viewportHeight: asNumber(geometryInput.viewportHeight ?? 0, "geometry.viewportHeight"),
      devicePixelRatio: asNumber(geometryInput.devicePixelRatio ?? 1, "geometry.devicePixelRatio"),
    },
  };
}

/**
 * A mark as prose.
 *
 * This is the answer to "what happens when the selector stops resolving". Everything a person needs
 * to walk back to the element by eye is here — what it was, what it said, how big it was, what colour
 * it came out — so a mark whose identifier has rotted degrades into a description rather than into an
 * orphaned string. It is also what the `marks` command prints, so reading marks needs no second step.
 */
export function describeMark(mark: Mark): string {
  const { element, geometry } = mark;
  const opening = [
    `<${element.tag}`,
    element.id ? ` id="${element.id}"` : "",
    element.classes.length > 0 ? ` class="${element.classes.join(" ")}"` : "",
    ">",
  ].join("");

  const lines = [
    `mark ${mark.id} — ${mark.createdAt}`,
    `project:  ${mark.project ?? "(none — taken before the proxy required a project)"}`,
    `page:     ${mark.url}`,
    `note:     ${mark.note === "" ? "(none given — the operator pointed without typing)" : mark.note}`,
    "",
    `element:  ${opening}${element.text ? ` ${JSON.stringify(element.text)}` : ""}`,
    `selector: ${mark.selector}`,
    `          basis ${mark.selectorBasis}${mark.selectorNote ? ` — ${mark.selectorNote}` : ""}`,
  ];

  if (mark.ancestorPath.length > 0) {
    lines.push(`path:     ${mark.ancestorPath.map(describeStep).join(" > ")}`);
  }

  lines.push(
    `box:      ${round(geometry.width)}x${round(geometry.height)} at (${round(geometry.x)}, ${round(geometry.y)})` +
      ` in a ${round(geometry.viewportWidth)}x${round(geometry.viewportHeight)} viewport` +
      (geometry.devicePixelRatio !== 1 ? ` at ${geometry.devicePixelRatio}x` : ""),
  );

  const styles = Object.entries(mark.computedStyles);
  if (styles.length > 0) {
    lines.push("styles:");
    for (const [property, value] of styles) lines.push(`          ${property}: ${value}`);
  }

  // Absent on a mark taken before any of this was captured, and that mark renders as it always did.
  // An empty list is a different claim — nothing was moving — and gets said out loud, together with
  // what this cannot see, so "no motion recorded" is never mistaken for "nothing was moving".
  if (mark.motion !== undefined) {
    lines.push(
      mark.motion.length === 0
        ? "motion:   nothing was animating on this element when it was picked"
        : `motion:   ${mark.motion.map(describeMotion).join("\n          ")}`,
    );
    lines.push("          CSS only — motion driven by JavaScript cannot be seen from the page and is not recorded");
  }

  return lines.join("\n");
}

function describeMotion(motion: MarkMotion): string {
  const through = motion.progress === undefined ? "" : `, ${Math.round(motion.progress * 100)}% through`;
  return `${motion.name} (${motion.kind}${through})`;
}

function describeStep(step: AncestorStep): string {
  let text = step.tag;
  if (step.id) text += `#${step.id}`;
  if (step.testId) text += `[${step.testId}]`;
  else if (step.role) text += `(${step.role})`;
  return text;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * The browser-side capture, as source.
 *
 * Inlined into the overlay's closure, where it must define `__annotateBuildMark(element, note)`.
 * ES5-flavoured for the same reason as the overlay: it runs unbuilt in whatever browser is pointed at
 * whatever dev server, and a syntax a browser three versions back cannot parse is a mark that never
 * gets taken.
 */
export const MARK_CAPTURE_SOURCE = `  var STABLE_ATTRIBUTES = ${JSON.stringify(STABLE_ATTRIBUTES)};
  var CAPTURED_STYLES = ${JSON.stringify(CAPTURED_STYLES)};

  // Does this identifier look like something a build tool made up?
  //
  // Digits are the reliable tell: counters and content hashes both produce them, and authors writing
  // an id or a test hook by hand very rarely do. Framework-generated prefixes are listed because they
  // are cheap to recognise and common enough to matter. This heuristic will be wrong sometimes in
  // both directions, and being wrong is survivable — a false positive costs a longer structural
  // selector, and a false negative costs a selector that stops resolving after the next build, which
  // is a case the rest of the mark is built to absorb.
  function __annotateLooksGenerated(value) {
    if (!value) { return true; }
    if (/^(:r|radix-|headlessui-|react-aria-|mui-|ng-|ember|__)/i.test(value)) { return true; }
    if (/\\d{4,}/.test(value)) { return true; }
    var segments = String(value).split(/[-_]/);
    for (var i = 0; i < segments.length; i++) {
      var segment = segments[i];
      if (segment.length >= 5 && /[a-z]/i.test(segment) && /\\d/.test(segment)) { return true; }
    }
    return false;
  }

  function __annotateAttr(element, name) {
    return element && element.getAttribute ? element.getAttribute(name) : null;
  }

  function __annotateTag(element) {
    return element && element.tagName ? String(element.tagName).toLowerCase() : "unknown";
  }

  function __annotateClasses(element) {
    var raw = __annotateAttr(element, "class");
    if (!raw) { return []; }
    return String(raw).split(/\\s+/).filter(function (name) { return name !== ""; }).slice(0, 24);
  }

  // Does this selector name exactly this element, on the page as it stands?
  //
  // The document is the only authority on it. An id can be duplicated, a role is usually shared, a
  // class may name one element or two hundred — and none of that is visible from the element alone.
  // A page that cannot be asked answers "unknown" rather than "no", because declining a hand-written
  // id merely because nothing confirmed it would make every selector structural.
  function __annotateIdentifies(element, selector) {
    if (typeof document === "undefined" || !document || !document.querySelectorAll) { return null; }
    try {
      var found = document.querySelectorAll(selector);
      return found.length === 1 && found[0] === element;
    } catch (error) {
      // An unaskable selector — one the page cannot even parse — is one this element will not use.
      return null;
    }
  }

  function __annotateStableAttribute(element) {
    for (var i = 0; i < STABLE_ATTRIBUTES.length; i++) {
      var name = STABLE_ATTRIBUTES[i];
      var value = __annotateAttr(element, name);
      if (!value || __annotateLooksGenerated(value)) { continue; }
      var selector = "[" + name + "=" + JSON.stringify(value) + "]";
      // Kept walking rather than settled for: a name shared by a radio group identifies nothing,
      // and the next attribute down the list may well identify the element.
      if (__annotateIdentifies(element, selector) === false) { continue; }
      return { name: name, value: value, selector: selector };
    }
    return null;
  }

  // A class as a handle, and only where the page says it names one element.
  //
  // Classes were kept out of selectors entirely at first, and the reason still holds: a generated
  // class name is precise today and meaningless after the next build, so the generated-looking ones
  // are still refused. What changed is the other half — an author-written class that identifies
  // exactly one element is a better handle than a position in the tree, which any structural edit
  // above the element breaks. Uniqueness is the whole difference between the two cases, only the
  // document can answer it, and so a class is never taken on a guess: unknown is not good enough.
  function __annotateClassAnchor(element) {
    var classes = __annotateClasses(element);
    var candidates = [];
    for (var i = 0; i < classes.length; i++) {
      if (!__annotateLooksGenerated(classes[i])) { candidates.push(classes[i]); }
    }
    if (candidates.length === 0) { return null; }

    var tried = [];
    for (var c = 0; c < candidates.length; c++) { tried.push("." + candidates[c]); }
    // All of them together, which distinguishes an element whose classes are each shared but whose
    // combination is not.
    if (candidates.length > 1) { tried.push(__annotateTag(element) + "." + candidates.join(".")); }

    for (var t = 0; t < tried.length; t++) {
      if (__annotateIdentifies(element, tried[t]) === true) {
        return {
          selector: tried[t],
          basis: "class",
          note: "an author-written class naming one element on the page; renaming it breaks the mark"
        };
      }
    }
    return null;
  }

  function __annotateNthOfType(element) {
    var parent = element.parentElement;
    if (!parent || !parent.children) { return 1; }
    var seen = 0;
    for (var i = 0; i < parent.children.length; i++) {
      var sibling = parent.children[i];
      if (__annotateTag(sibling) === __annotateTag(element)) {
        seen += 1;
        if (sibling === element) { return seen; }
      }
    }
    return 1;
  }

  // An anchor is an ancestor (or the element itself) worth naming directly. Anchoring shortens the
  // path and, more importantly, makes it survive edits above the anchor — restructuring a page's
  // layout wrappers is common and should not invalidate a mark on a button inside them.
  //
  // The tiers run from the handle an author meant most to the one they meant least: an id, then a
  // test hook or another written-on-purpose attribute, then a class. Nothing below that is a handle
  // at all, and the caller falls back to position.
  function __annotateAnchor(element) {
    var id = __annotateAttr(element, "id");
    if (id && !__annotateLooksGenerated(id) && __annotateIdentifies(element, "#" + id) !== false) {
      return {
        selector: "#" + id,
        basis: "id",
        note: "an author-written id, the most likely part of this mark to still resolve later"
      };
    }
    var attribute = __annotateStableAttribute(element);
    if (attribute) {
      return {
        selector: attribute.selector,
        basis: "attribute",
        note: "an author-written " + attribute.name + ", which survives restyling but not renaming"
      };
    }
    return __annotateClassAnchor(element);
  }

  function __annotateSelectorFor(element) {
    var direct = __annotateAnchor(element);
    if (direct) {
      return { selector: direct.selector, basis: direct.basis, note: direct.note };
    }

    // No handle on the element itself: walk up, naming each step by position, and stop at the first
    // ancestor that has one. The steps themselves carry no classes — a step is a position among
    // siblings, and a class that did not identify its own element will not identify one here either.
    var steps = [];
    var node = element;
    var anchored = false;
    for (var depth = 0; node && depth < 20; depth++) {
      var anchor = node === element ? null : __annotateAnchor(node);
      if (anchor) { steps.unshift(anchor.selector); anchored = true; break; }
      if (!node.parentElement) { steps.unshift(__annotateTag(node)); break; }
      steps.unshift(__annotateTag(node) + ":nth-of-type(" + __annotateNthOfType(node) + ")");
      node = node.parentElement;
    }

    return {
      selector: steps.join(" > "),
      basis: "structure",
      note: anchored
        ? "a position beneath the nearest named ancestor; moving the element breaks it"
        : "a position in the document; any structural edit above the element breaks it"
    };
  }

  function __annotateAncestors(element) {
    var path = [];
    var node = element;
    for (var depth = 0; node && depth < 20; depth++) {
      path.unshift({
        tag: __annotateTag(node),
        id: __annotateAttr(node, "id") || undefined,
        classes: __annotateClasses(node),
        testId: __annotateAttr(node, "data-testid") || undefined,
        role: __annotateAttr(node, "role") || undefined,
        nthOfType: __annotateNthOfType(node)
      });
      node = node.parentElement;
    }
    return path;
  }

  function __annotateStyles(element) {
    var styles = {};
    if (!window.getComputedStyle) { return styles; }
    var computed = window.getComputedStyle(element);
    if (!computed) { return styles; }
    for (var i = 0; i < CAPTURED_STYLES.length; i++) {
      var property = CAPTURED_STYLES[i];
      var value = computed.getPropertyValue ? computed.getPropertyValue(property) : "";
      if (value) { styles[property] = String(value).trim(); }
    }
    return styles;
  }

  function __annotateText(element) {
    var text = element && element.textContent ? String(element.textContent) : "";
    text = text.replace(/\\s+/g, " ").trim();
    return text.length > 120 ? text.slice(0, 119) + "\\u2026" : text;
  }

  function __annotateAttributes(element) {
    var attributes = {};
    var wanted = STABLE_ATTRIBUTES.concat(["role", "type", "href", "alt", "title", "placeholder"]);
    for (var i = 0; i < wanted.length; i++) {
      var value = __annotateAttr(element, wanted[i]);
      if (value) { attributes[wanted[i]] = String(value).slice(0, 500); }
    }
    return attributes;
  }

  // What was moving on this element at the moment it was picked.
  //
  // Only the browser knows this and only while it is happening. An hour later the element is sitting
  // at its final value and the source shows nothing wrong, so a note about a mid-fade artifact has
  // to carry its own evidence or it cannot be acted on at all.
  //
  // This sees CSS animations and transitions, which is what the browser will report. Motion driven
  // by JavaScript — a script writing style every frame — is invisible from here without an
  // extension, and the mark says so where it renders rather than reading as "nothing was moving".
  function __annotateMotion(element) {
    var moving = [];
    if (!element || !element.getAnimations) { return moving; }
    var running;
    try {
      running = element.getAnimations();
    } catch (error) {
      return moving;
    }
    for (var i = 0; i < running.length && i < 12; i++) {
      var animation = running[i];
      var timing = animation.effect && animation.effect.getComputedTiming
        ? animation.effect.getComputedTiming()
        : null;
      moving.push({
        kind: animation.transitionProperty ? "transition" : "animation",
        name: animation.animationName || animation.transitionProperty || "unnamed",
        progress: timing && typeof timing.progress === "number" ? timing.progress : undefined
      });
    }
    return moving;
  }

  function __annotateBuildMark(element, note) {
    var chosen = __annotateSelectorFor(element);
    var box = element.getBoundingClientRect
      ? element.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };

    return {
      note: note || "",
      url: window.location ? String(window.location.href) : "",
      selector: chosen.selector,
      selectorBasis: chosen.basis,
      selectorNote: chosen.note,
      element: {
        tag: __annotateTag(element),
        id: __annotateAttr(element, "id") || undefined,
        classes: __annotateClasses(element),
        attributes: __annotateAttributes(element),
        text: __annotateText(element)
      },
      ancestorPath: __annotateAncestors(element),
      computedStyles: __annotateStyles(element),
      motion: __annotateMotion(element),
      geometry: {
        x: box.left,
        y: box.top,
        width: box.width,
        height: box.height,
        viewportWidth: window.innerWidth || 0,
        viewportHeight: window.innerHeight || 0,
        devicePixelRatio: window.devicePixelRatio || 1
      }
    };
  }`;

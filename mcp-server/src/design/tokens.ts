/**
 * Token snapshot: a design system's CSS custom properties, projected into structured values.
 *
 * The design system's stylesheet is the source of truth — it is what actually ships to consumers.
 * This module reads it and produces the snapshot that lives at the design system's conventional
 * `tokens.json`. Everything here is pure: callers supply the stylesheet text and the stamp, so the
 * parse and the projection test without touching disk or a clock.
 *
 * Why the snapshot stores more than the file says:
 *
 *   - **Resolved values.** Roughly a quarter of the declarations are `var()` aliases pointing at
 *     other tokens. A hardcoded colour in an implementation corresponds to whichever token *holds*
 *     that value, which is the end of the alias chain, not its start. Resolving once at snapshot time
 *     costs nothing; resolving on every adherence run costs on every run.
 *   - **Scope.** The same token name carries different values under `:root` and `.light`, and again
 *     under the conditional blocks. Collapsing them would make light and dark indistinguishable.
 *   - **Comments.** The trailing comment is usually the only statement of a token's intent, and the
 *     token index surfaced at claim is far less useful without it.
 *
 * The snapshot is generated, never hand-edited. A hand-edited snapshot is a second copy of the tokens
 * that drifts silently, which is the exact failure the design-system contract exists to prevent —
 * hence `detectSnapshotDrift`, which compares the stylesheet's fingerprint against the one recorded
 * when the snapshot was taken.
 */

import { contentHash } from "../utils/hash.js";

/**
 * Where a declaration sits. `root` and `light` are the theme scopes; a conditional block is keyed by
 * its own condition text, so `@media (prefers-reduced-transparency: reduce)` stays legible in the
 * snapshot rather than becoming an opaque index.
 */
export type TokenScope = string;

export const ROOT_SCOPE = "root";
export const LIGHT_SCOPE = "light";

export interface TokenRecord {
  readonly name: string;
  /** The declaration exactly as written, including any `var()` reference. */
  readonly raw: string;
  /** `raw` with alias chains followed. Equal to `raw` when the value is already literal. */
  readonly resolved: string;
  readonly scope: TokenScope;
  /** Trailing comment on the declaration, when present. The token's stated intent. */
  readonly comment?: string;
}

export interface TokenSnapshot {
  readonly source: {
    /** Where the stylesheet was read from, as configured rather than hardcoded. */
    readonly path: string;
    /** Fingerprint of the stylesheet at the moment the snapshot was taken. */
    readonly hash: string;
    readonly takenOn: string;
  };
  readonly designSystem: {
    readonly name: string;
    readonly version?: string;
  };
  readonly tokens: readonly TokenRecord[];
}

/** A declaration and the selector block it was found in. */
interface RawDeclaration {
  name: string;
  value: string;
  scope: TokenScope;
  comment?: string;
}

/**
 * Strip block comments while preserving the trailing comment on each declaration line.
 *
 * Done in one pass rather than with a regex per declaration because values span lines: a font stack
 * runs across two, and a naive line-oriented parse splits it in half.
 */
function parseDeclarations(css: string): RawDeclaration[] {
  const declarations: RawDeclaration[] = [];
  const scopeStack: TokenScope[] = [];

  let index = 0;
  let pendingSelector = "";

  const currentScope = (): TokenScope => {
    // Innermost theme selector wins; a conditional wrapper contributes its condition when it is the
    // only thing on the stack (a bare `@media` block with declarations directly inside).
    for (let depth = scopeStack.length - 1; depth >= 0; depth--) {
      const scope = scopeStack[depth];
      if (scope) return scope;
    }
    return ROOT_SCOPE;
  };

  while (index < css.length) {
    const char = css[index];

    if (char === "/" && css[index + 1] === "*") {
      const end = css.indexOf("*/", index + 2);
      index = end === -1 ? css.length : end + 2;
      continue;
    }

    if (char === "{") {
      scopeStack.push(scopeFromSelector(pendingSelector, scopeStack));
      pendingSelector = "";
      index += 1;
      continue;
    }

    if (char === "}") {
      scopeStack.pop();
      pendingSelector = "";
      index += 1;
      continue;
    }

    if (char === ";") {
      const declaration = readDeclaration(pendingSelector, currentScope(), css, index);
      if (declaration) declarations.push(declaration);
      pendingSelector = "";
      index += 1;
      continue;
    }

    pendingSelector += char;
    index += 1;
  }

  return declarations;
}

/**
 * Map a selector to a scope name. Theme selectors get stable names; a conditional at-rule keeps its
 * own condition text. A selector list like `:root, .light` declares the same values for both, and is
 * recorded under root because that is the value a consumer gets by default.
 */
function scopeFromSelector(selector: string, stack: readonly TokenScope[]): TokenScope {
  const text = selector.trim().replace(/\s+/g, " ");
  if (!text) return stack[stack.length - 1] ?? ROOT_SCOPE;

  if (text.startsWith("@media") || text.startsWith("@supports")) return text;

  const selectors = text.split(",").map((part) => part.trim());
  const conditional = stack.find((scope) => scope.startsWith("@"));

  if (selectors.includes(":root")) return conditional ?? ROOT_SCOPE;
  if (selectors.includes(".light")) return conditional ?? LIGHT_SCOPE;

  // `@layer` wrappers and rule selectors carry no tokens of interest; inherit whatever encloses them.
  return stack[stack.length - 1] ?? ROOT_SCOPE;
}

/**
 * Pull a `--name: value` pair out of the text accumulated before a semicolon.
 *
 * The whole buffer is one declaration, so the property name is matched from its start rather than
 * searched for. Searching would find the `--` inside a `var(--other)` reference instead of the name.
 */
function readDeclaration(
  buffer: string,
  scope: TokenScope,
  css: string,
  semicolonIndex: number,
): RawDeclaration | null {
  const match = /^(--[A-Za-z0-9_-]+)\s*:([\s\S]*)$/.exec(buffer.trim());
  if (!match) return null;

  const [, name, rawValue] = match;
  const value = rawValue!.replace(/\s+/g, " ").trim();
  if (!value) return null;

  return { name: name!, value, scope, comment: trailingComment(css, semicolonIndex) };
}

/** The comment immediately following a declaration, on the same line. */
function trailingComment(css: string, semicolonIndex: number): string | undefined {
  let cursor = semicolonIndex + 1;
  while (cursor < css.length && (css[cursor] === " " || css[cursor] === "\t")) cursor += 1;
  if (css[cursor] !== "/" || css[cursor + 1] !== "*") return undefined;

  const end = css.indexOf("*/", cursor + 2);
  if (end === -1) return undefined;

  const comment = css.slice(cursor + 2, end).trim();
  return comment.length > 0 ? comment : undefined;
}

const MAX_ALIAS_DEPTH = 16;

/**
 * Follow `var()` chains to a literal value.
 *
 * Resolution prefers a value declared in the same scope and falls back to root, which mirrors how the
 * cascade actually behaves: a `.light` token referring to `--primary-50` gets the light value when
 * one exists and the root value otherwise. A `var(--x, fallback)` uses the fallback when `--x` is
 * undefined. A chain that cycles or runs too deep returns the raw value unchanged rather than
 * throwing, since an unresolvable alias is a fact about the stylesheet, not a crash.
 */
export function resolveValue(
  raw: string,
  scope: TokenScope,
  byScope: ReadonlyMap<TokenScope, ReadonlyMap<string, string>>,
  depth = 0,
): string {
  if (depth >= MAX_ALIAS_DEPTH || !raw.includes("var(")) return raw;

  const resolved = raw.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^()]*))?\)/g, (
    match,
    referenced: string,
    fallback: string | undefined,
  ) => {
    const scoped = byScope.get(scope)?.get(referenced);
    const rooted = byScope.get(ROOT_SCOPE)?.get(referenced);
    const target = scoped ?? rooted;
    if (target === undefined) return fallback?.trim() ?? match;
    return resolveValue(target, scope, byScope, depth + 1);
  });

  return resolved === raw ? raw : resolveValue(resolved, scope, byScope, depth + 1);
}

/** Parse a stylesheet into token records with aliases resolved. */
export function parseTokens(css: string): TokenRecord[] {
  const declarations = parseDeclarations(css);

  const byScope = new Map<TokenScope, Map<string, string>>();
  for (const declaration of declarations) {
    let scoped = byScope.get(declaration.scope);
    if (!scoped) {
      scoped = new Map<string, string>();
      byScope.set(declaration.scope, scoped);
    }
    scoped.set(declaration.name, declaration.value);
  }

  return declarations.map((declaration) => ({
    name: declaration.name,
    raw: declaration.value,
    resolved: resolveValue(declaration.value, declaration.scope, byScope),
    scope: declaration.scope,
    ...(declaration.comment ? { comment: declaration.comment } : {}),
  }));
}

export interface SnapshotStamp {
  readonly path: string;
  readonly takenOn: string;
  readonly designSystemName: string;
  readonly designSystemVersion?: string;
}

/** Build the snapshot written to a design system's `tokens.json`. */
export function buildSnapshot(css: string, stamp: SnapshotStamp): TokenSnapshot {
  return {
    source: { path: stamp.path, hash: contentHash(css), takenOn: stamp.takenOn },
    designSystem: {
      name: stamp.designSystemName,
      ...(stamp.designSystemVersion ? { version: stamp.designSystemVersion } : {}),
    },
    tokens: parseTokens(css),
  };
}

export interface DriftReport {
  readonly drifted: boolean;
  readonly reason?: string;
}

/**
 * Whether the stylesheet has moved since the snapshot was taken. Compares fingerprints rather than
 * token sets, so a reformatting that changes no values still reports as drift — a snapshot claiming
 * to reflect a file it does not reflect is worth surfacing regardless of whether the values moved.
 */
export function detectSnapshotDrift(snapshot: TokenSnapshot, currentCss: string): DriftReport {
  const current = contentHash(currentCss);
  if (current === snapshot.source.hash) return { drifted: false };
  return {
    drifted: true,
    reason:
      `Token source has changed since the snapshot was taken on ${snapshot.source.takenOn} ` +
      `(recorded ${snapshot.source.hash}, now ${current}). Refresh the snapshot.`,
  };
}

/**
 * Canonical form for comparing two CSS values.
 *
 * Lowercased and stripped of all whitespace, so `#B8014C` matches `#b8014c` and
 * `rgba(0, 0, 0, 0.72)` matches `rgba(0,0,0,0.72)`. Both sides of any comparison must use this — an
 * index built one way and a lookup done another silently never matches, which reads as "no findings"
 * rather than as a bug.
 */
export function normalizeTokenValue(value: string): string {
  return value.replace(/\s+/g, "").toLowerCase();
}

/**
 * Index resolved values to the tokens holding them, for the adherence check's value-to-token lookup.
 * Several tokens can share a value, so entries are lists, ordered as the stylesheet declares them.
 */
export function indexByResolvedValue(
  tokens: readonly TokenRecord[],
  scope: TokenScope = ROOT_SCOPE,
): Map<string, TokenRecord[]> {
  const index = new Map<string, TokenRecord[]>();
  for (const token of tokens) {
    if (token.scope !== scope) continue;
    const key = normalizeTokenValue(token.resolved);
    const existing = index.get(key);
    if (existing) existing.push(token);
    else index.set(key, [token]);
  }
  return index;
}

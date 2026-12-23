import { execFileSync } from "node:child_process";
import { tokensOf } from "../utils/claude-transcripts.js";
import { contextSizeOf } from "../utils/token-counts.js";

/**
 * The context governor's status line: the governor's main surface (operator decision 2026-10-19).
 * The host renders it under the prompt after every assistant message, so it costs no model tokens:
 *
 *   ctx 142k / 1M · 14% · cap 300k 47% · Opus 5.5 · 5h 34% · personal/main
 *
 * The context is taken the way the budget sensor takes it (input plus cache read plus cache
 * creation of the latest message), so the line and the warning agree. Context and the five-hour
 * limit are coloured by share: green, yellow from 50%, red from 80% (the context's share of the
 * soft cap, not of the window, since the cap is the figure the governor works to).
 *
 * The host contract is Claude Code's statusLine command: the session as JSON on stdin, the first
 * printed line shown. Whatever the input, the result is one line; input that will not parse gives
 * `ctx ?`, never an error.
 */

export interface StatusLineOptions {
  /** The soft cap in tokens. */
  cap: number;
  /** The branch shown for a directory; the entry passes the git lookup, tests a fixed value. */
  branchOf?: (dir: string) => string;
  /** ANSI colour; the entry turns it off under NO_COLOR. */
  color?: boolean;
}

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : null;

const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Tokens as the line shows them: 142k, 1M, 1.5M. */
export function tokensLabel(tokens: number): string {
  return tokens >= 1_000_000 ? `${+(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}k`;
}

/** The current branch of a directory's repository, or the empty string; never slower than half a second. */
export function currentBranch(dir: string): string {
  try {
    return execFileSync("git", ["-C", dir, "branch", "--show-current"], {
      encoding: "utf-8",
      timeout: 500,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/** The status line for the host's stdin JSON. */
export function statusLineOf(raw: string, options: StatusLineOptions): string {
  const color = options.color ?? true;
  const dim = (s: string): string => (color ? `\x1b[2m${s}\x1b[0m` : s);
  const paint = (s: string, pct: number): string =>
    color ? `\x1b[${pct >= 80 ? 31 : pct >= 50 ? 33 : 32}m${s}\x1b[0m` : s;

  let input: Json | null;
  try {
    input = asObject(JSON.parse(raw));
  } catch {
    input = null;
  }
  if (input === null) return "ctx ?";

  const window = asObject(input.context_window) ?? {};
  const usage = asObject(window.current_usage);
  const size = asNumber(window.context_window_size) ?? 0;

  const parts: string[] = [];
  if (usage === null) {
    parts.push(dim("ctx —"));
  } else {
    const used = contextSizeOf(tokensOf(usage));
    const capPct = Math.round((used / options.cap) * 100);
    parts.push(paint(`ctx ${tokensLabel(used)}`, capPct) + (size > 0 ? dim(` / ${tokensLabel(size)}`) : ""));
    if (size > 0) parts.push(`${Math.round((used / size) * 100)}%`);
    parts.push(dim(`cap ${tokensLabel(options.cap)} `) + paint(`${capPct}%`, capPct));
  }

  const model = asObject(input.model)?.display_name;
  if (typeof model === "string" && model !== "") parts.push(model);

  const fiveHour = asNumber(asObject(asObject(input.rate_limits)?.five_hour)?.used_percentage);
  if (fiveHour !== null) parts.push(dim("5h ") + paint(`${Math.round(fiveHour)}%`, fiveHour));

  const workspace = asObject(input.workspace);
  const dir = [workspace?.current_dir, input.cwd].find((value): value is string => typeof value === "string" && value !== "");
  const branch = dir === undefined ? "" : (options.branchOf ?? currentBranch)(dir);
  if (branch !== "") parts.push(dim(branch));

  return parts.join(dim(" · ")).replace(/[\r\n]+/g, " ");
}

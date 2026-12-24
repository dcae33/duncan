/**
 * A UserPromptSubmit hook that puts the graph's facts in front of the model. No shipped hook calls it: find/message.ts answers messages.
 *
 * Two properties are the whole of this module, and everything else is in service of them.
 *
 * **It can never break a prompt.** This runs on every turn, so an uncaught exception here is not a
 * bug in a feature, it is a bug in every conversation. A missing index, a locked or corrupted
 * database, malformed stdin, a schema from a future version, anything at all: the answer is valid
 * empty output, exit zero, silence. Nothing is logged to stderr either, because a hook that prints a
 * warning on every prompt is its own kind of failure. The reference implementation this pattern came
 * from has no error handling at all; that is the part deliberately not copied.
 *
 * **Identical questions produce identical bytes.** Injected context sits in the prompt-cache prefix,
 * and any per-turn variance there invalidates the cache for everything after it. So there is no
 * timestamp, no elapsed time, no fact count that could tie-break differently, and the rendering is
 * the same function the query command uses rather than a second one that would drift from it.
 *
 * The index is opened read-only. The hook must not create a database on a machine that has never
 * derived one, and it must not take a write lock on a file another process may be rebuilding.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { GRAPH_DB_PATH } from "./store.js";
import {
  queryGraph,
  renderFacts,
  DEFAULT_HOPS,
  SEEDS_SHOWN,
  TOPIC_LINES_SHOWN,
  type RankedFacts,
} from "./query.js";

/** The event this hook answers, as the harness names it. */
export const HOOK_EVENT = "UserPromptSubmit";

/**
 * How many facts a prompt is worth.
 *
 * Lower than the query command's top-k on purpose. The command is read on demand by someone who
 * asked for it; this runs on every prompt whether or not it was wanted, and its cost is paid in the
 * operator's tokens each time. Ten facts is a dozen lines: enough to answer a lookup-shaped question,
 * small enough that a prompt which happened to name an entity is not taxed for it.
 */
export const HOOK_TOP_K = 10;

/**
 * How many seeds the injected context names before it starts counting instead.
 *
 * The bound the hook measured, now the renderer's own — re-exported under the name the hook published
 * so a reader of this module still finds it here. It stopped being hook-specific when the command
 * adopted the same form: one renderer bounds the seeds line for both, so the two outputs cannot drift
 * apart the way they had.
 */
export const HOOK_SEEDS_SHOWN = SEEDS_SHOWN;

/**
 * Ceiling on the injected context, in bytes, chosen from measurement rather than instinct.
 *
 * Measured against the parent's real index at ten facts and two hops. The largest ordinary answer —
 * two seeds, ten facts, one of them carrying a 280-character revert reason — rendered at 2,432 bytes,
 * so 3,000 leaves it whole with room to spare. The stress case that prompted this bound rendered at
 * 8,434 bytes for 107 seeds, of which 6,590 were the seeds line alone; a second ambiguous question
 * reached 10,069. Bounding to 3,000 cuts those by roughly two thirds and costs the ordinary answers
 * nothing, which is the trade this ceiling exists to make.
 *
 * Bytes rather than counts, because bytes are what the prompt pays for: ten facts about paths this
 * repo actually has are not the same size as ten facts about short ones.
 */
export const HOOK_CONTEXT_LIMIT = 3000;

/** The harness's stdin payload. Everything is optional because malformed input is a supported case. */
interface HookInput {
  prompt?: unknown;
}

/**
 * Valid output carrying nothing.
 *
 * Emitted for a no-match and for every failure, identically — the model and the operator are told
 * the same thing by silence in both cases, which is that the graph had nothing to add.
 */
export function emptyOutput(): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: HOOK_EVENT, additionalContext: "" },
  });
}

/** Valid output carrying facts. */
function contextOutput(context: string): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: HOOK_EVENT, additionalContext: context },
  });
}

export interface HookOptions {
  /** Repo root. The index is found under it at the canonical path. */
  readonly rootDir?: string;
  /** Explicit index path, for tests and unusual layouts. */
  readonly dbPath?: string;
  readonly hops?: number;
  readonly topK?: number;
}

/**
 * Answer one prompt.
 *
 * Returns the string to write to stdout. It never throws and never writes anywhere itself, so the
 * entry script is a wrapper with nothing to get wrong and the whole behaviour is testable by calling
 * a function with a string.
 */
export function runHook(input: string, options: HookOptions = {}): string {
  try {
    const prompt = readPrompt(input);
    if (prompt === null) return emptyOutput();

    const dbPath = options.dbPath ?? join(options.rootDir ?? ".", GRAPH_DB_PATH);
    if (!existsSync(dbPath)) return emptyOutput();

    // Read-only: a hook that creates the index it failed to find would write a file on a machine
    // that never asked for one, and would do it on every prompt.
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const answer = queryGraph(db, prompt, {
        hops: options.hops ?? DEFAULT_HOPS,
        topK: options.topK ?? HOOK_TOP_K,
      });
      // A matched topic is worth injecting on its own: its line is the answer, facts or no facts.
      if (!answer.matched || (answer.facts.length === 0 && answer.topics === undefined)) return emptyOutput();

      const context = boundContext(answer);
      return context === null ? emptyOutput() : contextOutput(context);
    } finally {
      db.close();
    }
  } catch {
    // Every failure lands here and looks like a prompt the graph had nothing for. That is the
    // contract: this hook is allowed to be useless and is never allowed to be in the way.
    return emptyOutput();
  }
}

/**
 * The injected context, bounded, or null when even one fact will not fit.
 *
 * Facts before seeds. The facts are the answer; the seeds are the account of how the answer was
 * found, and an account is worth a few lines rather than a few thousand. So the seeds line names a
 * handful and counts the rest, and only after that does anything start dropping facts.
 *
 * Trimming is display only. The walk and the ranking saw every seed the question named, so the facts
 * are exactly the ones a full render would have led with — what is bounded is what gets printed, not
 * what gets considered.
 *
 * Whatever is withheld is stated. The renderer's own count line already reads "N of M facts", so a
 * budget trim shows up there honestly, and the extra line below says the budget rather than the
 * ranker did it. A truncated injection that read as a complete one would be worse than no injection.
 *
 * Topic lines are inside the bound, not on top of it. They lead the rendering, so every fact
 * withheld to fit makes room for them, and while a topic line is shown the floor is no facts at all:
 * the topic's line alone still answers, where a header alone would not. When even that will not fit,
 * the topic lines go one at a time, and with none left the floor is one fact again, as it is for a
 * prompt that named no topic.
 */
function boundContext(answer: RankedFacts): string | null {
  for (let shown = Math.min(answer.topics?.length ?? 0, TOPIC_LINES_SHOWN); shown >= 0; shown--) {
    const { topics, ...rest } = answer;
    const candidate: RankedFacts = shown === 0 ? rest : { ...rest, topics: (topics ?? []).slice(0, shown) };
    const floor = shown === 0 ? 1 : 0;
    for (let kept = answer.facts.length; kept >= floor; kept--) {
      const text = compose(candidate, kept);
      if (Buffer.byteLength(text, "utf8") <= HOOK_CONTEXT_LIMIT) return text;
    }
  }

  // Nothing fits: a prompt long enough to blow the budget on its own echo, most likely. Injecting a
  // header with no facts under it would spend tokens to say nothing.
  return null;
}

/**
 * One candidate rendering, at a given number of facts.
 *
 * Built by handing the shared renderer a smaller answer rather than by rewriting its output, so the
 * command and the hook keep rendering a fact the same way. The seeds line is bounded by the renderer
 * itself, so the one addition the hook still makes is the statement of the facts it withheld, and it
 * is appended to what the renderer produced.
 */
function compose(answer: RankedFacts, keptFacts: number): string {
  const lines = renderFacts({
    ...answer,
    facts: answer.facts.slice(0, keptFacts),
  }).split("\n");

  const withheldFacts = answer.facts.length - keptFacts;
  if (withheldFacts > 0) {
    lines.push("", `${withheldFacts} further ranked facts withheld to fit the injection budget.`);
  }

  return lines.join("\n");
}

/** The prompt text, or null when stdin was not a JSON object carrying one. */
function readPrompt(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const prompt = (parsed as HookInput).prompt;
  if (typeof prompt !== "string" || prompt.trim().length === 0) return null;
  return prompt;
}

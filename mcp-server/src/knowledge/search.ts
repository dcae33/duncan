import { reachOf, toldConnections } from "./connections.js";
import { readdir } from "node:fs/promises";
import { projectExists, repoRelative, type KnowledgeRoots, type LoadedPage } from "./layout.js";
import { PlaceFault, hasPages, pagesOf, readPlaces, type Places } from "./place.js";
import { oldestVerified } from "./page.js";
import { movedSentences } from "./drift.js";
import { STOP_WORDS, stem, tokens } from "./words.js";
import { ProjectConflictError, foldersToWalk } from "../workspaces/resolve.js";

/**
 * Ranked text and alias search over knowledge pages, with no model.
 *
 * It is the first step of every steward ask and the console's search box, so it is a library
 * function with the CLI as a thin caller. Ranking is tiered: an alias or title phrase found in the
 * question outranks words shared with the topic, title or aliases, which outrank words shared with
 * the page's statements and its Where in code bullets. Where in code counts for ranking only (a
 * question naming a symbol finds its page) and is never returned as a line. The name of a connected
 * project counts for ranking like the words of a statement, its words on how do not, and only the
 * connections that may be told take part in any of it (connections.ts). Ties break on project
 * then topic, so the same query over the same tree always prints the same bytes.
 *
 * The whole result, as printed, is held to a character budget because it lands in the asking
 * agent's context. When it does not fit, this is left out, in this order, until it does:
 *   1. every connection but the first two of the top hit, from the last (lowest hit first);
 *   2. the lines of the other hits (lowest hit first);
 *   3. the other hits, lowest first;
 *   4. the two connections of the top hit, from the last;
 *   5. the lines of the top hit.
 * The top hit is always kept with its page path, the pointer to read; only a query or project list
 * longer than the budget on its own can leave that floor over it.
 */

export const DEFAULT_SEARCH_LIMIT = 3;
export const DEFAULT_SEARCH_BUDGET = 1500;
const MAX_LINES = 3;
/** The connections of the top hit that outlast the lines and pages of the other hits. */
const LASTING_CONNECTIONS = 2;

type LineSection = "Current truth" | "Common confusions";

export interface SearchLine {
  section: LineSection;
  text: string;
}

export interface SearchHit {
  project: string;
  /** The workspace holding the project. Workspace mode only. */
  workspace?: string;
  topic: string;
  title: string;
  /** Repo-relative page path. */
  page: string;
  /** The oldest verified date across the page's stamps, or "unverified". */
  verified: string;
  score: number;
  lines: SearchLine[];
  /** For a project with shared pages alone: where the page stands. */
  shared?: true;
  own?: true;
  /** Of a shared page whose code has moved on, or may have. */
  moved?: string;
  /** The projects the page names its topic as connected to; absent when there is none to tell. */
  connects?: { project: string; how: string }[];
}

export interface SearchResult {
  query: string;
  projects: string[];
  hits: SearchHit[];
  truncated: boolean;
  /** Said where the shared part of a project is not here or cannot be told; absent else. */
  notes?: string[];
}

export interface SearchOptions {
  query: string;
  /** Absent searches every project with a knowledge/ directory. */
  project?: string;
  limit?: number;
  budget?: number;
}

/** The words that carry meaning: three letters or more, not a stop word, folded to the form they share. */
function meaningful(text: string): Set<string> {
  return new Set(tokens(text).filter((token) => token.length >= 3 && !STOP_WORDS.has(token)).map(stem));
}

function containsPhrase(haystack: string[], phrase: string[]): boolean {
  if (phrase.length === 0 || phrase.length > haystack.length) return false;
  for (let at = 0; at + phrase.length <= haystack.length; at += 1) {
    if (phrase.every((token, offset) => haystack[at + offset] === token)) return true;
  }
  return false;
}

function overlap(words: Set<string>, query: Set<string>): number {
  let count = 0;
  for (const word of query) if (words.has(word)) count += 1;
  return count;
}

interface Scored {
  score: number;
  lines: SearchLine[];
}

function scorePage(loaded: LoadedPage, queryTokens: string[], queryWords: Set<string>, connected: readonly string[]): Scored {
  const { page } = loaded;
  const phraseTokens = queryTokens.map(stem);
  const phrases = [page.title, ...page.aliases]
    .map((phrase) => tokens(phrase).map(stem))
    .filter((phrase) => phrase.length > 0);
  const phraseHits = new Set(phrases.filter((phrase) => containsPhrase(phraseTokens, phrase)).map((phrase) => phrase.join(" "))).size;

  const nameWords = meaningful([page.topic.split("-").join(" "), page.title, ...page.aliases].join(" "));
  const nameHits = overlap(nameWords, queryWords);

  const statements: SearchLine[] = [
    ...page.currentTruth.map((text) => ({ section: "Current truth" as const, text })),
    ...page.commonConfusions.map((text) => ({ section: "Common confusions" as const, text })),
  ];
  const statementWords = new Set<string>();
  for (const word of meaningful([...page.whereInCode, ...connected].join(" "))) if (queryWords.has(word)) statementWords.add(word);
  const ranked = statements
    .map((line, order) => {
      const words = meaningful(line.text);
      for (const word of words) if (queryWords.has(word)) statementWords.add(word);
      return { line, order, hits: overlap(words, queryWords) };
    })
    .filter((entry) => entry.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.order - b.order);

  const score = phraseHits * 10_000 + Math.min(nameHits, 99) * 100 + Math.min(statementWords.size, 99);
  // A page found by its name alone still answers with its headline fact.
  const lines = ranked.length > 0 ? ranked.slice(0, MAX_LINES).map((entry) => entry.line) : statements.slice(0, 1);
  return { score, lines };
}

async function pagedProjects(projectsDir: string): Promise<string[]> {
  const entries = await readdir(projectsDir, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) if (entry.isDirectory() && (await hasPages(projectsDir, entry.name))) found.push(entry.name);
  return found.sort();
}

/** Locale-free ordering, so the output never depends on the machine's collation. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The printed size of a result, measured with the longer flag value so the flag itself never tips it over. */
const size = (query: string, projects: string[], hits: SearchHit[], notes: string[]): number =>
  JSON.stringify({ query, projects, hits, truncated: false, ...(notes.length === 0 ? {} : { notes }) } satisfies SearchResult).length;

/** Take the hit's last connection, unless it is down to the number to keep. */
function dropConnection(hit: SearchHit, keep: number): boolean {
  if (hit.connects === undefined || hit.connects.length <= keep) return false;
  hit.connects.pop();
  if (hit.connects.length === 0) delete hit.connects;
  return true;
}

/** Cut hits to the budget, in the order given at the top of this file. */
function fitBudget(query: string, projects: string[], hits: SearchHit[], budget: number, notes: string[]): { hits: SearchHit[]; truncated: boolean } {
  const kept: SearchHit[] = hits.map((hit) => ({ ...hit, lines: [...hit.lines], ...(hit.connects === undefined ? {} : { connects: [...hit.connects] }) }));
  let truncated = false;
  const cut = (step: () => boolean): void => {
    while (size(query, projects, kept, notes) > budget && step()) truncated = true;
  };
  cut(() => {
    for (let at = kept.length - 1; at >= 0; at -= 1) {
      if (dropConnection(kept[at], at === 0 ? LASTING_CONNECTIONS : 0)) return true;
    }
    return false;
  });
  cut(() => {
    for (let at = kept.length - 1; at >= 1; at -= 1) {
      if (kept[at].lines.length > 0) return kept[at].lines.pop() !== undefined;
    }
    return false;
  });
  cut(() => kept.length > 1 && kept.pop() !== undefined);
  cut(() => kept[0] !== undefined && dropConnection(kept[0], 0));
  cut(() => kept[0]?.lines.pop() !== undefined);
  return { hits: kept, truncated };
}

function positiveInteger(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${field}: expected a positive whole number`);
  }
  return value;
}

export async function searchKnowledge(roots: KnowledgeRoots, options: SearchOptions): Promise<SearchResult> {
  const query = typeof options.query === "string" ? options.query : "";
  if (query.trim() === "") throw new Error("Missing required: query");
  const limit = positiveInteger(options.limit, DEFAULT_SEARCH_LIMIT, "limit");
  const budget = positiveInteger(options.budget, DEFAULT_SEARCH_BUDGET, "budget");

  // Where each project's knowledge is read from. With no project every folder to walk is searched:
  // every workspace in workspace mode (a name two hold is a conflict, never merged), the one projects
  // folder otherwise. A named project is read from the folder the caller pointed at.
  const folderOf = new Map<string, { projectsDir: string; workspace?: string }>();
  if (options.project === undefined) {
    for (const folder of foldersToWalk(roots.projectsDir, roots.workspaces)) {
      for (const name of await pagedProjects(folder.projectsDir)) {
        const existing = folderOf.get(name);
        if (existing) throw new ProjectConflictError(name, [existing.workspace ?? "main", folder.workspace ?? "main"]);
        folderOf.set(name, folder);
      }
    }
  } else if (await projectExists(roots.projectsDir, options.project)) {
    // An unknown project, a path-like name included, is searched as nothing rather than read from.
    const workspace = roots.workspaces?.find((candidate) => candidate.projectsDir === roots.projectsDir)?.name;
    folderOf.set(options.project, { projectsDir: roots.projectsDir, ...(workspace === undefined ? {} : { workspace }) });
  }
  const projects = [...folderOf.keys()].sort(byCodeUnit);
  const queryTokens = tokens(query);
  const queryWords = meaningful(query);
  const reach = reachOf(roots.projectsDir, roots.workspaces);

  const found: SearchHit[] = [];
  const notes: string[] = [];
  for (const project of projects) {
    const folder = folderOf.get(project) as { projectsDir: string; workspace?: string };
    let places: Places;
    try {
      places = await readPlaces({ ...roots, projectsDir: folder.projectsDir }, project);
    } catch (error) {
      // Asked about one project the fault is the answer; over all of them it is said, and that project is left out whole.
      if (options.project !== undefined || !(error instanceof PlaceFault)) throw error;
      notes.push(error.message);
      continue;
    }
    if (places.note !== undefined) notes.push(places.note);
    for (const loaded of pagesOf(places)) {
      // A shared page may name no connected project.
      const connects = loaded.place === "shared" ? [] : toldConnections(reach, folder.projectsDir, loaded.page.connects);
      const { score, lines } = scorePage(loaded, queryTokens, queryWords, connects.map((connection) => connection.project));
      if (score === 0) continue;
      found.push({
        project,
        ...(folder.workspace === undefined ? {} : { workspace: folder.workspace }),
        topic: loaded.stem,
        title: loaded.page.title,
        page: repoRelative(roots, loaded.file),
        verified: oldestVerified(loaded.page) ?? "unverified",
        score,
        lines,
        ...(loaded.place === undefined ? {} : loaded.place === "shared" ? { shared: true as const } : { own: true as const }),
        ...(connects.length === 0 ? {} : { connects }),
      });
    }
  }
  found.sort((a, b) => b.score - a.score || byCodeUnit(a.project, b.project) || byCodeUnit(a.topic, b.topic));
  // Reckoned for the shared pages given alone, after the order is settled; the budget counts what is said.
  const given = found.slice(0, limit);
  for (const project of new Set(given.filter((hit) => hit.shared).map((hit) => hit.project))) {
    const ofProject = given.filter((hit) => hit.shared && hit.project === project);
    const { projectsDir } = folderOf.get(project) as { projectsDir: string };
    const sentences = await movedSentences({ ...roots, projectsDir }, project, new Set(ofProject.map(({ topic }) => topic)));
    for (const hit of ofProject) if (sentences.has(hit.topic)) hit.moved = sentences.get(hit.topic);
  }
  const { hits, truncated } = fitBudget(query, projects, given, budget, notes);
  return { query, projects, hits, truncated, ...(notes.length === 0 ? {} : { notes }) };
}

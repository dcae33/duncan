import { posix } from "node:path";
import { splitFrontmatter } from "../self-improving/frontmatter.js";

/**
 * The knowledge page and index formats, parsed.
 *
 * A page is YAML frontmatter (topic, title, aliases, sources per repository, a verification stamp
 * per repository) and a body of five level-two sections. The index is a one-screen INDEX.md whose
 * Topics bullets are the only part a tool reads. See docs/guides/knowledge-base.md for the format.
 *
 * Parsing never throws on bad input. It returns what it could read plus a list of named problems,
 * each already carrying the validate rule it becomes, so a malformed page costs that page's report
 * and never the scan of its neighbours.
 */

export const PAGE_SECTIONS = ["Current truth", "Where in code", "Why", "Common confusions", "Changes"] as const;
export type PageSection = (typeof PAGE_SECTIONS)[number];

/** The validate rules a knowledge base can break, one name per kind of problem. */
export const KNOWLEDGE_RULES = {
  frontmatterInvalid: "knowledge-frontmatter-invalid",
  sectionMissing: "knowledge-section-missing",
  indexMissing: "knowledge-index-missing",
  indexEntryWithoutPage: "knowledge-index-entry-without-page",
  pageNotIndexed: "knowledge-page-not-indexed",
  sourceMissing: "knowledge-source-missing",
  repositoryMissing: "knowledge-repository-missing",
  stampInvalid: "knowledge-stamp-invalid",
} as const;
export type KnowledgeRule = (typeof KNOWLEDGE_RULES)[keyof typeof KNOWLEDGE_RULES];

export interface KnowledgeProblem {
  rule: KnowledgeRule;
  /** What is wrong in the file: a field, a heading, a repository key. */
  identifier: string;
  message: string;
}

export interface VerificationStamp {
  /** YYYY-MM-DD. */
  date: string;
  /** A 7 to 40 character hex sha. */
  commit: string;
}

export interface WhyLink {
  text: string;
  target: string;
}

export interface ChangeEntry {
  /** The entry's leading YYYY-MM-DD, or null when it has none. */
  date: string | null;
  text: string;
}

export interface KnowledgePage {
  /** The frontmatter topic, or the file stem when the frontmatter cannot give one. */
  topic: string;
  title: string;
  aliases: string[];
  /** Repository key to repository-relative paths; a trailing slash marks a directory. */
  sources: Record<string, string[]>;
  /** Repository key to its stamp; only well-formed stamps are kept. */
  verified: Record<string, VerificationStamp>;
  /** The section headings the body carries, in body order. */
  sections: PageSection[];
  currentTruth: string[];
  whereInCode: string[];
  why: WhyLink[];
  commonConfusions: string[];
  changes: ChangeEntry[];
}

export interface ParsedPage {
  page: KnowledgePage;
  problems: KnowledgeProblem[];
}

export interface IndexEntry {
  /** The link target's stem: the topic the bullet points at. */
  topic: string;
  /** The link text. */
  title: string;
  /** The link target as written. */
  target: string;
  /** The topic's one-line answer. */
  answer: string;
}

export interface KnowledgeIndex {
  title: string | null;
  entries: IndexEntry[];
}

const STAMP_DATE = /^\d{4}-\d{2}-\d{2}$/;
const STAMP_COMMIT = /^[0-9a-f]{7,40}$/;
const CHANGE_DATE = /^(\d{4}-\d{2}-\d{2})\b[\s:,;.–—-]*(.*)$/;
const LEVEL_TWO = /^##\s+(.+?)\s*#*\s*$/;
const LEVEL_ONE = /^#\s+(.+?)\s*#*\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const INDEX_BULLET = /^[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?:[-–—:]\s*(.*))?$/;

function isRealDate(value: string): boolean {
  if (!STAMP_DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * A source path in the one form every consumer compares: posix-normalised, no leading ./, a trailing
 * slash kept for a directory. A path that names nothing inside the repository (empty, the repository
 * root itself, absolute, or outside it) comes back as the reason it is refused.
 */
function normaliseSource(path: string): { path: string } | { reason: string } {
  if (path === "") return { reason: "is empty" };
  if (posix.isAbsolute(path)) return { reason: "is absolute, not repository-relative" };
  const normal = posix.normalize(path).replace(/^(\.\/)+/, "");
  const bare = normal.replace(/\/+$/, "");
  if (bare === "" || bare === ".") return { reason: "names the repository root, not a path in it" };
  if (bare === ".." || bare.startsWith("../")) return { reason: "is not a path inside the repository" };
  return { path: normal };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A file saved with Windows or old Mac line endings reads like one saved with \n, so no bullet is lost to a stray \r. */
function unixLines(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

/** Lines of a body with HTML comments removed, so a scaffold's guidance comments are never content. */
function uncommentedLines(body: string): string[] {
  return body.replace(/<!--[\s\S]*?-->/g, "").split("\n");
}

/**
 * The body split into its level-two sections, fenced code ignored. Text before the first level-two
 * heading (a title line) belongs to no section.
 */
function splitSections(body: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] | null = null;
  let fenced = false;
  for (const line of uncommentedLines(body)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : LEVEL_TWO.exec(line);
    if (heading) {
      current = [];
      if (!sections.has(heading[1])) sections.set(heading[1], current);
      continue;
    }
    current?.push(line);
  }
  return sections;
}

/**
 * The bullet statements of a section, one per bullet. Indented text that is not a bullet continues
 * the bullet above it; a nested bullet is a statement of its own.
 */
export function bulletStatements(lines: string[]): string[] {
  const statements: string[] = [];
  let open = false;
  for (const line of lines) {
    const bullet = BULLET.exec(line);
    if (bullet) {
      statements.push(bullet[2].trim());
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      statements[statements.length - 1] = `${statements[statements.length - 1]} ${line.trim()}`;
    } else {
      open = false;
    }
  }
  return statements.filter((statement) => statement !== "");
}

function stringList(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  return value.map((item) => item.trim()).filter((item) => item !== "");
}

interface FrontmatterRead {
  topic: string | null;
  title: string | null;
  aliases: string[];
  sources: Record<string, string[]>;
  verified: Record<string, VerificationStamp>;
}

function readFrontmatter(content: string, stem: string, problems: KnowledgeProblem[]): { fields: FrontmatterRead; body: string } {
  const fields: FrontmatterRead = { topic: null, title: null, aliases: [], sources: {}, verified: {} };
  const invalid = (identifier: string, message: string): void => {
    problems.push({ rule: KNOWLEDGE_RULES.frontmatterInvalid, identifier, message });
  };

  let raw: Record<string, unknown>;
  let body: string;
  try {
    const split = splitFrontmatter(content);
    body = split.body;
    if (!content.startsWith("---") || body === content) {
      invalid("frontmatter", "The page has no YAML frontmatter block.");
      return { fields, body: content };
    }
    if (!isRecord(split.frontmatter)) {
      invalid("frontmatter", "The frontmatter is not a mapping of fields.");
      return { fields, body };
    }
    raw = split.frontmatter;
  } catch (error) {
    invalid("frontmatter", `The frontmatter does not parse as YAML: ${(error as Error).message.split("\n")[0]}`);
    return { fields, body: content.replace(/^---[\s\S]*?\n---\n?/, "") };
  }

  if (typeof raw.topic !== "string" || raw.topic.trim() === "") {
    invalid("topic", "The frontmatter has no topic.");
  } else if (raw.topic !== stem) {
    invalid("topic", `The topic "${raw.topic}" does not match the file name "${stem}.md".`);
  } else {
    fields.topic = raw.topic;
  }

  if (typeof raw.title !== "string" || raw.title.trim() === "") {
    invalid("title", "The frontmatter has no title.");
  } else {
    fields.title = raw.title.trim();
  }

  const aliases = stringList(raw.aliases);
  if (aliases === null) invalid("aliases", "aliases must be a list of strings.");
  else fields.aliases = aliases;

  if (raw.sources !== undefined && raw.sources !== null) {
    if (!isRecord(raw.sources)) {
      invalid("sources", "sources must map each repository key to a list of paths.");
    } else {
      for (const [repository, value] of Object.entries(raw.sources)) {
        if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
          invalid(`sources.${repository}`, `sources.${repository} must be a list of paths.`);
          continue;
        }
        const paths: string[] = [];
        for (const item of value as string[]) {
          const source = normaliseSource(item.trim());
          if ("reason" in source) invalid(`sources.${repository}`, `The source "${item}" ${source.reason}.`);
          else if (!paths.includes(source.path)) paths.push(source.path);
        }
        fields.sources[repository] = paths;
      }
    }
  }

  readStamps(raw.verified, fields, problems);
  return { fields, body };
}

function readStamps(value: unknown, fields: FrontmatterRead, problems: KnowledgeProblem[]): void {
  const stampInvalid = (identifier: string, message: string): void => {
    problems.push({ rule: KNOWLEDGE_RULES.stampInvalid, identifier, message });
  };
  const stamps: Record<string, unknown> = {};
  if (value !== undefined && value !== null) {
    if (isRecord(value)) Object.assign(stamps, value);
    else stampInvalid("verified", "verified must map each repository key to a date and a commit.");
  }

  for (const repository of Object.keys(fields.sources)) {
    if (!(repository in stamps)) {
      stampInvalid(repository, `The source repository "${repository}" has no verification stamp.`);
    }
  }
  for (const [repository, stamp] of Object.entries(stamps)) {
    if (!(repository in fields.sources)) {
      stampInvalid(repository, `The stamp for "${repository}" names a repository the page lists no sources in.`);
      continue;
    }
    if (!isRecord(stamp)) {
      stampInvalid(repository, `The stamp for "${repository}" must carry a date and a commit.`);
      continue;
    }
    const { date, commit } = stamp;
    const dateOk = typeof date === "string" && isRealDate(date);
    // An all-digit sha reads as a YAML number, so a number here means the value needs quoting.
    const commitOk = typeof commit === "string" && STAMP_COMMIT.test(commit);
    if (!dateOk) stampInvalid(repository, `The stamp date for "${repository}" is not a YYYY-MM-DD date.`);
    if (!commitOk) {
      stampInvalid(
        repository,
        typeof commit === "number"
          ? `The stamp commit for "${repository}" reads as a number; quote the sha.`
          : `The stamp commit for "${repository}" is not a 7 to 40 character hex sha.`,
      );
    }
    if (dateOk && commitOk) fields.verified[repository] = { date: date as string, commit: commit as string };
  }
}

/** Parse a page. `stem` is the file name without .md, which the topic must equal. */
export function parsePage(content: string, stem: string): ParsedPage {
  const problems: KnowledgeProblem[] = [];
  const { fields, body } = readFrontmatter(unixLines(content), stem, problems);
  const sections = splitSections(body);

  for (const heading of PAGE_SECTIONS) {
    if (!sections.has(heading)) {
      problems.push({
        rule: KNOWLEDGE_RULES.sectionMissing,
        identifier: heading,
        message: `The page has no "## ${heading}" section.`,
      });
    }
  }

  const lines = (heading: PageSection): string[] => sections.get(heading) ?? [];
  const why = [...lines("Why").join("\n").matchAll(LINK)].map((match) => ({ text: match[1], target: match[2] }));
  const changes = bulletStatements(lines("Changes")).map((statement) => {
    const dated = CHANGE_DATE.exec(statement);
    return dated ? { date: dated[1], text: dated[2].trim() } : { date: null, text: statement };
  });

  return {
    page: {
      topic: fields.topic ?? stem,
      title: fields.title ?? stem,
      aliases: fields.aliases,
      sources: fields.sources,
      verified: fields.verified,
      sections: [...sections.keys()].filter((heading): heading is PageSection =>
        (PAGE_SECTIONS as readonly string[]).includes(heading),
      ),
      currentTruth: bulletStatements(lines("Current truth")),
      whereInCode: bulletStatements(lines("Where in code")),
      why,
      commonConfusions: bulletStatements(lines("Common confusions")),
      changes,
    },
    problems,
  };
}

/**
 * The lines of each level-two section of a page's body, keyed by heading, comments removed, for a
 * reader that renders the page rather than extracting its statements.
 */
export function pageSectionLines(content: string): Map<string, string[]> {
  const unix = unixLines(content);
  let body: string;
  try {
    body = splitFrontmatter(unix).body;
  } catch {
    body = unix.replace(/^---[\s\S]*?\n---\n?/, "");
  }
  return splitSections(body);
}

/** The oldest date across a page's stamps, which is how fresh the page as a whole is; null when unstamped. */
export function oldestVerified(page: KnowledgePage): string | null {
  const dates = Object.values(page.verified).map((stamp) => stamp.date).sort();
  return dates[0] ?? null;
}

/** The topic a link target names: a flat {topic}.md, with any leading ./ dropped. */
function topicOf(target: string): string {
  const flat = target.replace(/^\.\//, "").split("#")[0];
  return flat.endsWith(".md") ? flat.slice(0, -".md".length) : flat;
}

/** Parse an index. Only the Topics bullets are structure; everything else is for the reader. */
export function parseIndex(content: string): KnowledgeIndex {
  let title: string | null = null;
  const entries: IndexEntry[] = [];
  let inTopics = false;
  let fenced = false;
  for (const line of uncommentedLines(unixLines(content))) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const one = LEVEL_ONE.exec(line);
    if (one && title === null) {
      title = one[1];
      continue;
    }
    const two = LEVEL_TWO.exec(line);
    if (two) {
      inTopics = two[1].toLowerCase() === "topics";
      continue;
    }
    if (!inTopics) continue;
    const bullet = INDEX_BULLET.exec(line.trimEnd());
    if (bullet) {
      entries.push({ topic: topicOf(bullet[2]), title: bullet[1], target: bullet[2], answer: (bullet[3] ?? "").trim() });
    }
  }
  return { title, entries };
}

import { posix } from "node:path";
import { isAlias, parseDocument, visit } from "yaml";
import { splitFrontmatter } from "../self-improving/frontmatter.js";

/**
 * The knowledge page and index formats, parsed.
 *
 * A page is YAML frontmatter (topic, title, aliases, sources per repository, a verification stamp
 * per repository, and optionally the projects the topic is connected to) and a body of five
 * level-two sections. The index is a one-screen INDEX.md whose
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
  sharedPlace: "knowledge-shared-place",
  conflictMarker: "knowledge-conflict-marker",
  statementTwice: "knowledge-statement-twice",
  recordMissing: "knowledge-record-missing",
  twoPlaces: "knowledge-two-places",
  leftOver: "knowledge-left-over",
  pageInFolder: "knowledge-page-in-folder",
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
  /** On a shared page alone: the fingerprint of its sources, empty when the page holds no text there. */
  code?: string;
}

/** The signs of git's name for a file or folder that a fingerprint keeps of each source. */
export const FINGERPRINT_PART = 12;

const FINGERPRINT = new RegExp(`^[0-9a-f]{${FINGERPRINT_PART}}(-[0-9a-f]{${FINGERPRINT_PART}})*$`);

/** Why the code of a stamp is no fingerprint of so many sources, or undefined. */
export function fingerprintFault(code: string | undefined, sources: number): string | undefined {
  if (code === undefined) return "carries no fingerprint of its code";
  if (!FINGERPRINT.test(code)) return "holds a code that is not a fingerprint";
  const parts = code.split("-").length;
  return parts === sources ? undefined : `holds a fingerprint of ${parts} parts for ${sources} sources`;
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

export const CONNECTIONS_MAX = 50;
export const CONNECTION_HOW_MAX = 200;
/** The longest name a folder can have, and with it a project. */
export const CONNECTION_PROJECT_MAX = 255;

/** A project a page names its topic as connected to, with the place of its entry in the list, counted from 1. */
export interface Connection {
  project: string;
  how: string;
  entry: number;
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
  /** Absent when the page states none. */
  connects?: Connection[];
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
const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;
const INDEX_BULLET = /^[-*+]\s+\[([^\]]+)\]\(([^)\s]+)\)\s*(?:[-–—:]\s*(.*))?$/;

const BLANK = /\s/;
const LINE_END = /[\n\r\u2028\u2029]/;

/**
 * The text of a heading: what `^#\s+(.+?)\s*#*\s*$` captures, with as many marks as are given. Found
 * from both ends of the line, since that pattern's time grows far faster than a line of blanks.
 */
function headingText(line: string, marks: "#" | "##"): string | undefined {
  if (!line.startsWith(marks)) return undefined;
  let start = marks.length;
  while (start < line.length && BLANK.test(line[start])) start++;
  if (start === marks.length) return undefined;
  if (start === line.length) {
    // Blanks alone: the last of them that ends no line is the text, when one stands before it.
    for (let at = line.length - 1; at > marks.length; at--) if (!LINE_END.test(line[at])) return line[at];
    return undefined;
  }
  let end = line.length;
  while (BLANK.test(line[end - 1] ?? "")) end--;
  while (line[end - 1] === "#") end--;
  while (BLANK.test(line[end - 1] ?? "")) end--;
  const text = line.slice(start, Math.max(start + 1, end));
  return LINE_END.test(text) ? undefined : text;
}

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
    const heading = fenced ? undefined : headingText(line, "##");
    if (heading !== undefined) {
      current = [];
      if (!sections.has(heading)) sections.set(heading, current);
      continue;
    }
    current?.push(line);
  }
  return sections;
}

/**
 * The bullet statements of a section, one per bullet, each with the line it begins on, counted from
 * 0. Indented text that is not a bullet continues the bullet above it; a nested bullet is a
 * statement of its own.
 */
function bulletsAt(lines: string[]): { text: string; at: number }[] {
  const statements: { text: string; at: number }[] = [];
  let open = false;
  lines.forEach((line, at) => {
    const bullet = BULLET.exec(line);
    if (bullet) {
      statements.push({ text: bullet[2].trim(), at });
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      const last = statements[statements.length - 1];
      last.text = `${last.text} ${line.trim()}`;
    } else {
      open = false;
    }
  });
  return statements.filter(({ text }) => text !== "");
}

export function bulletStatements(lines: string[]): string[] {
  return bulletsAt(lines).map(({ text }) => text);
}

/** The text without its HTML comments, with every line where it was. */
export function withoutComments(content: string): string {
  const text = unixLines(content);
  let kept = "";
  let from = 0;
  // Not one pattern over the whole text: its time grows with the square of the openings nothing closes.
  for (;;) {
    const open = text.indexOf("<!--", from);
    const close = open === -1 ? -1 : text.indexOf("-->", open + 4);
    if (close === -1) return kept + text.slice(from);
    kept += text.slice(from, open) + text.slice(open, close + 3).replace(/[^\n]/g, "");
    from = close + 3;
  }
}

/** The statements under Current truth and Common confusions of a page file, each with its line in the file. */
export function statementLines(content: string): { text: string; line: number }[] {
  const sections = new Map<string, { from: number; lines: string[] }>();
  let current: string[] | null = null;
  let fenced = false;
  withoutComments(content)
    .split("\n")
    .forEach((line, at) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      const heading = fenced ? undefined : headingText(line, "##");
      if (heading !== undefined) {
        current = [];
        if (!sections.has(heading)) sections.set(heading, { from: at + 2, lines: current });
        return;
      }
      current?.push(line);
    });
  return ["Current truth", "Common confusions"].flatMap((heading) => {
    const section = sections.get(heading);
    return section === undefined ? [] : bulletsAt(section.lines).map(({ text, at }) => ({ text, line: section.from + at }));
  });
}

/** A link's text and address hold no "([", so each is read from one such place to the next and no further. */
const SOURCE_AT_END = /\((?:\[(?:[^\](]|\((?!\[))*\]\((?:[^()]|\((?!\[))*\)|[^()]*)\)\s*$/;

/** The form in which two ways of writing one statement are the same, without its source. */
export const foldedStatement = (statement: string): string => statement.replace(SOURCE_AT_END, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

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
  connects: Connection[];
}

const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/;

/** No message quotes the entry: a page does not know whether the names in it may be told. */
function readConnections(value: unknown, invalid: (identifier: string, message: string) => void): Connection[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    invalid("connects", "connects must be a list of entries, each with project and how.");
    return [];
  }
  const connections: Connection[] = [];
  value.slice(0, CONNECTIONS_MAX).forEach((item: unknown, index) => {
    const entry = index + 1;
    const wrong = (said: string): void => invalid(`connects[${entry}]`, `Connection ${entry} ${said}.`);
    if (!isRecord(item) || !Object.keys(item).every((key) => key === "project" || key === "how")) return wrong("is not an entry of project and how alone");
    const project = typeof item.project === "string" ? item.project.trim() : "";
    const how = typeof item.how === "string" ? item.how.trim() : "";
    if (project === "") return wrong("has no project");
    if ([...project].length > CONNECTION_PROJECT_MAX) return wrong(`names a project of more than ${CONNECTION_PROJECT_MAX} characters`);
    if (how === "") return wrong("has no words on how");
    if (LINE_BREAK.test(how)) return wrong("says how in more than one line");
    if ([...how].length > CONNECTION_HOW_MAX) return wrong(`says how in more than ${CONNECTION_HOW_MAX} characters`);
    connections.push({ project, how, entry });
  });
  if (value.length > CONNECTIONS_MAX) invalid("connects", `connects has more than ${CONNECTIONS_MAX} entries; only the first ${CONNECTIONS_MAX} are read.`);
  return connections;
}

const CONNECTS_FIELD = /^[ \t]*(?:\{.*?)?["']?connects["']?[ \t]*:/m;

/** The page's line of an unresolved alias, the one fault the parser gives no place for. */
function aliasLine(frontmatter: string): number | undefined {
  const document = parseDocument(frontmatter, { logLevel: "error" });
  let at: number | undefined;
  visit(document, (_key, node) => {
    if (!isAlias(node) || node.resolve(document) !== undefined) return undefined;
    at = node.range?.[0];
    return visit.BREAK;
  });
  return at === undefined ? undefined : frontmatter.slice(0, at).split("\n").length;
}

/**
 * The parser's words quote the page, so a page with connections gets the line alone. The first line
 * of the frontmatter is what follows the opening fence, so its lines are counted as the page's are.
 */
function parseFault(content: string, error: Error & { linePos?: { line: number }[] }): string {
  const frontmatter = content.slice(3, content.indexOf("\n---", 3));
  if (!CONNECTS_FIELD.test(frontmatter)) return `The frontmatter does not parse as YAML: ${error.message.split("\n")[0]}`;
  const line = error.linePos?.[0].line ?? aliasLine(frontmatter);
  return `The frontmatter does not parse as YAML${line === undefined ? "" : ` at line ${line}`}.`;
}

function readFrontmatter(content: string, stem: string, problems: KnowledgeProblem[], isShared: boolean): { fields: FrontmatterRead; body: string } {
  const fields: FrontmatterRead = { topic: null, title: null, aliases: [], sources: {}, verified: {}, connects: [] };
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
    invalid("frontmatter", parseFault(content, error as Error));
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

  readStamps(raw.verified, fields, problems, isShared);
  fields.connects = readConnections(raw.connects, invalid);
  return { fields, body };
}

function readStamps(value: unknown, fields: FrontmatterRead, problems: KnowledgeProblem[], isShared: boolean): void {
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
    const code = isShared && "code" in stamp ? { code: typeof stamp.code === "string" ? stamp.code : "" } : {};
    if (dateOk && commitOk) fields.verified[repository] = { date: date as string, commit: commit as string, ...code };
  }
}

/** Parse a page. `stem` is the file name without .md, which the topic must equal; a shared page's stamps hand on their fingerprint. */
export function parsePage(content: string, stem: string, isShared = false): ParsedPage {
  const problems: KnowledgeProblem[] = [];
  const { fields, body } = readFrontmatter(unixLines(content), stem, problems, isShared);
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
      ...(fields.connects.length === 0 ? {} : { connects: fields.connects }),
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
    const one = headingText(line, "#");
    if (one !== undefined && title === null) {
      title = one;
      continue;
    }
    const two = headingText(line, "##");
    if (two !== undefined) {
      inTopics = two.toLowerCase() === "topics";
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

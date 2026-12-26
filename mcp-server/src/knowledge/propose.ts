import { existsSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { SECRET_RULES, scanText } from "../product/scan.js";
import { QUESTION_LIMIT } from "../rules/move-group.js";
import { isSecretFileName } from "../secrets/list.js";
import { splitFrontmatter } from "../self-improving/frontmatter.js";
import { isKebabCase } from "../utils/naming.js";
import { defaultBranch, pathsMissingAt } from "./git.js";
import { connectionFindings, reachOf } from "./connections.js";
import { INDEX_FILE, isGitTopLevel, knowledgeDir, listPageTopics, projectExists, repoRelative, repositoryDir, type KnowledgeRoots } from "./layout.js";
import { PAGE_SECTIONS, bulletStatements, parseIndex, parsePage, type PageSection } from "./page.js";
import { knowledgeText, type KnowledgeInput, type ProposedFile } from "./proposed.js";
import { indexBullet, renderIndex, titleFromTopic, withBullets } from "./scaffold.js";
import { writePlain } from "../utils/plain-write.js";

/** The pages a session wrote of what it learned, checked and made into the files that one yes of the person's keeps. */

/** One statement with the place that establishes it: `repository:path`, with a symbol after a space if one names it, or a record of the project such as `decisions/2026-03-04-shop.md`. */
export interface Statement {
  says: string;
  source: string;
  /** On a page that exists: the statement it takes the place of, as it stands there. */
  replaces?: string;
}

export interface PageInput {
  topic: string;
  title?: string;
  aliases?: string[];
  /** The one line of the index. */
  answer?: string;
  facts?: Statement[];
  confusions?: Statement[];
  /** The connected projects; when given, this list takes the place of the one that stands. */
  connects?: unknown[];
  /** Statements of the page that no longer hold. */
  remove?: string[];
  /** What the page's log says of this change. */
  changed?: string;
}

export interface ProposeInput {
  project: string;
  pages: PageInput[];
  leaveOut?: string[];
  /** The first paragraph of an index that is not there yet. */
  about?: string;
}

/** Why pages cannot be proposed or kept, each reason with the page it is about. */
export class KnowledgeFault extends Error {}

const COMMIT_LENGTH = 12;
const PAGE_FIELDS = ["topic", "title", "aliases", "answer", "facts", "confusions", "remove", "changed", "connects"];
const INPUT_FIELDS = ["project", "pages", "leaveOut", "about"];

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const isLine = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && !/[\r\n]|<!--/.test(value);
const isLines = (value: unknown): value is string[] => Array.isArray(value) && value.every(isLine);
const isStatement = (value: unknown): value is Statement =>
  isFields(value) && isLine(value.says) && isLine(value.source) && (value.replaces === undefined || isLine(value.replaces)) && Object.keys(value).every((field) => ["says", "source", "replaces"].includes(field));

/** The input as the command takes it; a fault names the page and the field. */
export function readProposeInput(data: unknown): ProposeInput {
  if (!isFields(data) || typeof data.project !== "string" || !Array.isArray(data.pages) || data.pages.length === 0) throw new KnowledgeFault("Missing required: project, pages");
  const unknown = Object.keys(data).filter((field) => !INPUT_FIELDS.includes(field));
  if (unknown.length > 0) throw new KnowledgeFault(`knowledge-propose does not take ${unknown.join(", ")} (allowed: ${INPUT_FIELDS.join(", ")})`);
  if (data.leaveOut !== undefined && !isLines(data.leaveOut)) throw new KnowledgeFault("leaveOut is a list of the topics to leave out");
  if (data.about !== undefined && !isLine(data.about)) throw new KnowledgeFault("about is one paragraph on one line");
  const faults = data.pages.flatMap((page: unknown, index): string[] => {
    if (!isFields(page)) return [`page ${index + 1}: is no object`];
    const name = typeof page.topic === "string" ? page.topic : `page ${index + 1}`;
    const wrong = (isRight: boolean, said: string): string[] => (isRight ? [] : [`${name}: ${said}`]);
    const isOptional = (field: string, holds: (value: unknown) => boolean): boolean => page[field] === undefined || holds(page[field]);
    return [
      ...wrong(typeof page.topic === "string" && isKebabCase(page.topic), "the topic is a name in lower case with hyphens"),
      ...wrong(Object.keys(page).every((field) => PAGE_FIELDS.includes(field)), `takes only ${PAGE_FIELDS.join(", ")}`),
      ...["title", "answer", "changed"].flatMap((field) => wrong(isOptional(field, isLine), `${field} is one line of text`)),
      ...wrong(isOptional("connects", Array.isArray), "connects is a list of entries, each with project and how"),
      ...["aliases", "remove"].flatMap((field) => wrong(isOptional(field, isLines), `${field} is a list of lines`)),
      ...["facts", "confusions"].flatMap((field) => wrong(isOptional(field, (value) => Array.isArray(value) && value.every(isStatement)), `each of its ${field} needs says and source, each one line`)),
    ];
  });
  if (faults.length > 0) throw new KnowledgeFault(faults.join("\n"));
  return data as unknown as ProposeInput;
}

/** A place a statement rests on, once it was seen to exist. */
type Source = { kind: "code"; repository: string; path: string; symbol?: string; shown: string } | { kind: "record"; link: string; shown: string };

const isWithin = (folder: string, file: string): boolean => {
  const inside = relative(folder, file);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
};

async function sourceOf(written: string, roots: KnowledgeRoots, projectDir: string): Promise<Source | string> {
  const code = /^([^\s:]+):(\S+)(?:\s+(\S.*))?$/.exec(written);
  if (code === null) {
    const [path] = written.split("#");
    const file = resolve(projectDir, path);
    if (!isWithin(projectDir, file)) return `the source "${written}" lies outside the project's records`;
    if (!path.endsWith(".md") || !existsSync(file)) return `the source "${written}" is no record of the project; name one such as decisions/{file}.md, or code as {repository}:{path}`;
    const title = /^#\s+(.+)$/m.exec(readFileSync(file, "utf-8"))?.[1].replace(/[[\]]/g, "") ?? basename(path, ".md");
    return { kind: "record", link: `[${title}](../${written})`, shown: `[${basename(path, ".md")}](../${written})` };
  }
  const [, repository, path, symbol] = code;
  const repoDir = repositoryDir(roots.codebasesDir, repository);
  if (repoDir === null || !(await isGitTopLevel(repoDir))) return `the source "${written}" names no repository at codebases/${repository}`;
  if (isSecretFileName(basename(path))) return `the source "${written}" is a file of the list of secrets files`;
  const file = resolve(repoDir, path);
  const found = isWithin(repoDir, file) ? statSync(file, { throwIfNoEntry: false }) : undefined;
  if (found === undefined || (path.endsWith("/") && !found.isDirectory())) return `the source "${path}" does not exist in ${repository}`;
  if (symbol !== undefined && found.isFile() && !readFileSync(file, "utf-8").includes(symbol)) return `the source "${path}" of ${repository} does not hold ${symbol}`;
  const listed = found.isDirectory() && !path.endsWith("/") ? `${path}/` : path;
  return { kind: "code", repository, path: listed, ...(symbol === undefined ? {} : { symbol }), shown: [repository, listed, ...(symbol === undefined ? [] : [symbol])].join(" ") };
}

const SOURCE_AT_END = /\s*\((?:\[[^\]]*\]\([^)]*\)|[^()]*)\)\s*$/;
/** The form in which two ways of writing one statement are the same, without its source. */
const folded = (statement: string): string => statement.replace(SOURCE_AT_END, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const isSame = (one: string, other: string): boolean => folded(one) === folded(other) || one.trim() === other.trim();

/** The lines of a page's section, from the line after its heading to the next one. */
function sectionRange(lines: readonly string[], section: PageSection): { from: number; to: number } | undefined {
  const heading = lines.findIndex((line) => line.trim() === `## ${section}`);
  if (heading === -1) return undefined;
  const next = lines.findIndex((line, index) => index > heading && /^##?\s/.test(line));
  return { from: heading + 1, to: next === -1 ? lines.length : next };
}

function withBullet(lines: string[], section: PageSection, bullet: string): void {
  const range = sectionRange(lines, section);
  if (range === undefined) {
    lines.push(`## ${section}`, "", `- ${bullet}`, "");
    return;
  }
  let at = range.to;
  while (at > range.from && lines[at - 1].trim() === "") at -= 1;
  lines.splice(at, 0, ...(at === range.from ? ["", `- ${bullet}`] : [`- ${bullet}`]));
}

/** Take a statement out of the page, and give the section it stood in; undefined when it is not there. */
function withoutStatement(lines: string[], statement: string): PageSection | undefined {
  for (const section of ["Current truth", "Common confusions"] as const) {
    const range = sectionRange(lines, section);
    if (range === undefined) continue;
    for (let start = range.from; start < range.to; start += 1) {
      if (!/^\s*[-*+]\s/.test(lines[start])) continue;
      let end = start + 1;
      while (end < range.to && /^\s+\S/.test(lines[end]) && !/^\s*[-*+]\s/.test(lines[end])) end += 1;
      if (!isSame(bulletStatements(lines.slice(start, end))[0] ?? "", statement)) continue;
      lines.splice(start, end - start);
      return section;
    }
  }
  return undefined;
}

const readIfThere = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf-8") : undefined);
const emptyBody = (title: string): string => [`# ${title}`, "", ...PAGE_SECTIONS.flatMap((section) => [`## ${section}`, ""])].join("\n");

interface MadePage {
  topic: string;
  title: string;
  answer?: string;
  file: ProposedFile;
  /** The statements this proposal brings. */
  brings: string[];
  faults: string[];
}

async function makePage(page: PageInput, roots: KnowledgeRoots, projectDir: string, date: string): Promise<MadePage> {
  const { topic } = page;
  const path = join(projectDir, "knowledge", `${topic}.md`);
  const was = readIfThere(path);
  const faults: string[] = [];
  let front: Fields = {};
  let body = "";
  if (was !== undefined) {
    try {
      const split = splitFrontmatter(was.replace(/\r\n/g, "\n"));
      [front, body] = [split.frontmatter, split.body];
    } catch {
      faults.push("its frontmatter cannot be read; mend the page by hand first");
    }
  }
  const title = page.title ?? (typeof front.title === "string" ? front.title : titleFromTopic(topic));
  const lines = (was === undefined ? emptyBody(title) : body.replace(/^\n+/, "").replace(/^# .*$/m, `# ${title}`)).replace(/\n*$/, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();

  const stated = [...(page.facts ?? []).map((one) => ({ ...one, section: "Current truth" as const })), ...(page.confusions ?? []).map((one) => ({ ...one, section: "Common confusions" as const }))];
  if (was === undefined && (page.facts ?? []).length === 0) faults.push("a new page needs at least one of facts");
  if (was === undefined && page.answer === undefined) faults.push("a new page needs its answer, the one line of the index");
  for (const statement of page.remove ?? []) if (withoutStatement(lines, statement) === undefined) faults.push(`it holds no statement "${statement}" to remove`);

  const known = isFields(front.sources) ? front.sources : {};
  const sources: Record<string, string[]> = Object.fromEntries(Object.entries(known).map(([repository, paths]) => [repository, Array.isArray(paths) ? paths.map(String) : []]));
  const listed = (section: PageSection): string => {
    const range = sectionRange(lines, section);
    return range === undefined ? "" : lines.slice(range.from, range.to).join("\n");
  };
  for (const { says, source: written, replaces, section } of stated) {
    if (replaces !== undefined && withoutStatement(lines, replaces) === undefined) faults.push(`it holds no statement "${replaces}" to replace`);
    const source = await sourceOf(written, roots, projectDir);
    if (typeof source === "string") {
      faults.push(source);
      continue;
    }
    withBullet(lines, section, `${says.trim()} (${source.shown})`);
    if (source.kind === "record") {
      if (!listed("Why").includes(source.link)) withBullet(lines, "Why", source.link);
      continue;
    }
    const paths = (sources[source.repository] ??= []);
    if (!paths.includes(source.path)) paths.push(source.path);
    if (!bulletStatements(listed("Where in code").split("\n")).includes(source.shown)) withBullet(lines, "Where in code", source.shown);
  }
  const isReconnected = page.connects !== undefined && JSON.stringify(page.connects) !== JSON.stringify(front.connects ?? []);
  const isUnchanged = stated.length + (page.remove ?? []).length === 0 && !isReconnected;
  withBullet(lines, "Changes", `${date} ${page.changed?.trim() ?? (was === undefined ? "Page written." : isUnchanged ? "Checked, nothing to change." : "Brought up to date.")}`);

  const verified: Record<string, { date: string; commit: string }> = {};
  for (const repository of Object.keys(sources)) {
    const repoDir = repositoryDir(roots.codebasesDir, repository);
    // Drift measures against the default branch, so a page is stamped at its tip and at no other.
    const branch = repoDir === null ? null : await defaultBranch(repoDir);
    if (repoDir === null || branch === null) {
      faults.push(`the repository ${repository} has no commit to stamp it with`);
      continue;
    }
    verified[repository] = { date, commit: branch.sha.slice(0, COMMIT_LENGTH) };
    // A path that is in neither the default branch nor the files at hand is gone, and with it its place in the page.
    const gone = (await pathsMissingAt(repoDir, branch.sha, sources[repository])).filter((source) => !existsSync(join(repoDir, source)));
    for (const source of gone) {
      const resting = listed("Current truth").includes(`(${repository} ${source}`) || listed("Common confusions").includes(`(${repository} ${source}`);
      if (resting) faults.push(`a statement rests on ${source} of ${repository}, which is gone: replace or remove it`);
      sources[repository] = sources[repository].filter((one) => one !== source);
      const isOfIt = (line: string): boolean => line.trim().replace(/^[-*+]\s+/, "").startsWith(`${repository} ${source}`);
      lines.splice(0, lines.length, ...lines.filter((line) => !isOfIt(line)));
    }
    if (sources[repository].length === 0) {
      delete sources[repository];
      delete verified[repository];
    }
  }
  const aliases = [...new Set([...(Array.isArray(front.aliases) ? front.aliases.map(String) : []), ...(page.aliases ?? [])])];
  const fields: Fields = { ...front, topic, title, aliases, sources, verified };
  if (page.connects !== undefined) {
    if (page.connects.length === 0) delete fields.connects;
    else fields.connects = page.connects;
  }
  const text = `---\n${stringifyYaml(fields).trimEnd()}\n---\n\n${lines.join("\n")}\n`;
  const reach = reachOf(roots.projectsDir, roots.workspaces);
  if (faults.length === 0) {
    const made = parsePage(text, topic);
    faults.push(...made.problems.map(({ message }) => message));
    if (page.connects !== undefined) {
      faults.push(...connectionFindings(reach, roots.projectsDir, basename(projectDir), made.page.connects).map(({ message }) => message));
    }
  }
  const standing = was === undefined ? [] : (parsePage(was, topic).page.connects ?? []);
  const heldBack = standing.filter(({ project }) => !reach.mayTell(roots.projectsDir, project)).map(({ entry }) => entry);
  const secret = scanText("", text, SECRET_RULES)[0];
  if (secret !== undefined) faults.push(`a statement has the form of a secret (${secret.pattern})`);
  return { topic, title, answer: page.answer, brings: stated.map(({ says }) => says), faults, file: { file: repoRelative(roots, path), text, ...(was === undefined ? {} : { was }), ...(heldBack.length === 0 ? {} : { heldBack }) } };
}

/** Every statement that two places of the knowledge base would then hold. */
function repeated(made: readonly MadePage[], others: ReadonlyMap<string, string>): string[] {
  const held = new Map<string, string>();
  const statementsOf = (text: string, topic: string): string[] => {
    const { page } = parsePage(text, topic);
    return [...page.currentTruth, ...page.commonConfusions];
  };
  for (const [topic, text] of others) for (const statement of statementsOf(text, topic)) held.set(folded(statement), topic);
  const faults: string[] = [];
  const pages = made.map(({ topic, file, brings }) => {
    const brought = new Map(brings.map((statement) => [folded(statement), statement]));
    return { topic, brought, statements: statementsOf(file.text, topic).map(folded) };
  });
  // What stands already goes first, so that the statement named is the one that is new.
  for (const { topic, brought, statements } of pages) for (const statement of statements) if (!brought.has(statement)) held.set(statement, topic);
  for (const { topic, brought, statements } of pages) {
    for (const statement of statements) {
      if (!brought.has(statement)) continue;
      const at = held.get(statement);
      if (at === undefined) held.set(statement, topic);
      else faults.push(`${topic}: the statement "${brought.get(statement)}" stands on the page ${at} already; one fact has one page`);
    }
  }
  return faults;
}

function indexFile(roots: KnowledgeRoots, projectDir: string, project: string, topics: string[], made: readonly MadePage[], about?: string): ProposedFile | undefined {
  const path = join(projectDir, "knowledge", INDEX_FILE);
  const was = readIfThere(path);
  let text = was ?? renderIndex(project, topics.filter((topic) => made.every((page) => page.topic !== topic)), about);
  const entries = parseIndex(text).entries;
  const missing: string[] = [];
  for (const { topic, title, answer } of made) {
    const entry = entries.find((one) => one.topic === topic);
    if (entry === undefined) missing.push(indexBullet(topic, title, answer));
    else if (answer !== undefined && answer !== entry.answer) text = text.split("\n").map((line) => (line.includes(`](${entry.target})`) ? indexBullet(topic, title, answer) : line)).join("\n");
  }
  if (missing.length > 0) text = withBullets(text, missing);
  return text === was ? undefined : { file: repoRelative(roots, path), text, ...(was === undefined ? {} : { was }) };
}

export interface ProposePlaces extends KnowledgeRoots {
  /** The workspace with its boundary, as the person is told it. */
  place: string;
}

/** Check the pages and make the files that one yes keeps; every fault is named with its page, and nothing is written. */
export async function proposeKnowledge(data: unknown, places: ProposePlaces, date = new Date().toISOString().slice(0, 10)): Promise<KnowledgeInput> {
  const { project, pages: given, leaveOut = [], about } = readProposeInput(data);
  if (!(await projectExists(places.projectsDir, project))) throw new KnowledgeFault(`Project "${project}" not found`);
  const topics = given.map(({ topic }) => topic);
  const twice = topics.filter((topic, index) => topics.indexOf(topic) !== index);
  if (twice.length > 0) throw new KnowledgeFault(`${[...new Set(twice)].join(", ")}: the page is given twice`);
  const strange = leaveOut.filter((topic) => !topics.includes(topic));
  if (strange.length > 0) throw new KnowledgeFault(`leaveOut names ${strange.join(", ")}, which is not among the pages (${topics.join(", ")})`);
  const pages = given.filter(({ topic }) => !leaveOut.includes(topic));
  if (pages.length === 0) throw new KnowledgeFault("Every page is left out, so there is nothing to keep");

  const projectDir = join(places.projectsDir, project);
  const made: MadePage[] = [];
  for (const page of pages) made.push(await makePage(page, places, projectDir, date));
  const there = await listPageTopics(places.projectsDir, project);
  const others = new Map(there.filter((topic) => made.every((page) => page.topic !== topic)).map((topic) => [topic, readFileSync(join(projectDir, "knowledge", `${topic}.md`), "utf-8")]));
  const index = indexFile(places, projectDir, project, there, made, about);
  const inIndex = index === undefined ? [] : scanText("", index.text, SECRET_RULES).map(({ pattern }) => `${INDEX_FILE}: a line has the form of a secret (${pattern})`);
  const faults = [...made.flatMap((page) => page.faults.map((fault) => `${page.topic}: ${fault}`)), ...repeated(made, others), ...inIndex];
  if (faults.length > 0) throw new KnowledgeFault(faults.join("\n"));

  const input: KnowledgeInput = { project, place: places.place, date, files: [...made.map(({ file }) => file), ...(index === undefined ? [] : [index])] };
  const { length } = knowledgeText(input);
  if (length > QUESTION_LIMIT) throw new KnowledgeFault(`The pages are ${length} characters as a text, and the one question to the person holds ${QUESTION_LIMIT}: say each fact shorter, or keep fewer pages at a time.`);
  return input;
}

/** Write the files of a proposal the person said yes to; when one cannot be written, those written before it are put back. */
export function keepKnowledge({ project, files }: KnowledgeInput, rootDir: string, projectDir: string | undefined): { project: string; written: string[] } {
  if (projectDir === undefined) throw new KnowledgeFault(`Project "${project}" not found`);
  const folder = knowledgeDir(dirname(projectDir), basename(projectDir));
  const targets = files.map(({ file, text, was }) => ({ file, path: resolve(rootDir, file), text, was }));
  for (const { file, path, was } of targets) {
    if (dirname(path) !== resolve(folder) || !path.endsWith(".md")) throw new KnowledgeFault(`${file} is no page of the knowledge base of ${project}`);
    if (readIfThere(path) !== was) throw new KnowledgeFault(`${file} ${was === undefined ? "is there already" : "changed"} since the proposal was made: propose it again and show the person its new text`);
  }
  const isNewFolder = !existsSync(folder);
  const begun: typeof targets = [];
  try {
    mkdirSync(folder, { recursive: true });
    for (const target of targets) {
      begun.push(target);
      writePlain(target.path, target.text);
    }
  } catch (error) {
    for (const { path, was } of begun) {
      if (was === undefined) rmSync(path, { force: true });
      else writePlain(path, was);
    }
    if (isNewFolder && existsSync(folder)) rmdirSync(folder);
    throw new KnowledgeFault(`Nothing was kept: ${(error as Error).message}`);
  }
  return { project, written: files.map(({ file }) => file) };
}

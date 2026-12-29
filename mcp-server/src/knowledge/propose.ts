import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { SECRET_RULES, scanText } from "../product/scan.js";
import { QUESTION_LIMIT } from "../rules/move-group.js";
import { isSecretFileName } from "../secrets/list.js";
import { splitFrontmatter } from "../self-improving/frontmatter.js";
import { isKebabCase } from "../utils/naming.js";
import { defaultBranch, git, mergeBase, pathsMissingAt } from "./git.js";
import { fingerprintOf, namesAt, readSources, type SourcesRead } from "./checked.js";
import { treeOfFiles } from "../tasks/claimed-state.js";
import { connectionFindings, reachOf } from "./connections.js";
import { INDEX_FILE, KNOWLEDGE_DIR, isGitTopLevel, isWithinFolder as isWithin, knowledgeDir, projectExists, repoRelative, repositoryDir, topicsAt, type KnowledgeRoots } from "./layout.js";
import { DECISIONS_DIR, PlaceFault, isOtherNameOf, placeOf, repositoryName, sharedLine, type SharedPlace } from "./place.js";
import { hasUnseen, linkFaults, listedWords, numbered, pageShapeFaults, readingFaults, secretIn, sharedPageForm, sharedPageText, shownValues, statementsOfPage } from "./shared-rules.js";
import { PAGE_SECTIONS, bulletStatements, foldedStatement, parseIndex, parsePage, type PageSection } from "./page.js";
import { comingLines, knowledgeText, type KnowledgeInput, type ProposedFile } from "./proposed.js";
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
  /** For shared pages: the working copy of the repository to read and write. */
  copy?: string;
}

/** Why pages cannot be proposed or kept, each reason with the page it is about. */
export class KnowledgeFault extends Error {}

const COMMIT_LENGTH = 12;
const PAGE_FIELDS = ["topic", "title", "aliases", "answer", "facts", "confusions", "remove", "changed", "connects"];
const INPUT_FIELDS = ["project", "pages", "leaveOut", "about", "copy"];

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
  if (data.copy !== undefined && !isLine(data.copy)) throw new KnowledgeFault("copy is the path of a working copy");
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

async function sourceOf(written: string, roots: KnowledgeRoots, projectDir: string, shared: SharedPlace | null): Promise<Source | string> {
  const code = /^([^\s:]+):(\S+)(?:\s+(\S.*))?$/.exec(written);
  if (code === null) {
    const [path, anchor] = written.split("#");
    const file = resolve(shared?.folder ?? projectDir, path);
    if (shared !== null) {
      if (!isWithin(join(shared.folder, DECISIONS_DIR), file) || !path.endsWith(".md") || !existsSync(file)) {
        return `the source "${written}" is no decision in docs/project/decisions/ of codebases/${shared.repository}; a shared page rests on code, as {repository}:{path}, or on a decision that lies there`;
      }
    } else {
      if (!isWithin(projectDir, file)) return `the source "${written}" lies outside the project's records`;
      if (!path.endsWith(".md") || !existsSync(file)) return `the source "${written}" is no record of the project; name one such as decisions/{file}.md, or code as {repository}:{path}`;
    }
    const title = /^#\s+(.+)$/m.exec(readFileSync(file, "utf-8"))?.[1].replace(/[[\]]/g, "") ?? basename(path, ".md");
    const named = shared === null ? written : `${relative(shared.folder, file).split(sep).join("/")}${anchor === undefined ? "" : `#${anchor}`}`;
    return { kind: "record", link: `[${title}](../${named})`, shown: `[${basename(path, ".md")}](../${named})` };
  }
  const [, spelled, path, symbol] = code;
  const repository = shared === null ? spelled : repositoryName(spelled);
  const repoDir = repository === shared?.repository ? shared.root : repositoryDir(roots.codebasesDir, repository);
  if (repoDir === null || !(await isGitTopLevel(repoDir))) return `the source "${written}" names no repository at codebases/${repository}`;
  if (isSecretFileName(basename(path))) return `the source "${written}" is a file of the list of secrets files`;
  const file = resolve(repoDir, path);
  const found = isWithin(repoDir, file) ? statSync(file, { throwIfNoEntry: false }) : undefined;
  if (found === undefined || (path.endsWith("/") && !found.isDirectory())) return `the source "${path}" does not exist in ${repository}`;
  // On a shared page a link in the code that leads elsewhere is not followed: what it names may be private.
  if (shared !== null && !isWithin(realpathSync(repoDir), realpathSync(file))) return `the source "${path}" leads out of ${repository}`;
  if (symbol !== undefined && found.isFile() && !readFileSync(file, "utf-8").includes(symbol)) return `the source "${path}" of ${repository} does not hold ${symbol}`;
  const listed = found.isDirectory() && !path.endsWith("/") ? `${path}/` : path;
  return { kind: "code", repository, path: listed, ...(symbol === undefined ? {} : { symbol }), shown: [repository, listed, ...(symbol === undefined ? [] : [symbol])].join(" ") };
}

const isSame = (one: string, other: string): boolean => foldedStatement(one) === foldedStatement(other) || one.trim() === other.trim();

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
  /** The sources of the shared repository that are not as its default branch's tip has them. */
  apart: string[];
}

/** git's name for the working copy's files as they are now, read once for a whole proposal. */
type TreeOfCopy = () => Promise<string | null>;

const treeOnce = (shared: SharedPlace): TreeOfCopy => {
  let tree: Promise<string | null> | undefined;
  return () => (tree ??= treeOfFiles(shared.root));
};

const sourcesOf = async (shared: SharedPlace, tree: TreeOfCopy, paths: readonly string[]): Promise<SourcesRead | null> => {
  const at = await tree();
  return at === null ? null : readSources(shared.root, at, paths);
};

async function unnamed(shared: SharedPlace, repository: string): Promise<string> {
  const isSparse = (await git(shared.root, ["config", "--bool", "core.sparseCheckout"]))?.trim() === "true";
  const where = isSparse ? `; ${repository} has a sparse checkout, so look for new files outside it` : "";
  return `git cannot give the names of the files of ${repository}, so the page gets no fingerprint${where}`;
}

async function makePage(page: PageInput, roots: KnowledgeRoots, projectDir: string, date: string, shared: SharedPlace | null, tree: TreeOfCopy): Promise<MadePage> {
  const { topic } = page;
  const path = join(shared?.folder ?? projectDir, KNOWLEDGE_DIR, `${topic}.md`);
  const was = readIfThere(path);
  const faults: string[] = [];
  if (shared !== null) {
    if (was === undefined && existsSync(join(projectDir, KNOWLEDGE_DIR, `${topic}.md`))) faults.push("it stands only in the workspace, so it has to be carried over first before a shared page is proposed");
    if (page.connects !== undefined) faults.push("a shared page takes no connects; the projects a topic is connected to stay in each person's own notes");
  }
  const standingShape = shared === null || was === undefined ? [] : pageShapeFaults(was, topic, { repository: shared.repository, isReplaced: true });
  faults.push(...standingShape);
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
  const sources: Record<string, string[]> = {};
  for (const [written, paths] of Object.entries(known)) {
    const repository = shared === null ? written : repositoryName(written);
    sources[repository] = [...new Set([...(sources[repository] ?? []), ...(Array.isArray(paths) ? paths.map(String) : [])])];
  }
  const listed = (section: PageSection): string => {
    const range = sectionRange(lines, section);
    return range === undefined ? "" : lines.slice(range.from, range.to).join("\n");
  };
  const named = new Set<string>();
  for (const { says, source: written, replaces, section } of stated) {
    if (replaces !== undefined && withoutStatement(lines, replaces) === undefined) faults.push(`it holds no statement "${replaces}" to replace`);
    const source = await sourceOf(written, roots, projectDir, shared);
    if (typeof source === "string") {
      faults.push(source);
      continue;
    }
    withBullet(lines, section, `${says.trim()} (${source.shown})`);
    if (source.kind === "record") {
      if (!listed("Why").includes(source.link)) withBullet(lines, "Why", source.link);
      continue;
    }
    if (source.repository === shared?.repository) named.add(source.path);
    const paths = (sources[source.repository] ??= []);
    if (!paths.includes(source.path)) paths.push(source.path);
    if (!bulletStatements(listed("Where in code").split("\n")).includes(source.shown)) withBullet(lines, "Where in code", source.shown);
  }
  const isReconnected = page.connects !== undefined && JSON.stringify(page.connects) !== JSON.stringify(front.connects ?? []);
  const isUnchanged = stated.length + (page.remove ?? []).length === 0 && !isReconnected;
  withBullet(lines, "Changes", `${date} ${page.changed?.trim() ?? (was === undefined ? "Page written." : isUnchanged ? "Checked, nothing to change." : "Brought up to date.")}`);

  const verified: Record<string, { date: string; commit: string; code?: string }> = {};
  const apart: string[] = [];
  // On a shared page a line is of a source by the whole path, and not by how it begins.
  const isOf = (text: string, start: string): boolean => text === start || text.startsWith(`${start} `) || text.startsWith(`${start})`);
  for (const repository of Object.keys(sources)) {
    const isOwnRepository = repository === shared?.repository;
    const repoDir = isOwnRepository ? shared.root : repositoryDir(roots.codebasesDir, repository);
    // Drift measures against the default branch, so a page is stamped at its tip and at no other; the shared repository's by what the copy has of it.
    const branch = repoDir === null ? null : await defaultBranch(repoDir);
    if (repoDir === null || branch === null) {
      faults.push(`the repository ${repository} has no commit to stamp it with`);
      continue;
    }
    const stamped = isOwnRepository ? await mergeBase(repoDir, "HEAD", branch.sha) : branch.sha;
    if (stamped === null) {
      faults.push(`the copy of ${repository} and its ${branch.ref} have no commit in common to stamp the page with`);
      continue;
    }
    verified[repository] = { date, commit: stamped.slice(0, COMMIT_LENGTH) };
    let read: SourcesRead | null = null;
    const gone: { source: string; why: string }[] = [];
    if (isOwnRepository) {
      read = await sourcesOf(shared, tree, sources[repository]);
      if (read === null) {
        faults.push(await unnamed(shared, repository));
        continue;
      }
      // What can have no fingerprint is refused when this proposal names it, and counts as gone when it only stands.
      for (const [source, { reason, mended }] of read.none) {
        if (mended || named.has(source)) faults.push(`the source "${source}" of ${repository} ${reason}`);
        else gone.push({ source, why: reason === "is not held by the copy" ? "is gone" : `counts as gone, since it ${reason}` });
      }
    } else {
      // A path that is in neither the default branch nor the files at hand is gone, and with it its place in the page.
      const missing = (await pathsMissingAt(repoDir, branch.sha, sources[repository])).filter((source) => !existsSync(join(repoDir, source)));
      gone.push(...missing.map((source) => ({ source, why: "is gone" })));
    }
    for (const { source, why } of gone) {
      const start = `${repository} ${source}`;
      const rests = (statement: string): boolean => (shared === null ? statement.includes(`(${start}`) : statement.includes(`(${start} `) || statement.includes(`(${start})`));
      if (rests(listed("Current truth")) || rests(listed("Common confusions"))) faults.push(`a statement rests on ${source} of ${repository}, which ${why}: replace or remove it`);
      sources[repository] = sources[repository].filter((one) => one !== source);
      const isOfIt = (line: string): boolean => {
        const text = line.trim().replace(/^[-*+]\s+/, "");
        return shared === null ? text.startsWith(start) : isOf(text, start);
      };
      // On a shared page a statement may begin as the line does, so the line is looked for where it is kept alone.
      const kept = shared === null ? { from: 0, to: lines.length } : sectionRange(lines, "Where in code");
      if (kept !== undefined) lines.splice(kept.from, kept.to - kept.from, ...lines.slice(kept.from, kept.to).filter((line) => !isOfIt(line)));
    }
    if (sources[repository].length === 0) {
      delete sources[repository];
      delete verified[repository];
    } else if (read !== null && sources[repository].every((source) => read.names.has(source))) {
      const names = sources[repository].map((source) => read.names.get(source) as string);
      verified[repository].code = fingerprintOf(names);
      const atTip = await namesAt(repoDir, branch.sha, sources[repository]);
      apart.push(...sources[repository].filter((_, at) => atTip === null || atTip[at] !== names[at]));
    }
  }
  const aliases = [...new Set([...(Array.isArray(front.aliases) ? front.aliases.map(String) : []), ...(page.aliases ?? [])])];
  const fields: Fields = { ...front, topic, title, aliases, sources, verified };
  if (page.connects !== undefined && shared === null) {
    if (page.connects.length === 0) delete fields.connects;
    else fields.connects = page.connects;
  }
  const written = `---\n${stringifyYaml(fields).trimEnd()}\n---\n\n${lines.join("\n")}\n`;
  const text = shared === null ? written : sharedPageText(fields, statementsOfPage(written));
  const reach = reachOf(roots.projectsDir, roots.workspaces);
  if (faults.length === 0) {
    const made = parsePage(text, topic);
    faults.push(...(shared === null ? made.problems.map(({ message }) => message) : readingFaults(text, topic)));
    // Before the one form is made of it: what that form cannot hold would be dropped unsaid.
    if (shared !== null) faults.push(...pageShapeFaults(written, topic, { repository: shared.repository }));
    if (page.connects !== undefined && shared === null) {
      faults.push(...connectionFindings(reach, roots.projectsDir, basename(projectDir), made.page.connects).map(({ message }) => message));
    }
  }
  const standing = was === undefined || shared !== null ? [] : (parsePage(was, topic).page.connects ?? []);
  const heldBack = standing.filter(({ project }) => !reach.mayTell(roots.projectsDir, project)).map(({ entry }) => entry);
  const secret = scanText("", text, SECRET_RULES)[0];
  if (secret !== undefined) faults.push(`a statement has the form of a secret (${secret.pattern})`);
  const answer = shared === null ? page.answer : page.answer?.trim();
  return { topic, title, answer, brings: stated.map(({ says }) => says), faults, apart, file: { file: repoRelative(roots, path), text, ...(was === undefined ? {} : { was }), ...(heldBack.length === 0 ? {} : { heldBack }) } };
}

/** Every statement that two places of the knowledge base would then hold. */
function repeated(made: readonly MadePage[], others: ReadonlyMap<string, string>): string[] {
  const held = new Map<string, string>();
  const statementsOf = (text: string, topic: string): string[] => {
    const { page } = parsePage(text, topic);
    return [...page.currentTruth, ...page.commonConfusions];
  };
  for (const [topic, text] of others) for (const statement of statementsOf(text, topic)) held.set(foldedStatement(statement), topic);
  const faults: string[] = [];
  const pages = made.map(({ topic, file, brings }) => {
    const brought = new Map(brings.map((statement) => [foldedStatement(statement), statement]));
    return { topic, brought, statements: statementsOf(file.text, topic).map(foldedStatement) };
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

/** A new index of shared pages says the repository's name and nothing of this install. */
export function sharedIndex(repository: string, standing: readonly { topic: string; title: string }[], about?: string): string {
  return [`# ${basename(repository)}`, "", ...(about === undefined ? [] : [about, ""]), "## Topics", "", ...standing.map(({ topic, title }) => `- [${title}](${topic}.md)`), ""].join("\n");
}

export function indexText(was: string | undefined, fresh: () => string, made: readonly Pick<MadePage, "topic" | "title" | "answer">[], isShared: boolean): string {
  let text = was ?? fresh();
  const entries = parseIndex(text).entries;
  const missing: string[] = [];
  for (const { topic, title, answer } of made) {
    const entry = entries.find((one) => one.topic === topic);
    // A shared index gets no placeholder, which nobody would be shown as what it is.
    if (entry === undefined) missing.push(isShared && answer === undefined ? `- [${title}](${topic}.md)` : indexBullet(topic, title, answer));
    else if (answer !== undefined && answer !== entry.answer) text = text.split("\n").map((line) => (line.includes(`](${entry.target})`) ? indexBullet(topic, title, answer) : line)).join("\n");
  }
  if (missing.length > 0) text = withBullets(text, missing);
  return text;
}

function indexFile(roots: KnowledgeRoots, folder: string, fresh: () => string, made: readonly MadePage[], isShared: boolean): ProposedFile | undefined {
  const path = join(folder, INDEX_FILE);
  const was = readIfThere(path);
  const text = indexText(was, fresh, made, isShared);
  return text === was ? undefined : { file: repoRelative(roots, path), text, ...(was === undefined ? {} : { was }) };
}

const topicOfFile = (file: string): string => basename(file, ".md");

/** The pages of the folder that the proposal does not touch, each with its title, as a new index lists them. */
async function standingPages(folder: string, files: readonly ProposedFile[]): Promise<{ topic: string; title: string }[]> {
  const touched = new Set(files.map(({ file }) => topicOfFile(file)));
  return (await topicsAt(folder)).filter((topic) => !touched.has(topic)).map((topic) => ({ topic, title: parsePage(readFileSync(join(folder, `${topic}.md`), "utf-8"), topic).page.title }));
}

/** What the index the person was shown gives when it is made again from the index as it was and the pages of the proposal. */
function sharedIndexForm(repository: string, { text, was }: ProposedFile, files: readonly ProposedFile[], standing: readonly { topic: string; title: string }[]): string {
  const lines = text.split("\n");
  const coming = comingLines(was, text).map(([, line]) => line);
  const about = lines[2] === "## Topics" ? undefined : lines[2];
  const pages = files.flatMap((file) => {
    const topic = topicOfFile(file.file);
    if (basename(file.file) === INDEX_FILE) return [];
    const { title } = parsePage(file.text, topic).page;
    const opening = `- [${title}](${topic}.md) - `;
    return [{ topic, title, answer: coming.find((line) => line.startsWith(opening))?.slice(opening.length) }];
  });
  return indexText(was, () => sharedIndex(repository, standing, about), pages, true);
}

function formFaults(text: string, form: string): string[] {
  if (text === form) return [];
  const expected = form.split("\n");
  const at = text.split("\n").findIndex((line, index) => line !== expected[index]);
  return [`line ${(at === -1 ? text.split("\n").length : at) + 1} is not as it is written from what the question shows`];
}

/** A page's repositories are written in their one form, so that what is compared is what is read. */
export async function nameFaults(codebasesDir: string, shared: SharedPlace, repositories: readonly string[]): Promise<string[]> {
  const faults: string[] = [];
  for (const name of new Set(repositories)) {
    if (repositoryName(name) !== name || (await isOtherNameOf(codebasesDir, name, shared))) faults.push(`its sources name codebases/${shared.repository} by another name; write it as ${shared.repository}`);
  }
  return faults;
}

/**
 * What the files of a shared proposal may not hold: what the question would not show, and links that lead
 * where readers cannot follow. A file that has none of these is still written only in the one form.
 */
async function sharedFaults(rootDir: string, shared: SharedPlace, files: readonly ProposedFile[]): Promise<string[]> {
  const from = join(shared.folder, KNOWLEDGE_DIR);
  const paths = files.map(({ file }) => resolve(rootDir, file));
  const twice = files.filter((_, at) => paths.indexOf(paths[at]) !== at).map(({ file }) => `${basename(file)}: the file is named twice`);
  if (twice.length > 0) return twice;
  const places = { root: shared.root, folder: shared.folder, from, coming: new Set(paths) };
  const standing = await standingPages(from, files);
  const found = await Promise.all(
    files.map(async (proposed) => {
      const { file, text, was } = proposed;
      const name = basename(file);
      if (name === INDEX_FILE) {
        const coming = comingLines(was, text).map(([at, line]): [number, string] => [at, line.replace(/\r$/, "")]);
        const unseen = coming.filter(([, line]) => line.includes("<!--") || hasUnseen(line)).map(([at]) => `line ${at} holds what nobody would see; give each new page its answer, the one line of the index`);
        const secrets = secretIn(coming.map(([, line]) => line).join("\n"));
        const faults = [...unseen, ...linkFaults(coming, places), ...(secrets === undefined ? [] : [`a line has the form of a secret (${secrets})`])];
        if (faults.length === 0) faults.push(...formFaults(text, sharedIndexForm(shared.repository, proposed, files, standing)));
        // A fault of a page's line in the index is that page's.
        return faults.map((fault) => {
          const at = Number(/^line (\d+)/.exec(fault)?.[1]);
          const topic = /\]\(([a-z0-9-]+)\.md\)/.exec(coming.find(([line]) => line === at)?.[1] ?? "")?.[1];
          return topic === undefined ? `${INDEX_FILE}: ${fault}` : `${topic}: ${INDEX_FILE}, ${fault}`;
        });
      }
      const topic = topicOfFile(file);
      const { page } = parsePage(text, topic);
      const secret = secretIn(text);
      const faults = [
        ...pageShapeFaults(text, topic, { repository: shared.repository }),
        ...readingFaults(text, topic),
        // A link that the frontmatter folds or escapes shows only in the values.
        ...linkFaults([...numbered(text), ...shownValues(text)], places),
        ...(secret === undefined ? [] : [`a statement has the form of a secret (${secret})`]),
        ...(await nameFaults(join(rootDir, "codebases"), shared, [...Object.keys(page.sources), ...Object.keys(page.verified)])),
      ];
      if (faults.length === 0) faults.push(...formFaults(text, sharedPageForm(text)));
      return [...new Set(faults)].map((fault) => `${topic}: ${fault}`);
    }),
  );
  return found.flat();
}

/** The lines of the proposal on which a word of the list was found: of each page its values, and of the index what comes. */
function listedIn(rootDir: string, files: readonly ProposedFile[]): string[] | null {
  return listedWords(rootDir, files.map(({ file, text, was }) => (basename(file) === INDEX_FILE ? ["the index", comingLines(was, text)] : [topicOfFile(file), shownValues(text)]) as [string, [number, string][]]));
}

export interface ProposePlaces extends KnowledgeRoots {
  /** The workspace with its boundary, as the person is told it. */
  place: string;
}

/** What the answer of a proposal says beside the question, which is not saved with it. */
export interface Beside {
  /** The sources of shared pages that are not as the default branch's tip has them. */
  notAsDefaultBranch?: string[];
}

/** Check the pages and make the files that one yes keeps; every fault is named with its page, and nothing is written. */
export async function proposeKnowledge(data: unknown, places: ProposePlaces, date = new Date().toISOString().slice(0, 10), beside: Beside = {}): Promise<KnowledgeInput> {
  const { project, pages: given, leaveOut = [], about, copy } = readProposeInput(data);
  if (!(await projectExists(places.projectsDir, project))) throw new KnowledgeFault(`Project "${project}" not found`);
  const topics = given.map(({ topic }) => topic);
  const twice = topics.filter((topic, index) => topics.indexOf(topic) !== index);
  if (twice.length > 0) throw new KnowledgeFault(`${[...new Set(twice)].join(", ")}: the page is given twice`);
  const strange = leaveOut.filter((topic) => !topics.includes(topic));
  if (strange.length > 0) throw new KnowledgeFault(`leaveOut names ${strange.join(", ")}, which is not among the pages (${topics.join(", ")})`);
  const pages = given.filter(({ topic }) => !leaveOut.includes(topic));
  if (pages.length === 0) throw new KnowledgeFault("Every page is left out, so there is nothing to keep");

  const projectDir = join(places.projectsDir, project);
  const { shared } = await placeOf(places, project, copy);
  if (shared !== null && !shared.cloned) throw new KnowledgeFault(`The pages of ${project} are shared, and codebases/${shared.repository} is not cloned, so nothing can be proposed.`);
  const made: MadePage[] = [];
  const tree: TreeOfCopy = shared === null ? async () => null : treeOnce(shared);
  for (const page of pages) made.push(await makePage(page, places, projectDir, date, shared, tree));
  const folder = join(shared?.folder ?? projectDir, KNOWLEDGE_DIR);
  const there = await topicsAt(folder);
  // Whether a statement stands twice is asked of the pages beside these alone, so that no refusal names a private page.
  const others = new Map(there.filter((topic) => made.every((page) => page.topic !== topic)).map((topic) => [topic, readFileSync(join(folder, `${topic}.md`), "utf-8")]));
  const standing = there.filter((topic) => made.every((page) => page.topic !== topic));
  const fresh = (): string =>
    shared === null
      ? renderIndex(project, standing, about)
      : sharedIndex(shared.repository, standing.map((topic) => ({ topic, title: parsePage(others.get(topic) as string, topic).page.title })), about);
  const index = indexFile(places, folder, fresh, made, shared !== null);
  const inIndex = index === undefined || shared !== null ? [] : scanText("", index.text, SECRET_RULES).map(({ pattern }) => `${INDEX_FILE}: a line has the form of a secret (${pattern})`);
  const files = [...made.map(({ file }) => file), ...(index === undefined ? [] : [index])];
  const faults = [...made.flatMap((page) => page.faults.map((fault) => `${page.topic}: ${fault}`)), ...repeated(made, others), ...inIndex];
  if (shared !== null && faults.length === 0) faults.push(...(await sharedFaults(places.rootDir, shared, files)));
  if (faults.length > 0) throw new KnowledgeFault([...new Set(faults)].join("\n"));

  const sharedInput = shared === null ? {} : { shared: { repository: shared.repository, ...(shared.copy === undefined ? {} : { copy: repoRelative(places, shared.copy) }), listed: listedIn(places.rootDir, files) } };
  const input: KnowledgeInput = { project, place: places.place, date, ...sharedInput, files };
  const { length } = knowledgeText(input);
  if (length > QUESTION_LIMIT) throw new KnowledgeFault(`The pages are ${length} characters as a text, and the one question to the person holds ${QUESTION_LIMIT}: say each fact shorter, or keep fewer pages at a time.`);
  const apart = [...new Set(made.flatMap((page) => page.apart))].sort();
  if (apart.length > 0) beside.notAsDefaultBranch = apart;
  return input;
}

type KeptAnswer = { project: string; written: string[] };

const changedPlace = (project: string): KnowledgeFault => new KnowledgeFault(`Where the pages of ${project} lie changed since the proposal was made: propose it again and show the person its new text`);

/** Write the files of a proposal into its folder; when one cannot be written, those written before it are put back. */
function writeKept({ project, files }: KnowledgeInput, rootDir: string, folder: string, shared: SharedPlace | null): KeptAnswer {
  const targets = files.map(({ file, text, was }) => ({ file, path: resolve(rootDir, file), text, was }));
  for (const { file, path, was } of targets) {
    const isPage = dirname(path) === resolve(folder) && path.endsWith(".md") && (shared === null || basename(path) === INDEX_FILE || isKebabCase(basename(path, ".md")));
    if (!isPage) throw new KnowledgeFault(`${file} is no page of the knowledge base of ${project}`);
    if (readIfThere(path) !== was) throw new KnowledgeFault(`${file} ${was === undefined ? "is there already" : "changed"} since the proposal was made: propose it again and show the person its new text`);
  }
  const made: string[] = [];
  for (let missing = resolve(folder); !existsSync(missing); missing = dirname(missing)) made.push(missing);
  const begun: typeof targets = [];
  try {
    mkdirSync(folder, { recursive: true });
    for (const target of targets) {
      begun.push(target);
      writePlain(target.path, target.text, shared === null ? {} : { within: shared.root });
    }
  } catch (error) {
    for (const { path, was } of begun) {
      if (was === undefined) rmSync(path, { force: true });
      else writePlain(path, was);
    }
    for (const created of made) if (existsSync(created)) rmdirSync(created);
    throw new KnowledgeFault(`Nothing was kept: ${(error as Error).message}`);
  }
  return { project, written: files.map(({ file }) => file) };
}

/** The sources are read again: a page is kept only while the code they name is the code its fingerprint was made of. */
async function codeFaults(shared: SharedPlace, files: readonly ProposedFile[]): Promise<string[]> {
  const tree = treeOnce(shared);
  const faults: string[] = [];
  for (const { file, text } of files) {
    if (basename(file) === INDEX_FILE) continue;
    const topic = topicOfFile(file);
    const { sources, verified } = parsePage(text, topic, true).page;
    const paths = sources[shared.repository];
    if (paths === undefined) continue;
    const read = await sourcesOf(shared, tree, paths);
    if (read === null) faults.push(`${topic}: ${await unnamed(shared, shared.repository)}`);
    else if (read.none.size > 0) faults.push(...[...read.none].map(([path, { reason }]) => `${topic}: the source "${path}" of ${shared.repository} ${reason}; propose it again`));
    else if (verified[shared.repository]?.code !== fingerprintOf(paths.map((path) => read.names.get(path) as string))) {
      faults.push(`${topic}: the code its sources name is not the code of the proposal: propose it again and show the person its new text`);
    }
  }
  return faults;
}

/** The place is worked out again from the line and the copy, and the question again from what is about to be written, so that the saved proposal is trusted with nothing. */
async function keepShared(input: KnowledgeInput, rootDir: string, projectDir: string, proposed: NonNullable<KnowledgeInput["shared"]>): Promise<KeptAnswer> {
  const roots: KnowledgeRoots = { rootDir, projectsDir: dirname(projectDir), codebasesDir: join(rootDir, "codebases") };
  const { shared } = await placeOf(roots, input.project, proposed.copy).catch((error: unknown) => {
    throw error instanceof PlaceFault ? new KnowledgeFault(error.message) : error;
  });
  if (shared === null || !shared.cloned) throw changedPlace(input.project);
  const faults = await sharedFaults(rootDir, shared, input.files);
  if (faults.length === 0) faults.push(...(await codeFaults(shared, input.files)));
  if (faults.length > 0) throw new KnowledgeFault(faults.join("\n"));
  const again: KnowledgeInput = { ...input, shared: { ...proposed, listed: listedIn(rootDir, input.files) } };
  if (knowledgeText(again) !== knowledgeText(input)) throw new KnowledgeFault("The question made from these files is not the one the person answered: propose it again and show the person its new text");
  return writeKept(input, rootDir, join(shared.folder, KNOWLEDGE_DIR), shared);
}

/** Write the files of a proposal the person said yes to. A proposal of shared pages takes git, so that its answer is waited for. */
export function keepKnowledge(input: KnowledgeInput, rootDir: string, projectDir: string | undefined): KeptAnswer | Promise<KeptAnswer> {
  const { project } = input;
  if (projectDir === undefined) throw new KnowledgeFault(`Project "${project}" not found`);
  if ((sharedLine(projectDir, project) ?? undefined) !== input.shared?.repository) throw changedPlace(project);
  if (input.shared !== undefined) return keepShared(input, rootDir, projectDir, input.shared);
  return writeKept(input, rootDir, knowledgeDir(dirname(projectDir), basename(projectDir)), null);
}

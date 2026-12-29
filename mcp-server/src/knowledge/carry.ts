import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isMap, parseDocument, stringify as stringifyYaml, visit, type Node, type Pair, type Scalar, type YAMLMap } from "yaml";
import { QUESTION_LIMIT } from "../rules/move-group.js";
import { isSecretFileName } from "../secrets/list.js";
import { treeOfFiles } from "../tasks/claimed-state.js";
import { isKebabCase } from "../utils/naming.js";
import { replacePlain, writePlain } from "../utils/plain-write.js";
import { UNSEEN, signNumber } from "../utils/unseen-signs.js";
import { NOTHING_KEPT, fingerprintOf, namesAt, readSources } from "./checked.js";
import { defaultBranch, git, isAncestor, resolveCommit, textAt } from "./git.js";
import { INDEX_FILE, KNOWLEDGE_DIR, projectExists, repoRelative, repositoryDir, topicsAt, type KnowledgeRoots } from "./layout.js";
import { parseIndex, parsePage } from "./page.js";
import { BESIDE_MARK, DECISIONS_DIR, SHARED_FOLDER, assertPlainFolder, leftOvers, repositoryName, sharedLine, sharedPlaceAt, withSharedLine, withoutSharedLine, type SharedPlace } from "./place.js";
import { KnowledgeFault, indexText, nameFaults, sharedIndex, type ProposePlaces } from "./propose.js";
import { comingLines, listedText, pageText } from "./proposed.js";
import { indexBullet, titleFromTopic, withBullets } from "./scaffold.js";
import { hasUnseen, linkFaults, listedWords, numbered, pageShapeFaults, readingFaults, secretIn, shownHidden, shownValues, unseenSign, type LinkPlaces } from "./shared-rules.js";

/**
 * A project's pages and decisions, carried from its workspace folder into docs/project/ of the
 * repository of its code, and back. All is worked out first as the question and the steps it names,
 * and worked out again at the yes. Nothing is staged, committed or deleted.
 */

export interface CarryRequest {
  project: string;
  to: "repository" | "workspace";
  repository?: string;
  copy?: string;
  /** Neither list: only the line is set. */
  topics?: string[] | "all";
  decisions?: string[] | "all";
  /** On the way back, where the repository is not here: only the line is taken out. */
  withoutPages?: true;
  /** On the way back: the copy is taken although the default branch holds more, or otherwise. */
  asItIs?: true;
}

/** One write of a file, from the root, one file moved aside, or what a cut-off run left taken away. */
export type CarryStep = { file: string; text: string; was?: string } | { from: string; to: string; was: string } | { clear: string; was: string };

export interface CarryInput {
  request: CarryRequest;
  place: string;
  date: string;
  /** The question, word for word. */
  text: string;
  steps: CarryStep[];
}

const REQUEST_FIELDS = ["project", "to", "repository", "copy", "topics", "decisions", "withoutPages", "asItIs"];
const ASIDE = "_carried";

export function readCarryRequest(data: unknown): CarryRequest {
  const fault = (said: string): KnowledgeFault => new KnowledgeFault(said);
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw fault("Missing required: project, to");
  const request = data as Record<string, unknown>;
  const unknown = Object.keys(request).filter((field) => !REQUEST_FIELDS.includes(field));
  if (unknown.length > 0) throw fault(`knowledge-place does not take ${unknown.join(", ")} (allowed: ${REQUEST_FIELDS.join(", ")})`);
  if (typeof request.project !== "string" || (request.to !== "repository" && request.to !== "workspace")) throw fault("Missing required: project, and to as repository or workspace");
  for (const field of ["repository", "copy"]) if (request[field] !== undefined && typeof request[field] !== "string") throw fault(`${field} is a text`);
  const isList = (value: unknown, isName: (name: string) => boolean): boolean => value === undefined || value === "all" || (Array.isArray(value) && value.every((name) => typeof name === "string" && isName(name)));
  if (!isList(request.topics, isKebabCase)) throw fault('topics is "all" or a list of topic names');
  if (!isList(request.decisions, (name) => name === basename(name) && name.endsWith(".md"))) throw fault('decisions is "all" or a list of file names such as 2026-03-04-shop.md');
  for (const field of ["withoutPages", "asItIs"]) if (request[field] !== undefined && request[field] !== true) throw fault(`${field} is true or left out`);
  if (request.to === "repository" && request.repository === undefined) throw fault("Name the repository, as its folder under codebases/.");
  const others = request.to === "repository" ? ["withoutPages", "asItIs"] : ["repository", "topics", "decisions"];
  const wrong = others.filter((field) => request[field] !== undefined);
  if (wrong.length > 0) throw fault(`${wrong.join(", ")} is not taken on the way to the ${request.to}`);
  return request as unknown as CarryRequest;
}

/** A file that cannot be read is told by its path, which the error for a folder in its place does not hold. */
function readText(path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch (error) {
    throw Object.assign(error as NodeJS.ErrnoException, { path });
  }
}

const readIfThere = (path: string): string | undefined => (existsSync(path) ? readText(path) : undefined);
const markdownIn = async (folder: string): Promise<string[]> => (await readdir(folder).catch(() => [] as string[])).filter((name) => name.endsWith(".md")).sort();
const lineOf = (text: string, holds: (line: string) => boolean): number => text.split("\n").findIndex((line) => holds(line.replace(/\r$/, ""))) + 1;

/** What in a folder of the project is no plain file: a link would take along whatever it leads to. */
async function notPlain(folder: string, rel: (path: string) => string): Promise<string[]> {
  const found = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (found === undefined) return [];
  if (!found.isDirectory()) return [`${rel(folder)} is a link or no plain folder, so nothing is carried from it`];
  const entries = await readdir(folder, { withFileTypes: true });
  return entries
    .filter((entry) => !entry.isFile() && !(entry.isDirectory() && !entry.name.endsWith(".md")))
    .map((entry) => `${rel(join(folder, entry.name))} is a link or no plain file, so nothing is carried beside it`)
    .sort();
}

interface Plan {
  input: CarryInput;
  /** The top of the working copy that is written into, for the way there. */
  within?: string;
}

/** The stamp of one repository with its line of the fingerprint set, replaced or taken out; every other byte stays. */
function withCode(text: string, repository: string, code: string | undefined): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const start = text.indexOf(eol) + eol.length;
  const front = text.slice(start, text.indexOf(`${eol}---`, start));
  const verified = parseDocument(front, { logLevel: "error" }).get("verified");
  const stamp = isMap(verified) ? (verified.get(repository) as YAMLMap<Scalar, Scalar> | undefined) : undefined;
  if (stamp === undefined || !isMap(stamp) || stamp.items.length === 0) return text;
  const span = (node: unknown): [number, number] => {
    const [from, to] = (node as Node).range as [number, number, number];
    return [start + from, start + to];
  };
  const at = stamp.items.findIndex(({ key }) => String(key.value) === "code");
  const old: Pair<Scalar, Scalar | null> | undefined = stamp.items[at];
  const value = code === undefined ? "" : stringifyYaml(code).trim();
  const cut = (from: number, to: number, put = ""): string => text.slice(0, from) + put + text.slice(to);
  if (old !== undefined) {
    const [from, to] = span(old.value);
    if (code !== undefined) return cut(from, to, value);
    const keyAt = span(old.key)[0];
    if (stamp.flow) return at > 0 ? cut(span(stamp.items[at - 1].value)[1], to) : cut(keyAt, span(stamp.items[1]?.key ?? old.value)[stamp.items[1] ? 0 : 1]);
    return cut(text.lastIndexOf("\n", keyAt) + 1, text.indexOf("\n", to) + 1);
  }
  if (code === undefined) return text;
  const last = stamp.items[stamp.items.length - 1];
  const valueEnd = span(last.value)[1];
  if (stamp.flow) return cut(valueEnd, valueEnd, `, code: ${value}`);
  const keyAt = span(last.key)[0];
  const indent = text.slice(text.lastIndexOf("\n", keyAt) + 1, keyAt);
  const lineEnd = text.indexOf(eol, valueEnd);
  return cut(lineEnd, lineEnd, `${eol}${indent}code: ${value}`);
}

/** Anchors, tags and aliases say in the file what its values do not. */
function yamlMarkFault(text: string): string | undefined {
  const front = text.replace(/\r\n/g, "\n").split(/^---$/m)[1] ?? "";
  let at: number | undefined;
  visit(parseDocument(front, { logLevel: "error" }), (_key, node) => {
    // An empty head hands over no node at all.
    const { anchor, tag, source, range } = (node ?? {}) as { anchor?: string; tag?: string; source?: unknown; range?: [number, number, number] };
    const isAlias = typeof source === "string" && (node as { constructor: { name: string } }).constructor.name === "Alias";
    if (anchor !== undefined || tag !== undefined || isAlias) at ??= front.slice(0, range?.[0] ?? 0).split("\n").length;
  });
  return at === undefined ? undefined : `line ${at}: its frontmatter holds an anchor, a tag or an alias, which the question would not show`;
}

interface GoingPage {
  topic: string;
  text: string;
  /** What the question says of its code; absent for a page without code of this repository. */
  code?: string;
  faults: string[];
}

/** The code of a page that goes: the fingerprint of its sources at the commit its own stamp names, or why there is none. */
async function codeAtStamp(shared: SharedPlace, commit: string | undefined, paths: readonly string[]): Promise<{ code: string; isMoved: boolean } | { why: string }> {
  if (commit === undefined) return { why: "it carries no check of this repository" };
  const tip = await defaultBranch(shared.root);
  if (tip === null) return { why: "the repository has no default branch" };
  const found = await resolveCommit(shared.root, commit);
  if (found === null) return { why: `the commit ${commit} of its last check is not in this repository` };
  if (!(await isAncestor(shared.root, found, tip.sha))) return { why: `the commit ${commit} of its last check is not on ${tip.ref}` };
  const names = await namesAt(shared.root, found, paths);
  if (names === null || names.includes(null)) return { why: `the commit ${commit} of its last check lacked a source` };
  const now = await namesAt(shared.root, tip.sha, paths);
  return { code: fingerprintOf(names as string[]), isMoved: now === null || now.some((name, at) => name !== names[at]) };
}

async function goingPage(topic: string, original: string, shared: SharedPlace, codebasesDir: string, tree: string, links: LinkPlaces): Promise<GoingPage> {
  const shape = [...pageShapeFaults(original, topic, { repository: shared.repository }), ...readingFaults(original, topic)];
  const mark = yamlMarkFault(original);
  if (mark !== undefined) shape.push(mark);
  if (shape.length > 0) return { topic, text: original, faults: shape };
  const { page } = parsePage(original, topic, true);
  const faults = [
    ...linkFaults([...numbered(original), ...shownValues(original)], links),
    ...numbered(original).flatMap(([at, line]) => {
      const secret = secretIn(line);
      return secret === undefined ? [] : [`line ${at}: a statement has the form of a secret (${secret})`];
    }),
    ...(await nameFaults(codebasesDir, shared, [...Object.keys(page.sources), ...Object.keys(page.verified)])),
  ];
  const paths = page.sources[shared.repository] ?? [];
  if (paths.length === 0) return { topic, text: withCode(original, shared.repository, undefined), faults };

  const read = await readSources(shared.root, tree, paths);
  if (read === null) faults.push("git cannot give the names of the files of the repository");
  for (const path of paths) {
    const without = isSecretFileName(basename(path)) ? { reason: "is a file of the list of secrets files", mended: undefined } : read?.none.get(path);
    // A mark or a filter is of the copy, and a file that is gone only makes the page stale: the code comes from a commit.
    if (without === undefined || without.mended || without.reason === "is not held by the copy" || without.reason === NOTHING_KEPT) continue;
    faults.push(`line ${lineOf(original, (line) => line.trim().endsWith(path))}: the source "${path}" ${without.reason}`);
  }
  const found = await codeAtStamp(shared, page.verified[shared.repository]?.commit, paths);
  const code = "code" in found ? found.code : undefined;
  const text = withCode(original, shared.repository, code);
  if (parsePage(text, topic, true).page.verified[shared.repository]?.code !== code) faults.push("the line of its fingerprint cannot be put into its stamp; propose the page again");
  const said = "why" in found ? `not checked until it is proposed again, because ${found.why}` : found.isMoved ? "moved on since its last check, so it is stale" : "as at its last check";
  return { topic, text, code: `Code: ${said}.`, faults };
}

/** A page in the repository already that names it by the name of another developer's clone. */
async function otherNameFaults(shared: SharedPlace, topics: readonly string[]): Promise<string[]> {
  const faults: string[] = [];
  for (const topic of topics) {
    const text = readIfThere(join(shared.folder, KNOWLEDGE_DIR, `${topic}.md`)) ?? "";
    const { verified } = parsePage(text, topic, true).page;
    for (const [name, stamp] of Object.entries(verified)) {
      if (name === shared.repository) continue;
      if (stamp.code === undefined && (await resolveCommit(shared.clone, stamp.commit)) === null) continue;
      const at = lineOf(text, (line) => line.trim().startsWith(`${name}:`));
      faults.push(`${topic}.md, line ${at}: its sources name this repository codebases/${name}, so every developer's clone has to be codebases/${name} and not codebases/${shared.repository}`);
    }
  }
  return faults;
}

const freeAside = (folder: string, date: string): string => {
  let aside = join(folder, ASIDE, date);
  for (let round = 2; existsSync(aside); round++) aside = join(folder, ASIDE, `${date}-${round}`);
  return aside;
};

const bulletOf = (index: string, topic: string): string | undefined => {
  const entry = parseIndex(index).entries.find((one) => one.topic === topic);
  return entry === undefined ? undefined : index.split("\n").find((line) => line.includes(`](${entry.target})`));
};

const countOf = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The names asked for among those that are here or there already; a name in neither place is refused. */
function asked(wanted: string[] | "all" | undefined, ours: readonly string[], theirs: readonly string[], kind: string): string[] {
  if (wanted === undefined) return [];
  if (wanted === "all") return [...ours];
  const unknown = wanted.filter((name) => !ours.includes(name) && !theirs.includes(name));
  if (unknown.length > 0) throw new KnowledgeFault(`No ${kind} of the project is named ${unknown.join(", ")}.`);
  return [...new Set(wanted)];
}

/** The steps that clear what a cut-off run left, and what the question says of them. */
async function clearing(projectDir: string, shared: string | undefined, rel: (path: string) => string): Promise<{ steps: CarryStep[]; said: string[] }> {
  const found = await leftOvers(projectDir, shared === undefined ? [] : [shared]);
  return {
    steps: found.map((file) => ({ clear: rel(file), was: readText(file) })),
    said: found.length === 0 ? [] : [`Left by a run that was cut off, and cleared: ${found.map(rel).join(", ")}`],
  };
}

async function planIn(request: CarryRequest, places: ProposePlaces, date: string): Promise<Plan> {
  const { project } = request;
  const projectDir = join(places.projectsDir, project);
  const repository = repositoryName(request.repository as string);
  if (repository === "." || hasUnseen(repository) || /[\s:\\]/.test(repository) || repositoryDir("codebases", repository) === null) throw new KnowledgeFault(`"${request.repository}" is no folder under codebases/`);
  const line = sharedLine(projectDir, project);
  if (line !== null && line !== repository) throw new KnowledgeFault(`The pages of ${project} are shared in codebases/${line} already; carry them back before they go elsewhere.`);
  const shared = await sharedPlaceAt(places, repository, request.copy);
  if (!shared.cloned) throw new KnowledgeFault(`codebases/${repository} is not cloned, so nothing can be carried into it.`);

  const rel = (path: string): string => repoRelative(places, path);
  const [ownPages, ownRecords] = [join(projectDir, KNOWLEDGE_DIR), join(projectDir, DECISIONS_DIR)];
  const [pagesThere, recordsThere] = [join(shared.folder, KNOWLEDGE_DIR), join(shared.folder, DECISIONS_DIR)];
  if (request.topics !== undefined || request.decisions !== undefined) {
    const odd = [...(await notPlain(ownPages, rel)), ...(await notPlain(ownRecords, rel))];
    if (odd.length > 0) throw new KnowledgeFault(odd.join("\n"));
  }
  const [mine, theirs, myRecords, theirRecords] = [await topicsAt(ownPages), await topicsAt(pagesThere), await markdownIn(ownRecords), await markdownIn(recordsThere)];
  const topics = asked(request.topics, mine, theirs, "page");
  const records = asked(request.decisions, myRecords, theirRecords, "decision");
  const going = topics.filter((topic) => mine.includes(topic));
  const goingRecords = records.filter((name) => myRecords.includes(name));

  const coming = new Set([...going.map((topic) => join(pagesThere, `${topic}.md`)), ...goingRecords.map((name) => join(recordsThere, name))].map((path) => resolve(path)));
  const linksFrom = (from: string): LinkPlaces => ({ root: shared.root, folder: shared.folder, from, coming });
  const tree = await treeOfFiles(shared.root);
  if (tree === null) throw new KnowledgeFault(`git cannot give the names of the files of ${repository}, so nothing can be carried into it.`);

  const faults = await otherNameFaults(shared, theirs);
  const steps: CarryStep[] = [];
  const passed: string[] = [];
  /** A file that goes: written where nothing is, passed over where the same text is, refused where another is. */
  const go = (path: string, text: string): boolean => {
    const there = readIfThere(path);
    if (there === undefined) steps.push({ file: rel(path), text });
    else if (there === text) passed.push(rel(path));
    else faults.push(`${rel(path).slice(rel(path).indexOf(`${SHARED_FOLDER}/`))} is there with another text`);
    return there === undefined;
  };

  const decisionSaid: string[] = [];
  const writtenRecords: string[] = [];
  const decisionTexts: [string, [number, string][]][] = [];
  for (const name of goingRecords) {
    const file = join(ownRecords, name);
    const text = readText(file);
    faults.push(...linkFaults(numbered(text), linksFrom(recordsThere)).map((fault) => `${name}, ${fault}`));
    if (hasUnseen(name)) faults.push(`${name.replace(UNSEEN, signNumber)}: its name holds a character nobody sees`);
    for (const [at, content] of numbered(text)) {
      const sign = unseenSign(content.replace(/\r$/, ""));
      if (sign !== undefined) faults.push(`${name}, line ${at} holds a character nobody sees (${sign})`);
    }
    for (const [at, content] of numbered(text)) if (secretIn(content) !== undefined) faults.push(`${name}, line ${at}: the form of a secret (${secretIn(content)})`);
    if (!go(join(recordsThere, name), text)) continue;
    writtenRecords.push(name);
    const title = /^#\s+(.+?)\r?$/m.exec(text)?.[1] ?? name;
    decisionSaid.push(`Decision ${name}: ${title}, ${countOf(text.replace(/\n$/, "").split("\n").length, "line")}. Read it whole before you say yes: ${rel(file)}`);
    decisionSaid.push(...shownHidden(text).map(([at, comment]) => `Not drawn where the page is shown, in decision ${name}, line ${at}: ${comment}`));
    decisionTexts.push([`decision ${name}`, numbered(text)]);
  }

  const ownIndexFile = join(ownPages, INDEX_FILE);
  const ownIndex = readIfThere(ownIndexFile);
  const answers = new Map(parseIndex(ownIndex ?? "").entries.map(({ topic, answer }) => [topic, answer]));
  const pages: (GoingPage & { title: string })[] = [];
  for (const topic of going) {
    if (hasUnseen(topic)) faults.push(`${topic.replace(UNSEEN, signNumber)}.md: its name holds a character nobody sees`);
    const original = readText(join(ownPages, `${topic}.md`));
    const made = await goingPage(topic, original, shared, places.codebasesDir, tree, linksFrom(pagesThere));
    faults.push(...made.faults.map((fault) => `${topic}.md, ${fault}`));
    pages.push({ ...made, title: parsePage(made.text, topic, true).page.title });
  }
  const written = pages.filter(({ topic, text }) => go(join(pagesThere, `${topic}.md`), text));

  const indexPath = join(pagesThere, INDEX_FILE);
  const indexWas = readIfThere(indexPath);
  let indexLines: [number, string][] = [];
  let indexSaid: string[] = [];
  if (pages.length > 0) {
    const standing = theirs.filter((topic) => !going.includes(topic)).map((topic) => ({ topic, title: parsePage(readText(join(pagesThere, `${topic}.md`)), topic).page.title }));
    const made = pages.map(({ topic, title }) => ({ topic, title, answer: answers.get(topic) || undefined }));
    const text = indexText(indexWas, () => sharedIndex(repository, standing, undefined), made, true);
    if (text !== indexWas) {
      indexLines = comingLines(indexWas, text);
      for (const [at, content] of indexLines) {
        if (content.includes("<!--") || hasUnseen(content.replace(/\r$/, ""))) faults.push(`${INDEX_FILE}, line ${at} holds what nobody would see`);
        if (secretIn(content) !== undefined) faults.push(`${INDEX_FILE}, line ${at}: the form of a secret (${secretIn(content)})`);
      }
      faults.push(...linkFaults(indexLines, linksFrom(pagesThere)).map((fault) => `${INDEX_FILE}, ${fault}`));
      steps.push({ file: rel(indexPath), text, ...(indexWas === undefined ? {} : { was: indexWas }) });
      const gone = indexWas === undefined ? [] : comingLines(text, indexWas).map(([, content]) => content);
      indexSaid = [...(gone.length === 0 ? [] : ["", "The index, the lines that go:", ...gone]), "", "The index, the lines that come:", ...indexLines.map(([, content]) => content)];
    }
  }
  if (faults.length > 0) throw new KnowledgeFault([...new Set(faults)].join("\n"));

  const readme = join(shared.folder, "README.md");
  const readmeText = `# ${basename(repository)}\n\nWhat is known of the project whose code lies here: knowledge pages in knowledge/, decisions in decisions/. Everybody who can read the repository reads it.\n`;
  // A run stopped just before it left everything else there, so it is not only a new write that asks for it.
  const isReadmeNew = (steps.length > 0 || going.length + goingRecords.length > 0) && !existsSync(readme);
  if (isReadmeNew) steps.push({ file: rel(readme), text: readmeText });

  const projectFile = join(projectDir, "project.md");
  const projectText = readText(projectFile);
  if (line === null) steps.push({ file: rel(projectFile), text: withSharedLine(projectText, repository), was: projectText });

  const asideSaid: string[] = [];
  const asidePages = freeAside(ownPages, date);
  const laid: string[] = [];
  if (ownIndex !== undefined && request.topics !== undefined) {
    // Also the lines a run that was cut off left behind, of pages that went.
    const goes = new Set(parseIndex(ownIndex).entries.filter(({ topic }) => topics.includes(topic) || (theirs.includes(topic) && !mine.includes(topic))).map(({ target }) => `](${target})`));
    const trimmed = ownIndex.split("\n").filter((content) => ![...goes].some((target) => content.includes(target))).join("\n");
    if (trimmed !== ownIndex) {
      steps.push({ file: rel(join(asidePages, INDEX_FILE)), text: ownIndex }, { file: rel(ownIndexFile), text: trimmed, was: ownIndex });
      laid.push(INDEX_FILE);
    }
  }
  const aside = (from: string, folder: string): void => void steps.push({ from: rel(from), to: rel(join(folder, basename(from))), was: readText(from) });
  for (const topic of going) aside(join(ownPages, `${topic}.md`), asidePages);
  laid.push(...going.map((topic) => `${topic}.md`));
  if (laid.length > 0) asideSaid.push(`Laid aside in ${rel(asidePages)}/: ${laid.join(", ")}`);
  const asideRecords = freeAside(ownRecords, date);
  for (const name of goingRecords) aside(join(ownRecords, name), asideRecords);
  if (goingRecords.length > 0) asideSaid.push(`Laid aside in ${rel(asideRecords)}/: ${goingRecords.join(", ")}`);

  const left = await clearing(projectDir, shared.folder, rel);
  steps.unshift(...left.steps);
  if (steps.length === 0) throw new KnowledgeFault(`There is nothing to do: the line is there and nothing named is left to carry.`);

  const isCarrying = going.length + goingRecords.length > 0;
  const isClearingOnly = !isCarrying && line !== null;
  const where = `codebases/${repository}`;
  const listed = listedWords(
    places.rootDir,
    [
      ...decisionTexts,
      ...written.map(({ topic, text }): [string, [number, string][]] => [`${topic}.md`, shownValues(text)]),
      ["the index", indexLines],
      ["README.md", isReadmeNew ? numbered(readmeText) : []],
    ],
    [...written.map(({ topic }) => `${topic}.md`), ...writtenRecords],
  );
  const text = [
    `${isCarrying ? `These pages go into the repository ${where}, into` : `The pages of ${project} are read from the repository ${where}, from its`} docs/project/${shared.copy === undefined ? "" : ` of the working copy ${rel(shared.copy)}`}. Everybody who can read the repository reads these pages, and so do colleagues who read a copy of them.`,
    isCarrying
      ? `Carry ${countOf(going.length, "page")} and ${countOf(goingRecords.length, "decision")} of ${project}, from ${places.place} into the repository. One yes does all of it; name what should stay.`
      : `${isClearingOnly ? "Clear what a run that was cut off left behind." : `Set the line by which the pages of ${project} are read from the repository.`} No file of yours is carried.`,
    ...written.flatMap(({ topic, text: page, code }) => ["", ...pageText({ file: `${topic}.md`, text: page }, answers, true), ...(code === undefined ? [] : [code])]),
    ...(decisionSaid.length === 0 ? [] : ["", ...decisionSaid]),
    ...indexSaid,
    "",
    ...(passed.length === 0 ? [] : [`There already with the same text: ${passed.join(", ")}`]),
    ...(isReadmeNew ? [`New: ${rel(readme)}, which says what the folder holds:`, ...readmeText.trimEnd().split("\n")] : []),
    ...asideSaid,
    ...left.said,
    ...(line === null ? [`The line set in ${rel(projectFile)}: **Shared pages**: ${repository}`] : []),
    ...(isCarrying ? ["", ...listedText(listed)] : []),
    "",
    `Every developer's clone has to be ${where}, under that name.`,
    ...(!isCarrying
      ? []
      : shared.copy === undefined
        ? [`The files are written into ${where}, and nothing is staged or committed. validate counts a new file once it is staged. Others get them once they are merged and pulled; here they count as they lie there, so a branch without them lacks them.`]
        : ["The files are written into the working copy, and nothing is staged or committed. validate counts a new file once it is staged. Answers here lack these pages until they are merged and pulled."]),
  ].join("\n");
  return { input: { request, place: places.place, date, text, steps }, within: shared.root };
}

/** The pages, index and decisions that the default branch, as last fetched, holds and the copy lacks or has otherwise. No network is asked. */
async function behind(shared: SharedPlace): Promise<{ ref: string; files: string[] } | null> {
  const tip = await defaultBranch(shared.root);
  if (tip === null) return null;
  const folders = [KNOWLEDGE_DIR, DECISIONS_DIR].map((folder) => `${SHARED_FOLDER}/${folder}`);
  const listed = await git(shared.root, ["ls-tree", "-z", "--name-only", tip.sha, "--", ...folders.map((folder) => `${folder}/`)]);
  if (listed === null) throw new KnowledgeFault(`git cannot say what ${tip.ref} holds, so it is not known whether the copy has all of it. To take the copy as it is, give asItIs.`);
  const files: string[] = [];
  const unix = (text: string): string => text.replace(/\r\n/g, "\n");
  for (const path of listed.split("\0")) {
    const name = basename(path);
    if (!name.endsWith(".md") || (dirname(path) === folders[0] && name.startsWith("_"))) continue;
    const here = readIfThere(join(shared.root, path));
    if (here === undefined) files.push(`${path} is lacking`);
    else if (unix(here) !== unix((await textAt(shared.root, tip.sha, path)) ?? "")) files.push(`${path} has other text`);
  }
  return { ref: tip.ref, files: files.sort() };
}

async function planBack(request: CarryRequest, places: ProposePlaces, date: string): Promise<Plan> {
  const { project, withoutPages } = request;
  const projectDir = join(places.projectsDir, project);
  const repository = sharedLine(projectDir, project);
  if (repository === null) throw new KnowledgeFault(`${project} has no shared pages, so there is nothing to carry back.`);
  const rel = (path: string): string => repoRelative(places, path);
  const faults: string[] = [];
  const steps: CarryStep[] = [];
  const copied: string[] = [];
  const leftBehind: string[] = [];

  if (withoutPages !== true) {
    const shared = await sharedPlaceAt(places, repository, request.copy);
    const missing = !shared.cloned ? `codebases/${repository} is not cloned` : !existsSync(shared.folder) ? `codebases/${repository} has no ${SHARED_FOLDER}/` : undefined;
    if (missing !== undefined) throw new KnowledgeFault(`${missing}, so the pages cannot be copied. To take only the line out, give withoutPages.`);
    await assertPlainFolder(places, shared.root);
    const lacking = await behind(shared).catch((error: unknown) => {
      if (request.asItIs !== true || !(error instanceof KnowledgeFault)) throw error;
      return null;
    });
    if (lacking !== null && lacking.files.length > 0) {
      const said = `The default branch, ${lacking.ref}, as last fetched, holds what the copy lacks or has otherwise: ${lacking.files.join("; ")}`;
      if (request.asItIs !== true) throw new KnowledgeFault(`${said}. Nothing was changed. Take the default branch into the copy and pull, then ask again; or, to take the copy as it is, give asItIs.`);
      leftBehind.push(`Taken as the copy has it. ${said}`);
    }
    for (const folder of [KNOWLEDGE_DIR, DECISIONS_DIR]) {
      const from = join(shared.folder, folder);
      const names = folder === KNOWLEDGE_DIR ? (await topicsAt(from)).map((topic) => `${topic}.md`) : await markdownIn(from);
      for (const name of names) {
        const [text, path] = [readText(join(from, name)), join(projectDir, folder, name)];
        const there = readIfThere(path);
        if (there !== undefined && there !== text) faults.push(`${rel(path)} is there with another text than in the repository`);
        if (there !== undefined) continue;
        steps.push({ file: rel(path), text });
        copied.push(rel(path));
      }
    }
    const theirs = readIfThere(join(shared.folder, KNOWLEDGE_DIR, INDEX_FILE));
    if (theirs !== undefined) {
      const path = join(projectDir, KNOWLEDGE_DIR, INDEX_FILE);
      const was = readIfThere(path);
      let text = was ?? theirs;
      const missingLines: string[] = [];
      for (const { topic, title, answer } of was === undefined ? [] : parseIndex(theirs).entries) {
        const coming = bulletOf(theirs, topic) ?? indexBullet(topic, title || titleFromTopic(topic), answer);
        const standing = bulletOf(text, topic);
        if (standing === undefined) missingLines.push(coming);
        else text = text.split("\n").map((content) => (content === standing ? coming : content)).join("\n");
      }
      if (missingLines.length > 0) text = withBullets(text, missingLines);
      if (text !== was) {
        steps.push({ file: rel(path), text, ...(was === undefined ? {} : { was }) });
        copied.push(rel(path));
      }
    }
  }
  if (faults.length > 0) throw new KnowledgeFault(faults.join("\n"));
  const left = await clearing(projectDir, undefined, rel);
  steps.unshift(...left.steps);

  const projectFile = join(projectDir, "project.md");
  const projectText = readText(projectFile);
  steps.push({ file: rel(projectFile), text: withoutSharedLine(projectText), was: projectText });
  const text = [
    `Carry what is known of ${project} back into ${places.place}. Nothing in the repository codebases/${repository} is touched, staged or changed, and what lies there stays there for whoever reads it.`,
    withoutPages === true ? "No page is copied: only the line is taken out." : copied.length === 0 ? "Everything is there already." : `Copied into the project's folder: ${copied.join(", ")}`,
    ...leftBehind,
    ...left.said,
    `The line taken out of ${rel(projectFile)}: **Shared pages**: ${repository}`,
  ].join("\n");
  return { input: { request, place: places.place, date, text, steps } };
}

async function plan(data: unknown, places: ProposePlaces, date: string): Promise<Plan> {
  const request = readCarryRequest(data);
  if (!(await projectExists(places.projectsDir, request.project))) throw new KnowledgeFault(`Project "${request.project}" not found`);
  const made = await (request.to === "repository" ? planIn : planBack)(request, places, date).catch((error: NodeJS.ErrnoException) => {
    if (error.code === undefined || error.path === undefined) throw error;
    throw new KnowledgeFault(`${repoRelative(places, error.path)} cannot be read (${error.code}), so nothing is carried and nothing was changed.`);
  });
  const { length } = made.input.text;
  if (length > QUESTION_LIMIT) throw new KnowledgeFault(`The question is ${length} characters, and it holds ${QUESTION_LIMIT}: carry fewer pages and decisions at a time.`);
  return made;
}

/** The question and the steps; nothing is written. */
export const planCarry = async (data: unknown, places: ProposePlaces, date = new Date().toISOString().slice(0, 10)): Promise<CarryInput> => (await plan(data, places, date)).input;

/** One step, with how it is undone noted before it is taken. */
function take(step: CarryStep, rootDir: string, within: string | undefined, undo: (() => void)[]): void {
  if ("clear" in step) {
    const left = resolve(rootDir, step.clear);
    undo.push(() => writePlain(left, step.was));
    rmSync(left, { force: true });
    return;
  }
  const target = resolve(rootDir, "file" in step ? step.file : step.to);
  const made: string[] = [];
  for (let missing = dirname(target); !existsSync(missing); missing = dirname(missing)) made.push(missing);
  undo.push(() => {
    for (const folder of made) if (existsSync(folder)) rmdirSync(folder);
  });
  mkdirSync(dirname(target), { recursive: true });
  const place = { mark: BESIDE_MARK, ...(within !== undefined && target.startsWith(`${resolve(within)}/`) ? { within } : {}) };
  if ("from" in step) {
    const from = resolve(rootDir, step.from);
    renameSync(from, target);
    undo.push(() => renameSync(target, from));
    return;
  }
  const { text, was } = step;
  if (was === undefined && existsSync(target)) throw new Error(`${step.file} is there already`);
  undo.push(was === undefined ? () => rmSync(target, { force: true }) : () => replacePlain(target, was, place));
  replacePlain(target, text, place);
  if (readFileSync(target, "utf-8") !== text) throw new Error(`${step.file} does not read back as it was written`);
}

/**
 * Do what the person said yes to. The new files come first, then the line, then what is laid aside, so
 * that a run cut off by force is silent only while the workspace's pages still count.
 */
export async function keepCarry(input: CarryInput, rootDir: string, projectDir: string | undefined, before?: () => void): Promise<{ project: string; written: string[]; laidAside: string[] }> {
  const { project } = input.request;
  if (projectDir === undefined) throw new KnowledgeFault(`Project "${project}" not found`);
  const changed = (why: string): KnowledgeFault => new KnowledgeFault(`Nothing was kept, since the question something changed: ${why}. Ask again and show the person the new question.`);
  const roots: KnowledgeRoots = { rootDir, projectsDir: dirname(projectDir), codebasesDir: join(rootDir, "codebases") };
  const again = await plan(input.request, { ...roots, place: input.place }, input.date).catch((error: unknown) => {
    throw changed((error as Error).message);
  });
  if (again.input.text !== input.text || JSON.stringify(again.input.steps) !== JSON.stringify(input.steps)) throw changed("a file, the line or the copy is not as it was");
  const undo: (() => void)[] = [];
  try {
    for (const step of again.input.steps) {
      before?.();
      take(step, rootDir, again.within, undo);
    }
  } catch (error) {
    for (const back of undo.reverse()) back();
    throw new KnowledgeFault(`Nothing was kept: ${(error as Error).message}`);
  }
  return {
    project,
    written: again.input.steps.flatMap((step) => ("file" in step ? [step.file] : [])),
    laidAside: again.input.steps.flatMap((step) => ("from" in step ? [step.to] : [])),
  };
}

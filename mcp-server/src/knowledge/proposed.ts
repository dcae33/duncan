import { bulletStatements, fingerprintFault, pageSectionLines, parseIndex, parsePage, type KnowledgePage, type PageSection } from "./page.js";

/** What a proposal of knowledge holds and what the person reads of it, made from the files as they were and as they will be; it loads little, since the hook that asks the person reads it. */

export interface ProposedFile {
  /** From the root, forward slashes. */
  file: string;
  text: string;
  /** The whole text it has; absent for a new file. */
  was?: string;
  /** The entries of its old list of connected projects that are told nowhere; absent when there are none. */
  heldBack?: number[];
}

export interface KnowledgeInput {
  project: string;
  /** The workspace with its boundary, as the person is told it. */
  place: string;
  /** The day the pages are stamped with. */
  date: string;
  /** For shared pages alone: where they go, and the lines of the list of words that must not leave that were met, or null for no list. */
  shared?: { repository: string; copy?: string; listed: string[] | null };
  /** The pages, and the index last. */
  files: ProposedFile[];
}

/** The lines a text has that the one before it had not, each with its number; blank lines are nothing. */
export function comingLines(was: string | undefined, text: string): [number, string][] {
  const standing = new Map<string, number>();
  for (const line of (was ?? "").split("\n")) standing.set(line, (standing.get(line) ?? 0) + 1);
  return text.split("\n").flatMap((line, at): [number, string][] => {
    const held = standing.get(line) ?? 0;
    if (held > 0) standing.set(line, held - 1);
    return held > 0 || line.trim() === "" ? [] : [[at + 1, line]];
  });
}

const INDEX = /\/INDEX\.md$/;

/** Each section as the person reads its name. */
const SAID_AS: readonly (readonly [PageSection, string])[] = [
  ["Current truth", "How it works now"],
  ["Common confusions", "Often misread"],
  ["Where in code", "Where in code"],
  ["Why", "Why"],
  ["Changes", "Noted as changed"],
];

const statementsIn = (text: string | undefined, section: PageSection): string[] => (text === undefined ? [] : bulletStatements(pageSectionLines(text).get(section) ?? []));

/** Each connection on one line, so that nothing in a name can pass for a line of the question. */
const connectionsIn = (page: KnowledgePage, heldBack: readonly number[] = []): { written: string; said: string }[] =>
  (page.connects ?? []).map(({ project, how, entry }) => {
    const written = `${project.replace(/\s+/g, " ")}: ${how}`;
    return { written, said: heldBack.includes(entry) ? `entry ${entry} of the page as it stands, a connection that is told nowhere` : written };
  });

/** Compared as written, so that an entry that stays is not said to go and come because it is told nowhere. */
const notAmong = (ones: ReturnType<typeof connectionsIn>, others: ReturnType<typeof connectionsIn>): string[] =>
  ones.filter(({ written }) => others.every((other) => other.written !== written)).map(({ said }) => said);

/** Each source with its part of the fingerprint, since that comes into the file too. */
function sourcesSaid(paths: readonly string[], code: string | undefined): readonly string[] {
  if (fingerprintFault(code, paths.length) !== undefined) return paths;
  const parts = (code as string).split("-");
  return paths.map((path, at) => `${path} (${parts[at]})`);
}

export function pageText({ file, text, was, heldBack }: ProposedFile, answers: ReadonlyMap<string, string>, isShared: boolean): string[] {
  const topic = file.slice(file.lastIndexOf("/") + 1, -".md".length);
  const { page } = parsePage(text, topic, isShared);
  const lines = [`${was === undefined ? "New page" : "Changed page"} ${topic}: ${page.title}`];
  const answer = answers.get(topic);
  if (answer !== undefined && answer !== "") lines.push(`In one line: ${answer}`);
  // Others read a shared page whole, so its other names, its sources and what stays are shown too.
  if (isShared && page.aliases.length > 0) lines.push(`Other names: ${page.aliases.join("; ")}`);
  let isChanged = was === undefined;
  for (const [section, name] of SAID_AS) {
    const [before, after] = [statementsIn(was, section), statementsIn(text, section)];
    const comes = after.filter((statement) => !before.includes(statement));
    const goes = before.filter((statement) => !after.includes(statement));
    if (section !== "Changes" && comes.length + goes.length > 0) isChanged = true;
    if (goes.length > 0) lines.push(`${name}, no longer:`, ...goes.map((statement) => `- ${statement}`));
    if (comes.length > 0) lines.push(`${name}${was === undefined ? "" : ", from now on"}:`, ...comes.map((statement) => `- ${statement}`));
    const stays = after.filter((statement) => before.includes(statement));
    if (isShared && stays.length > 0) lines.push(`${name}, stays as it is:`, ...stays.map((statement) => `- ${statement}`));
  }
  const [before, after] = [was === undefined ? [] : connectionsIn(parsePage(was, topic).page, heldBack), connectionsIn(page)];
  const [comes, goes] = [notAmong(after, before), notAmong(before, after)];
  if (comes.length + goes.length > 0) isChanged = true;
  if (goes.length > 0) lines.push("Connected projects, no longer:", ...goes.map((connection) => `- ${connection}`));
  if (comes.length > 0) lines.push(`Connected projects${was === undefined ? "" : ", from now on"}:`, ...comes.map((connection) => `- ${connection}`));
  if (!isChanged) lines.push("Its statements stay as they are and were checked again.");
  if (isShared) for (const [repository, paths] of Object.entries(page.sources)) lines.push(`Sources: ${repository}: ${sourcesSaid(paths, page.verified[repository]?.code).join(", ")}`);
  const stamps = Object.entries(page.verified).map(([repository, { commit, date }]) => `${repository} at ${commit}${isShared ? ` on ${date}` : ""}`);
  if (stamps.length > 0) lines.push(`Checked against: ${stamps.join(", ")}`);
  return lines;
}

function indexText(index: ProposedFile | undefined): string[] {
  if (index === undefined) return [];
  const comes = comingLines(index.was, index.text).map(([, line]) => line);
  const goes = index.was === undefined ? [] : comingLines(index.text, index.was).map(([, line]) => line);
  return [...(goes.length === 0 ? [] : ["", "The index, the lines that go:", ...goes]), ...(comes.length === 0 ? [] : ["", "The index, the lines that come:", ...comes])];
}

export function listedText(listed: string[] | null): string[] {
  if (listed === null) return ["There is no list of words that must not leave (.ai/deny-list.yaml)."];
  if (listed.length === 0) return ["No word of the list of words that must not leave was found."];
  return ["Words that must not leave were found (.ai/deny-list.yaml):", ...listed];
}

/** The whole of what one yes keeps. */
export function knowledgeText({ project, place, date, shared, files }: KnowledgeInput): string {
  const pages = files.filter(({ file }) => !INDEX.test(file));
  const index = files.find(({ file }) => INDEX.test(file));
  const answers = new Map((index === undefined ? [] : parseIndex(index.text).entries).map(({ topic, answer }) => [topic, answer]));
  const fresh = pages.filter(({ was }) => was === undefined).length;
  const counted = [...(fresh > 0 ? [`${fresh} new`] : []), ...(pages.length > fresh ? [`${pages.length - fresh} changed`] : [])].join(" and ");
  const noun = pages.length === 1 ? "page" : "pages";
  const first =
    shared === undefined
      ? `Keep what is known of ${project} in its knowledge base, in ${place}: ${counted} ${noun}, dated ${date}. One yes keeps all of it; name a page to leave it out.`
      : `These pages go into the repository codebases/${shared.repository}, into docs/project/${shared.copy === undefined ? "" : ` of the working copy ${shared.copy}`}. Everybody who can read the repository reads these pages, and so do colleagues who read a copy of them.\nKeep what is known of ${project}: ${counted} ${noun}, dated ${date}. One yes keeps all of it; name a page to leave it out.`;
  return [
    first,
    ...pages.flatMap((page) => ["", ...pageText(page, answers, shared !== undefined)]),
    ...(shared === undefined ? [] : [...indexText(index), "", ...listedText(shared.listed)]),
    "",
    `Files: ${files.map(({ file, was }) => `${file}${was === undefined ? " (new)" : ""}`).join(", ")}`,
  ].join("\n");
}

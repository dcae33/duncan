import { bulletStatements, pageSectionLines, parseIndex, parsePage, type KnowledgePage, type PageSection } from "./page.js";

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
  /** The pages, and the index last. */
  files: ProposedFile[];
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

function pageText({ file, text, was, heldBack }: ProposedFile, answers: ReadonlyMap<string, string>): string[] {
  const topic = file.slice(file.lastIndexOf("/") + 1, -".md".length);
  const { page } = parsePage(text, topic);
  const lines = [`${was === undefined ? "New page" : "Changed page"} ${topic}: ${page.title}`];
  const answer = answers.get(topic);
  if (answer !== undefined && answer !== "") lines.push(`In one line: ${answer}`);
  let isChanged = was === undefined;
  for (const [section, name] of SAID_AS) {
    const [before, after] = [statementsIn(was, section), statementsIn(text, section)];
    const comes = after.filter((statement) => !before.includes(statement));
    const goes = before.filter((statement) => !after.includes(statement));
    if (section !== "Changes" && comes.length + goes.length > 0) isChanged = true;
    if (goes.length > 0) lines.push(`${name}, no longer:`, ...goes.map((statement) => `- ${statement}`));
    if (comes.length > 0) lines.push(`${name}${was === undefined ? "" : ", from now on"}:`, ...comes.map((statement) => `- ${statement}`));
  }
  const [before, after] = [was === undefined ? [] : connectionsIn(parsePage(was, topic).page, heldBack), connectionsIn(page)];
  const [comes, goes] = [notAmong(after, before), notAmong(before, after)];
  if (comes.length + goes.length > 0) isChanged = true;
  if (goes.length > 0) lines.push("Connected projects, no longer:", ...goes.map((connection) => `- ${connection}`));
  if (comes.length > 0) lines.push(`Connected projects${was === undefined ? "" : ", from now on"}:`, ...comes.map((connection) => `- ${connection}`));
  if (!isChanged) lines.push("Its statements stay as they are and were checked again.");
  const stamps = Object.entries(page.verified).map(([repository, { commit }]) => `${repository} at ${commit}`);
  if (stamps.length > 0) lines.push(`Checked against: ${stamps.join(", ")}`);
  return lines;
}

/** The whole of what one yes keeps. */
export function knowledgeText({ project, place, date, files }: KnowledgeInput): string {
  const pages = files.filter(({ file }) => !INDEX.test(file));
  const index = files.find(({ file }) => INDEX.test(file));
  const answers = new Map((index === undefined ? [] : parseIndex(index.text).entries).map(({ topic, answer }) => [topic, answer]));
  const fresh = pages.filter(({ was }) => was === undefined).length;
  const counted = [...(fresh > 0 ? [`${fresh} new`] : []), ...(pages.length > fresh ? [`${pages.length - fresh} changed`] : [])].join(" and ");
  return [
    `Keep what is known of ${project} in its knowledge base, in ${place}: ${counted} ${pages.length === 1 ? "page" : "pages"}, dated ${date}. One yes keeps all of it; name a page to leave it out.`,
    ...pages.flatMap((page) => ["", ...pageText(page, answers)]),
    "",
    `Files: ${files.map(({ file, was }) => `${file}${was === undefined ? " (new)" : ""}`).join(", ")}`,
  ].join("\n");
}

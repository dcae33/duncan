import { basename, join, posix } from "node:path";
import { knowledgeLine, sharedReminder, taskFileMeetsSource, workIn, type KnowledgeLine } from "./intersect.js";
import { isGitTopLevel, repoRelative, type KnowledgeRoots } from "./layout.js";
import { decisionsOf, pagesOf, readPlaces } from "./place.js";
import { stem, tokens } from "./words.js";
import { readInstallText } from "../utils/plain-read.js";

/** What a project's knowledge base says nothing of yet: topics taken from the spec of a piece of work, its decisions and the folders it changed. It names them and writes nothing. */

/** More than this is a day's writing and no end of a piece of work. */
export const MOST_TOPICS = 5;

export interface LackingTopic {
  topic: string;
  /** What the page would rest on: records from the root, or folders of the code. */
  from: string[];
}

export interface FinishedWork {
  files: readonly string[];
  /** The plan with what it says of its spec and decisions. */
  plan?: string;
  /** The day the work began; the decisions taken since belong to it. */
  since?: string;
}

/** Folders that say how code is laid out and not what it does. */
const LAYOUT_FOLDERS = new Set(["src", "lib", "app", "apps", "packages", "test", "tests", "__tests__", "spec", "specs", "docs", "dist", "build", "scripts", "assets", "public", "utils", "helpers", "common", "shared", "core", "main", "index"]);

const DATED = /^(\d{4}-\d{2}-\d{2})-/;
const topicOf = (name: string): string => name.replace(/\.md$/, "").replace(DATED, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The named records of a kind, as a text writes their paths. */
const recordsNamed = (text: string, kind: "specs" | "decisions"): string[] => [...new Set([...text.matchAll(new RegExp(`\\b${kind}/([\\w.-]+\\.md)`, "g"))].map(([, name]) => name))];

/** The folder a changed file lies in, by the nearest name that says what it is about. */
async function folderOf(file: string, codebasesDir: string): Promise<{ topic: string; folder: string } | undefined> {
  const parts = posix.dirname(posix.normalize(file)).split("/").filter((part) => part !== "." && part !== "");
  // A path under codebases/ begins with the one or two names of its repository, which say nothing of the work.
  const ofRepository = parts[0] !== "codebases" ? 0 : (await isGitTopLevel(join(codebasesDir, parts[1] ?? ""))) ? 2 : 3;
  for (let end = parts.length; end > ofRepository; end -= 1) {
    const topic = topicOf(parts[end - 1]);
    if (topic === "" || LAYOUT_FOLDERS.has(parts[end - 1].toLowerCase())) continue;
    return { topic, folder: `${parts.slice(0, end).join("/")}/` };
  }
  return undefined;
}

/** The topics no page covers yet, at most so many. Without a piece of work it goes by the newest decisions. */
export async function lackingTopics(roots: KnowledgeRoots, project: string, work?: FinishedWork, most = MOST_TOPICS, copy?: unknown): Promise<LackingTopic[]> {
  const projectDir = join(roots.projectsDir, project);
  const places = await readPlaces(roots, project, copy);
  const pages = pagesOf(places);
  const linked = new Set(pages.flatMap(({ page }) => page.why.map(({ target }) => basename(target.split("#")[0]))));
  const wordsOf = (text: string): string => tokens(text).map(stem).sort().join(" ");
  const named = new Set(pages.flatMap(({ stem: topic, page }) => [topic, page.title, ...page.aliases].map(wordsOf)));

  const folders = await decisionsOf(places);
  const decisions = [...folders.keys()];
  const plan = work?.plan ?? "";
  const specs: string[] = [];
  let told = plan;
  for (const name of recordsNamed(plan, "specs")) {
    try {
      told += `\n${readInstallText(join(projectDir, "specs", name))}`;
      specs.push(name);
    } catch {
      // A spec the plan names and the project does not hold gives no topic.
    }
  }
  const ofWork = work === undefined ? [...decisions].reverse() : decisions.filter((name) => recordsNamed(told, "decisions").includes(name) || (work.since !== undefined && (DATED.exec(name)?.[1] ?? "") >= work.since));

  const found = new Map<string, LackingTopic>();
  const add = (topic: string, from: string): void => {
    if (topic === "" || named.has(wordsOf(topic))) return;
    const known = found.get(topic);
    if (known === undefined) found.set(topic, { topic, from: [from] });
    else if (!known.from.includes(from)) known.from.push(from);
  };
  const records = (folderOfName: (name: string) => string, names: readonly string[]): void => {
    for (const name of names) if (!linked.has(name)) add(topicOf(name), repoRelative(roots, join(folderOfName(name), name)));
  };
  records(() => join(projectDir, "specs"), specs);
  records((name) => folders.get(name) as string, ofWork);
  const isCovered = (file: string): boolean => pages.some(({ page }) => Object.entries(page.sources).some(([repository, paths]) => paths.some((path) => taskFileMeetsSource(file, repository, path))));
  // A page whose head cannot be read may cover any of the files, so none is called lacking.
  const isUnread = pages.some(({ problems }) => problems.some(({ identifier }) => identifier === "frontmatter"));
  for (const file of isUnread ? [] : (work?.files ?? [])) {
    const folder = isCovered(file) ? undefined : await folderOf(file, roots.codebasesDir);
    if (folder !== undefined) add(folder.topic, folder.folder);
  }
  return [...found.values()].slice(0, most);
}

export const LACKS_REMINDER =
  "The knowledge base says nothing of the topics under lacks. For those somebody will ask about, write what holds now, each statement " +
  "with its source, and propose them once at the end of the work with knowledge-propose, in one go with the pages above if there are any.";

/** What the close of a plan says of the knowledge base: the pages the work may have made wrong, and what it lacks. */
export async function knowledgeAtClose(roots: KnowledgeRoots, project: string, work: FinishedWork): Promise<KnowledgeLine | null> {
  const at = await workIn(roots, project, work.files);
  const line = await knowledgeLine(roots, project, work.files);
  const lacks = await lackingTopics(roots, project, { ...work, files: at.files }, Math.max(0, MOST_TOPICS - (line?.pages.length ?? 0)), at.copy);
  if (lacks.length === 0) return line;
  const alone = `${LACKS_REMINDER}${sharedReminder(roots, at)}`;
  return { ...line, pages: line?.pages ?? [], lacks, reminder: line === null ? alone : `${line.reminder} ${LACKS_REMINDER}` };
}

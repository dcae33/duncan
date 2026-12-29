import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { isKebabCase } from "../utils/naming.js";
import { splitFrontmatter } from "../self-improving/metadata.js";
import {
  INDEX_FILE,
  TEMPLATE_FILE,
  knowledgeDir,
  listPageTopics,
  projectExists,
  repoRelative,
  type KnowledgeRoots,
} from "./layout.js";
import { parseIndex } from "./page.js";
import { placeOf } from "./place.js";
import { writePlain } from "../utils/plain-write.js";

/**
 * Scaffold a project's knowledge base: the index, the page template, and a page per named topic.
 *
 * Additive only. A file that exists is left byte for byte as it was, with one exception: the index
 * gains a Topics bullet for each page this run created, so a new page is never born unindexed. An
 * index written fresh lists every page in the directory, so rescaffolding after INDEX.md was deleted
 * does not orphan the pages already there. A second identical run creates nothing and changes nothing.
 */

export interface ScaffoldResult {
  project: string;
  /** Files this run created, repo-relative. */
  created: string[];
  /** Files that existed and were left as they were, repo-relative. */
  kept: string[];
  /** Existing files this run appended index bullets to, repo-relative. */
  updated: string[];
}

export class ScaffoldError extends Error {}

const TEMPLATE_BODY = [
  "# Title",
  "",
  "## Current truth",
  "",
  "<!-- Short statements of how it works now, one fact per bullet, each traceable to a source. -->",
  "",
  "## Where in code",
  "",
  "<!-- One bullet per place: repository key, path and symbol. -->",
  "",
  "## Why",
  "",
  "<!-- Links to this project's decisions/ and specs/ files. Link them, never copy them. -->",
  "",
  "## Common confusions",
  "",
  "<!-- What people misread, one bullet each, stated with the correct reading. -->",
  "",
  "## Changes",
  "",
  "<!-- A dated log, one bullet per change, each starting with YYYY-MM-DD. -->",
  "",
].join("\n");

const TEMPLATE = ['---', 'topic: ""', 'title: ""', "aliases: []", "sources: {}", "verified: {}", "---", "", TEMPLATE_BODY].join("\n");

/** "roles-and-permissions" reads as "Roles and permissions". */
export function titleFromTopic(topic: string): string {
  const words = topic.split("-").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function projectTitle(project: string): string {
  return project.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

export const indexBullet = (topic: string, title = titleFromTopic(topic), answer = "<!-- one-line answer -->"): string => `- [${title}](${topic}.md) - ${answer}`;

export function renderIndex(project: string, topics: string[], about = `<!-- One short paragraph: what ${project} is and who it serves. -->`): string {
  return [
    `# ${projectTitle(project)}`,
    "",
    about,
    "",
    "Stack: <!-- languages, frameworks, stores, hosting -->",
    "",
    "## Topics",
    "",
    ...topics.map((topic) => indexBullet(topic)),
    "",
  ].join("\n");
}

/** A page from the template, its frontmatter filled and its title line set. */
function renderPage(template: string, topic: string): string {
  let body = TEMPLATE_BODY;
  try {
    const split = splitFrontmatter(template);
    if (split.body !== template) body = split.body;
  } catch {
    // An unreadable template frontmatter falls back to the built-in body.
  }
  const title = titleFromTopic(topic);
  const frontmatter = stringifyYaml({ topic, title, aliases: [], sources: {}, verified: {} }).trimEnd();
  const titled = /^# .*$/m.test(body) ? body.replace(/^# .*$/m, `# ${title}`) : `# ${title}\n\n${body}`;
  return `---\n${frontmatter}\n---\n${titled.startsWith("\n") ? "" : "\n"}${titled}`;
}

/**
 * The index with bullets added at the end of its Topics section (before the next level-two heading),
 * or with a Topics section appended when it has none.
 */
export function withBullets(index: string, bullets: string[]): string {
  const lines = index.replace(/\n*$/, "").split("\n");
  const topicsAt = lines.findIndex((line) => /^##\s+Topics\s*$/i.test(line));
  if (topicsAt === -1) return [...lines, "", "## Topics", "", ...bullets, ""].join("\n");

  let end = lines.length;
  for (let at = topicsAt + 1; at < lines.length; at += 1) {
    if (/^##\s/.test(lines[at])) {
      end = at;
      break;
    }
  }
  let insertAt = end;
  while (insertAt > topicsAt + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  const before = lines.slice(0, insertAt);
  if (insertAt === topicsAt + 1) before.push("");
  const after = lines.slice(insertAt);
  return [...before, ...bullets, ...(after.length > 0 && after[0].trim() !== "" ? [""] : []), ...after, ""].join("\n");
}

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf-8");
  } catch {
    return null;
  }
}

export async function scaffoldKnowledge(roots: KnowledgeRoots, project: string, topics: string[] = []): Promise<ScaffoldResult> {
  if (!(await projectExists(roots.projectsDir, project))) throw new ScaffoldError(`Project "${project}" not found`);
  const bad = topics.find((topic) => typeof topic !== "string" || !isKebabCase(topic));
  if (bad !== undefined) {
    throw new ScaffoldError(`Invalid topic "${String(bad)}": topic names are kebab-case (lowercase words joined by hyphens)`);
  }
  const wanted = [...new Set(topics)];
  const { shared } = await placeOf(roots, project);
  if (shared !== null) throw new ScaffoldError(`The pages of ${project} are shared, in codebases/${shared.repository}. Write them with knowledge-propose, which shows each one before it is written.`);

  const dir = knowledgeDir(roots.projectsDir, project);
  await mkdir(dir, { recursive: true });
  const result: ScaffoldResult = { project, created: [], kept: [], updated: [] };
  const relative = (name: string): string => repoRelative(roots, join(dir, name));

  const templatePath = join(dir, TEMPLATE_FILE);
  let template = await readIfPresent(templatePath);
  if (template === null) {
    template = TEMPLATE;
    writePlain(templatePath, template);
    result.created.push(relative(TEMPLATE_FILE));
  } else {
    result.kept.push(relative(TEMPLATE_FILE));
  }

  const createdTopics: string[] = [];
  for (const topic of wanted) {
    const name = `${topic}.md`;
    if ((await readIfPresent(join(dir, name))) !== null) {
      result.kept.push(relative(name));
      continue;
    }
    writePlain(join(dir, name), renderPage(template, topic));
    result.created.push(relative(name));
    createdTopics.push(topic);
  }

  const indexPath = join(dir, INDEX_FILE);
  const index = await readIfPresent(indexPath);
  if (index === null) {
    writePlain(indexPath, renderIndex(project, await listPageTopics(roots.projectsDir, project)));
    result.created.unshift(relative(INDEX_FILE));
  } else {
    const listed = new Set(parseIndex(index).entries.map((entry) => entry.topic));
    const unlisted = createdTopics.filter((topic) => !listed.has(topic));
    if (unlisted.length > 0) {
      writePlain(indexPath, withBullets(index, unlisted.map((topic) => indexBullet(topic))));
      result.updated.push(relative(INDEX_FILE));
    } else {
      result.kept.unshift(relative(INDEX_FILE));
    }
  }
  return result;
}

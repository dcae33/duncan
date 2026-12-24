/**
 * Relevance-gated memory recall — which memories load per session.
 *
 * A memory's scope is derived from its FILENAME: if the name contains a known
 * project slug (separators normalized), it scopes to that project; otherwise it
 * is global (cross-cutting, always loaded). Over-include on uncertainty — a name
 * matching no slug, or two distinct slugs, is global, so no memory is ever hidden
 * (the cost of ambiguity is a slightly larger load, never a lost memory).
 *
 * Pure: no IO. The CLI supplies the slug list (the project directory names) and
 * the MEMORY.md text.
 */

export const GLOBAL_SCOPE = "global";

/** Lower-case and unify separators so `my_project` and `my-project` compare equal. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\.md$/, "")
    .split(/[_-]+/)
    .filter(Boolean);
}

/** Whether `needle` appears as a contiguous run of tokens within `haystack`. */
function tokensContain(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((token, offset) => haystack[start + offset] === token)) return true;
  }
  return false;
}

/**
 * The project slug a memory filename scopes to, or GLOBAL_SCOPE. A slug matches
 * when its tokens appear as a contiguous run in the name's tokens (separator-
 * normalized). When several slugs match, the longest wins if one contains the
 * others (e.g. `orders-api` over a hypothetical `orders`); two genuinely-distinct
 * matches, or none, yield GLOBAL_SCOPE.
 */
export function scopeOf(memoryName: string, projectSlugs: string[]): string {
  const nameTokens = tokenize(memoryName);
  const matches = projectSlugs.filter((slug) => tokensContain(nameTokens, tokenize(slug)));
  // Keep only maximal matches: drop a slug whose tokens are contained in another match.
  const maximal = matches.filter((slug) => {
    const slugTokens = tokenize(slug);
    return !matches.some(
      (other) => other !== slug && tokensContain(tokenize(other), slugTokens),
    );
  });
  return maximal.length === 1 ? maximal[0] : GLOBAL_SCOPE;
}

export interface MemoryPointer {
  /** The pointer line, verbatim. */
  line: string;
  /** The memory filename the pointer links to. */
  name: string;
}

/** Parse MEMORY.md's `- [Title](name.md) — …` pointer lines, capturing each target filename. */
export function parseMemoryPointers(markdown: string): MemoryPointer[] {
  const pointers: MemoryPointer[] = [];
  for (const rawLine of markdown.split("\n")) {
    const line = rawLine.replace(/\s+$/, "");
    const match = line.match(/^\s*-\s*\[[^\]]*\]\(([^)]+\.md)\)/);
    if (!match) continue; // non-pointer lines (headings, blanks) are ignored
    pointers.push({ line, name: match[1].trim() });
  }
  return pointers;
}

/**
 * Select the pointers to surface for a session: every global pointer always, plus
 * a project's scoped pointers when a project is given. With no project, only the
 * global core is returned.
 */
export function selectPointers(
  pointers: MemoryPointer[],
  projectSlugs: string[],
  project?: string,
): MemoryPointer[] {
  return pointers.filter((pointer) => {
    const scope = scopeOf(pointer.name, projectSlugs);
    return scope === GLOBAL_SCOPE || (project !== undefined && scope === project);
  });
}

/**
 * The most session-start output a host shows in full. Claude Code replaces a hook's output with a 2 KB
 * preview above about 10,000 characters (measured on 2.1.318: 9 KB shown, 11 KB replaced), so a full
 * index would never reach the session. The hook adds a line of its own, hence the margin.
 */
export const SESSION_START_BUDGET = 9000;

/** A title longer than this is given by its subject, since find and the index give the rest. */
const LONG_TITLE = 60;

/** The subject of a long title: what stands before its colon, else its first words. */
function subjectOf(title: string): string {
  if (title.length <= LONG_TITLE) return title;
  const colon = title.indexOf(": ");
  if (colon > 0 && colon <= LONG_TITLE) return title.slice(0, colon);
  return `${title.slice(0, LONG_TITLE).replace(/[\s,;]+\S*$/, "")}…`;
}

/** A pointer line's title, from `- [Title](name.md)`. */
function pointerTitle(line: string): string {
  const match = line.match(/^\s*-\s*\[([^\]]*)\]/);
  return subjectOf(match ? match[1] : line);
}

/** Rules apply to any session. Project and reference notes rarely do, so they give way first. */
function isRule(name: string): boolean {
  return /^(topic|feedback|user|pref)[_-]/.test(name);
}

/** One block of the session-start view, ahead of its pointers. */
export interface TitleBlock {
  /** The block's heading and how to get from a title to the full line. */
  header: string[];
  pointers: MemoryPointer[];
}

/**
 * Titles only, within the budget. Over it, the longest list gives up a line at a time, project and
 * reference notes before rules and later lines before earlier ones, so a small block keeps all of its
 * titles beside a big one. Each block counts what it left out, which the full index still holds.
 */
export function renderTitleBlocks(blocks: TitleBlock[], budget: number = SESSION_START_BUDGET): string {
  const kept = blocks.map((block) => [...block.pointers]);
  const render = (): string =>
    blocks
      .map((block, index) => {
        const lines = [...block.header];
        if (kept[index].length > 0) lines.push("", ...kept[index].map((pointer) => `- ${pointerTitle(pointer.line)}`));
        const left = block.pointers.length - kept[index].length;
        if (left > 0) lines.push("", `(${left} more in the index)`);
        return lines.join("\n");
      })
      .join("\n\n");

  let text = render();
  while (text.length > budget && kept.some((list) => list.length > 0)) {
    const longest = kept.reduce((best, list) => (list.length > best.length ? list : best));
    const note = longest.map((pointer) => isRule(pointer.name)).lastIndexOf(false);
    longest.splice(note === -1 ? longest.length - 1 : note, 1);
    text = render();
  }
  return text;
}

/** One workspace's memory as recall reads it. */
export interface MemorySection {
  /** The workspace name. */
  workspace: string;
  /** How far the workspace's data may travel, when known: never-leaves or may-sync. */
  boundary?: string;
  /** The workspace's memory folder, relative to the root with forward slashes. */
  folder: string;
  /** The MEMORY.md text, or null when the workspace has no index yet. */
  index: string | null;
}

/**
 * Recall over several workspaces: each workspace's selected pointers under a heading that names the
 * workspace and its boundary. Every section is scoped against the same slug list (the projects of all
 * workspaces), so a project's memories come back from whichever workspace's index holds them, and a
 * workspace without an index still gets its heading, as an empty index does in legacy mode.
 */
export function renderWorkspaceTitles(sections: MemorySection[], projectSlugs: string[], budget?: number): string {
  return renderTitleBlocks(
    sections.map((section) => ({
      header: [
        `## Memory index: workspace ${section.workspace}${section.boundary === undefined ? "" : ` (boundary: ${section.boundary})`}`,
        `Titles only. When one bears on the task, find it in ${section.folder}/MEMORY.md and read its file.`,
      ],
      pointers: section.index === null ? [] : selectPointers(parseMemoryPointers(section.index), projectSlugs),
    })),
    budget,
  );
}

export function renderWorkspaceRecall(sections: MemorySection[], projectSlugs: string[], project?: string): string {
  const blocks = sections.map((section) => {
    const boundary = section.boundary === undefined ? "" : ` (boundary: ${section.boundary})`;
    const lines = [
      `## Memory index: workspace ${section.workspace}${boundary}`,
      `Repo-owned, LLM-neutral. Read individual files under ${section.folder}/ on demand.`,
    ];
    if (section.index !== null) {
      const selected = selectPointers(parseMemoryPointers(section.index), projectSlugs, project);
      if (selected.length > 0) lines.push("", ...selected.map((pointer) => pointer.line));
    }
    return lines.join("\n");
  });
  return blocks.join("\n\n");
}

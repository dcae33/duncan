import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * A fixture repository root for the knowledge tests, built in a temp directory per test: a project
 * with an INDEX.md and two pages (roles, with aliases, sources in one repository and a stamp; stack,
 * with no sources), and optionally a real git repository under codebases/ with a first commit the
 * roles page is stamped against. Fictional content only.
 */

export const PROJECT = "demo";
export const REPO_KEY = "demo/demo-api";

export interface PageSpec {
  topic: string;
  title: string;
  aliases?: string[];
  sources?: Record<string, string[]>;
  verified?: Record<string, { date: string; commit: string }>;
  currentTruth?: string[];
  whereInCode?: string[];
  why?: string[];
  commonConfusions?: string[];
  changes?: string[];
  /** Section headings to leave out, for the missing-section cases. */
  omit?: string[];
  /** The connected projects, written as given, so that a test can write what no page should. */
  connects?: unknown;
}

const yamlList = (items: string[]): string => `[${items.map((item) => JSON.stringify(item)).join(", ")}]`;

/** A page in the knowledge format, frontmatter and the five sections. */
export function renderPage(spec: PageSpec): string {
  const lines = ["---", `topic: ${spec.topic}`, `title: ${JSON.stringify(spec.title)}`];
  lines.push(`aliases: ${yamlList(spec.aliases ?? [])}`);
  const sources = Object.entries(spec.sources ?? {});
  lines.push(sources.length === 0 ? "sources: {}" : "sources:");
  for (const [repository, paths] of sources) lines.push(`  ${repository}: ${yamlList(paths)}`);
  const verified = Object.entries(spec.verified ?? {});
  lines.push(verified.length === 0 ? "verified: {}" : "verified:");
  for (const [repository, stamp] of verified) {
    lines.push(`  ${repository}:`, `    date: "${stamp.date}"`, `    commit: "${stamp.commit}"`);
  }
  if (spec.connects !== undefined) lines.push(`connects: ${JSON.stringify(spec.connects)}`);
  lines.push("---", "", `# ${spec.title}`, "");

  const sections: Array<[string, string[]]> = [
    ["Current truth", spec.currentTruth ?? []],
    ["Where in code", spec.whereInCode ?? []],
    ["Why", spec.why ?? []],
    ["Common confusions", spec.commonConfusions ?? []],
    ["Changes", spec.changes ?? []],
  ];
  for (const [heading, bullets] of sections) {
    if (spec.omit?.includes(heading)) continue;
    lines.push(`## ${heading}`, "", ...bullets.map((bullet) => `- ${bullet}`), "");
  }
  return lines.join("\n");
}

export function renderIndex(title: string, entries: Array<{ topic: string; title: string; answer: string }>): string {
  return [
    `# ${title}`,
    "",
    "A fictional service used by the knowledge tests.",
    "",
    "Stack: TypeScript API, document store.",
    "",
    "## Topics",
    "",
    ...entries.map((entry) => `- [${entry.title}](${entry.topic}.md) - ${entry.answer}`),
    "",
  ].join("\n");
}

export function rolesPage(commit: string, overrides: Partial<PageSpec> = {}): PageSpec {
  return {
    topic: "roles",
    title: "Roles and permissions",
    aliases: ["org admin", "orgRole"],
    sources: { [REPO_KEY]: ["src/roles.ts", "src/auth/"] },
    verified: { [REPO_KEY]: { date: "2026-10-01", commit } },
    currentTruth: [
      "An organisation has exactly one effective administrator role.",
      "Members can view records but never approve them.",
    ],
    whereInCode: [`${REPO_KEY} src/roles.ts ROLE_TABLE`],
    why: ["[Single role decision](../decisions/2026-09-01-single-role.md)"],
    commonConfusions: [
      "The member value orgRole is dormant: nothing in the interface sets it.",
      "Administers the organisation names one role, not several.",
    ],
    changes: ["2026-10-01 Page written."],
    ...overrides,
  };
}

export const STACK_PAGE: PageSpec = {
  topic: "stack",
  title: "Stack and environments",
  aliases: ["deployment"],
  currentTruth: ["The API runs on Node and stores documents in a document database."],
  changes: ["2026-10-01 Page written."],
};

export interface KnowledgeFixture {
  root: string;
  projectsDir: string;
  codebasesDir: string;
  project: string;
  /** The fixture repository's directory, present when built with git. */
  repoDir: string;
  /** The sha the roles page is stamped against. */
  stampCommit: string;
  cleanup(): Promise<void>;
}

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
let commitClock = 0;

export function git(repoDir: string, args: string[], env: Record<string, string> = {}): string {
  const identity = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false"];
  return execFileSync("git", [...identity, ...args], {
    cwd: repoDir,
    env: { ...GIT_ENV, ...env },
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

/** Write files into a fixture repository and commit them; returns the new commit's sha. */
export async function commitFiles(repoDir: string, files: Record<string, string>, message: string): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(repoDir, path)), { recursive: true });
    await writeFile(join(repoDir, path), content, "utf-8");
  }
  git(repoDir, ["add", "--", ...Object.keys(files)]);
  commitClock += 1;
  const date = new Date(Date.UTC(2026, 9, 1, 12, commitClock)).toISOString();
  git(repoDir, ["commit", "-q", "-m", message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  return git(repoDir, ["rev-parse", "HEAD"]);
}

export async function writeKnowledgeFile(projectsDir: string, project: string, name: string, content: string): Promise<void> {
  const dir = join(projectsDir, project, "knowledge");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), content, "utf-8");
}

/** Write a project's whole knowledge base: the index plus one page per spec. */
export async function writeKnowledgeBase(projectsDir: string, project: string, pages: PageSpec[], answers: Record<string, string> = {}): Promise<void> {
  await writeKnowledgeFile(
    projectsDir,
    project,
    "INDEX.md",
    renderIndex(project, pages.map((page) => ({ topic: page.topic, title: page.title, answer: answers[page.topic] ?? `About ${page.title.toLowerCase()}.` }))),
  );
  for (const page of pages) await writeKnowledgeFile(projectsDir, project, `${page.topic}.md`, renderPage(page));
}

/**
 * Build the fixture. With `git`, codebases/demo/demo-api is a real repository whose first commit
 * holds the roles page's sources, and the page is stamped against it; without, the repository
 * directory holds the same files but no .git, and the stamp is a well-formed sha nothing resolves.
 */
export async function makeKnowledgeFixture(options: { git?: boolean } = {}): Promise<KnowledgeFixture> {
  const root = await mkdtemp(join(tmpdir(), "knowledge-"));
  const projectsDir = join(root, "domains", "it", "projects");
  const codebasesDir = join(root, "codebases");
  const repoDir = join(codebasesDir, REPO_KEY);
  await mkdir(join(projectsDir, PROJECT, "decisions"), { recursive: true });
  await mkdir(repoDir, { recursive: true });

  const files = {
    "src/roles.ts": "export const ROLE_TABLE = ['admin', 'member'];\n",
    "src/auth/guard.ts": "export const guard = () => true;\n",
    "README.md": "# demo-api\n",
  };
  let stampCommit = "abc1234def";
  if (options.git) {
    git(repoDir, ["init", "-q", "-b", "main"]);
    stampCommit = await commitFiles(repoDir, files, "Initial commit");
  } else {
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(repoDir, path)), { recursive: true });
      await writeFile(join(repoDir, path), content, "utf-8");
    }
  }

  await writeKnowledgeBase(projectsDir, PROJECT, [rolesPage(stampCommit), STACK_PAGE], {
    roles: "One effective administrator role per organisation.",
    stack: "Node API over a document database.",
  });

  return {
    root,
    projectsDir,
    codebasesDir,
    project: PROJECT,
    repoDir,
    stampCommit,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

export interface WorkspacesFixture {
  root: string;
  /** The projects folder of the workspace that never leaves (work) and of the one that may be synced (life). */
  work: string;
  life: string;
  cleanup(): Promise<void>;
}

/** An install with a workspace of each kind, holding the named projects, each with its project.md and no knowledge base. */
export async function makeWorkspacesFixture(projects: { work: string[]; life: string[] }): Promise<WorkspacesFixture> {
  const root = await mkdtemp(join(tmpdir(), "knowledge-workspaces-"));
  for (const [name, boundary] of [["work", "never-leaves"], ["life", "may-sync"]] as const) {
    const dir = join(root, "workspaces", name);
    await mkdir(join(dir, "projects"), { recursive: true });
    await writeFile(join(dir, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
    for (const project of projects[name]) {
      await mkdir(join(dir, "projects", project, "state", "milestones"), { recursive: true });
      await writeFile(join(dir, "projects", project, "project.md"), `# ${project}\n\nThe ${project} project.\n`, "utf-8");
      await writeFile(join(dir, "projects", project, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
    }
  }
  await writeFile(
    join(root, "instance.yaml"),
    "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
    "utf-8",
  );
  await mkdir(join(root, "domains"), { recursive: true });
  return {
    root,
    work: join(root, "workspaces", "work", "projects"),
    life: join(root, "workspaces", "life", "projects"),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

const mcpRoot = join(__dirname, "..", "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

/**
 * Run the CLI from its TypeScript sources against a fixture root, through the DUNCAN_ROOT
 * override, so a test sees the real exit code and printed bytes whether or not dist/ is built.
 * Throws when the CLI refused the override: it then ran against the real tree, and a writing
 * command would have written there.
 */
export function runCli(root: string, command: string, args: unknown): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(args)], {
    encoding: "utf-8",
    cwd: root,
    env: { ...process.env, DUNCAN_ROOT: root, NODE_OPTIONS: "" },
  });
  if (result.stderr.includes("ignoring DUNCAN_ROOT")) {
    throw new Error(`The CLI refused the fixture root ${root}: give it a domains/ directory. ${result.stderr}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

// init-files -> utils/files -> config (import.meta); mock config so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INIT_OVERRIDES_DIR, INIT_SOURCE_FILE, generateInitFiles } from "../self-improving/init-files";
import { splitFrontmatter } from "../self-improving/metadata";
import { PLAYBOOKS_HOME } from "../self-improving/paths";
import { renderCursorCommand, renderGeminiCommand, renderWrapper } from "../self-improving/skill-wrappers";
import { parseMemoryPointers, renderTitleBlocks } from "../recall";

/** What Duncan's own files put into a session before its first answer, held against the counts of 1.0.21. */

const shipped = join(__dirname, "..", "..", "..");

/** Characters of an install's files at 1.0.21, counted the same way. */
const BEFORE = { startPage: 8212, hostPage: 1569, skills: 5113 };
/** 4,000 is the aim; up to 4,500 is allowed where a safety rule would lose part of its meaning. */
const START_PAGE_LIMIT = 4500;
const HOST_PAGE_LIMIT = 700;
const SKILL_LIMIT = 110;

let root: string;
let agents: string;
let claude: string;
let skills: { name: string; frontmatter: Record<string, unknown> }[];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "start-weight-"));
  // An install's page is the longer one: its paths lead into the engine's folder.
  const engine = join(root, "engine", "1.0.21");
  await mkdir(join(engine, "domains", "it"), { recursive: true });
  await cp(join(shipped, INIT_SOURCE_FILE), join(engine, INIT_SOURCE_FILE));
  await cp(join(shipped, INIT_OVERRIDES_DIR), join(engine, INIT_OVERRIDES_DIR), { recursive: true });
  await generateInitFiles(root, engine);
  agents = await readFile(join(root, "AGENTS.md"), "utf-8");
  claude = await readFile(join(root, "CLAUDE.md"), "utf-8");
  const folders = (await readdir(join(shipped, PLAYBOOKS_HOME), { withFileTypes: true })).filter((entry) => entry.isDirectory());
  skills = await Promise.all(folders.map(async ({ name }) => ({ name, frontmatter: splitFrontmatter(await readFile(join(shipped, PLAYBOOKS_HOME, name, "SKILL.md"), "utf-8")).frontmatter })));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const listed = (): number => skills.reduce((sum, { name, frontmatter }) => sum + name.length + String(frontmatter.description).length, 0);

describe("the weight of a start", () => {
  it("holds the limit of each page, and of all together at most 55 in 100 of 1.0.21", () => {
    expect(agents.length).toBeLessThanOrEqual(START_PAGE_LIMIT);
    expect(claude.length).toBeLessThanOrEqual(HOST_PAGE_LIMIT);
    const before = BEFORE.startPage + BEFORE.hostPage + BEFORE.skills;
    expect(agents.length + claude.length + listed()).toBeLessThanOrEqual(before * 0.55);
  });

  it("lists every skill with a description that is short and says when to use it", () => {
    expect(skills.length).toBeGreaterThanOrEqual(26);
    for (const { name, frontmatter } of skills) {
      const description = String(frontmatter.description);
      expect({ name, isShort: description.length <= SKILL_LIMIT, saysWhen: /^Use\b/.test(description) }).toEqual({ name, isShort: true, saysWhen: true });
    }
  });

  it("gives the wrappers of three hosts the same short description", () => {
    for (const { name, frontmatter } of skills) {
      const description = String(frontmatter.description);
      const words = description.split(" ").slice(0, 3).join(" ");
      for (const render of [renderWrapper, renderGeminiCommand, renderCursorCommand]) expect(render(frontmatter, name)).toContain(words);
    }
  });

  it("shortens a long title of the memory index to its subject, and leaves a short one", () => {
    const pointers = parseMemoryPointers(
      [
        "- [Ovens: clean them on Friday, never while hot, and write the day on the board beside the door](feedback_ovens.md) — x",
        "- [Deliveries to the station leave before the first train and never wait for a bag that is late](feedback_deliveries.md) — x",
        "- [Flour: from the mill](feedback_flour.md) — x",
      ].join("\n"),
    );
    const lines = renderTitleBlocks([{ header: ["## Index"], pointers }]).split("\n").filter((line) => line.startsWith("- "));
    expect(lines[0]).toBe("- Ovens");
    expect(lines[1]).toMatch(/^- Deliveries to the station .*…$/);
    expect(lines[1].length).toBeLessThanOrEqual(64);
    expect(lines[2]).toBe("- Flour: from the mill");
  });
});

describe("what the start page says", () => {
  it("names find and the folders that hold answers within its first 1,200 characters", () => {
    const first = agents.slice(0, 1200);
    for (const word of ["cli.js find '", "`decisions/`", "`specs/`", "`knowledge/`", "/memory/`"]) expect(first).toContain(word);
  });

  it.each([
    ["git, each verb", ["`commit`", "`push`", "`merge`", "`rebase`", "`reset`", "`cherry-pick`", "`revert`", "`restore`", "`clean`", "`checkout -- <path>`", "delete a branch, worktree, stash or tag", "`main` or `master`", "forced switches", "`--no-track`"]],
    ["databases and production", ["Never create, drop or migrate databases", "dry run", "waits for the operator's yes", "prints neither them nor the data"]],
    ["heavy jobs", ["heavy-run", "never bare", "`tests-for`"]],
    ["a refusal of a hook", ["never look for another way", "wait", "hold as words"]],
    ["what changes only with a yes", ["`memory/`", "`profile.md`", "`conventions.md`", "`rules-settings.yaml`", "`proposal-save`", "`keep`", "`rules-propose`"]],
    ["the boundary", ["`never-leaves`", "`may-sync`", "`project-move`", "`workspace-unmount`", "`workspace-mount`"]],
    ["the sheet and the main session's rules", [".ai/rules.md", "never edited by hand", "rules-status", "no subagent"]],
    ["the override on memory", ["workspaces/{ws}/memory/", "never in a host's own store", "default workspace"]],
    ["the override on scratch files", [".ai/scratch/", "never a host's session scratchpad"]],
    ["the override on conventions", ["domains/it/conventions.md", "Before writing code"]],
    ["where the rest is", ["domains/it/agent-rules.md", "TOOLS.md", "/start-here"]],
  ])("holds the rule on %s", (_rule, phrases) => {
    for (const phrase of phrases) expect(agents).toContain(phrase);
  });

  it("leads to the rules that moved", async () => {
    const rules = await readFile(join(shipped, "domains/it/agent-rules.md"), "utf-8");
    const start = rules.indexOf("## Starting, Skills and Conventions");
    expect(start).toBeGreaterThan(0);
    const section = rules.slice(start, rules.indexOf("\n## ", start + 5));
    for (const phrase of ["sync-wrappers", "swappable loader", "Exit 0", "find '", "`.gemini/commands/`", "`.cursor/commands/`", "recall"]) expect(section).toContain(phrase);
  });
});

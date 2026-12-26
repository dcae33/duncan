import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

jest.mock("../config.js", () => ({
  config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/domains/it/projects", codebasesDir: "/nonexistent/codebases" },
}));

import { find, placesAsked, scoredPassages, whatHoldsFirst, type FindAnswer, type ScoredPassage } from "../find/find";
import { historyMove } from "../room/history";
import { startLines } from "../room/start";
import { workspaceContext } from "../workspaces/commands";
import { initWorkspace } from "../workspaces/init";
import { loadInstance } from "../workspaces/instance";

/** What is true now comes before history, and a session is given the page of the project it is about. */

let root: string;
const BAKERY = "workspaces/work/projects/bakery";

async function write(files: Record<string, string>, project = BAKERY): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, project, path)), { recursive: true });
    await writeFile(join(root, project, path), text, "utf-8");
  }
}

function ask(question: string): Promise<FindAnswer> {
  const instance = loadInstance(root, "it");
  return find({ rootDir: root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance) }, { question });
}

const PAST = "# History 2026-10\n\n> From todos.md, moved 2026-12-24\n\n## Ovens\n\nThe oven temperature for rye loaves was set to two hundred.\n\n> From summary.md, moved 2026-12-24\n\n- [x] Sacks of flour were counted by the miller.\n";
const NOW = "# Now\n\nThe oven temperature for rye loaves is two hundred and twenty.\n";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "room-find-"));
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await write({ "project.md": "# bakery\n" });
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("find with a history", () => {
  beforeEach(() => write({ "now.md": NOW, "history/2026-10.md": PAST, "later.md": "# Later\n\n- A second oven temperature probe, some day.\n" }));

  it("gives what is true now before history and later ideas, though these hold the words more often", async () => {
    const { passages } = await ask("oven temperature rye loaves");
    expect(passages[0]).toMatchObject({ kind: "now", file: `${BAKERY}/now.md` });
    expect(passages.map(({ kind }) => kind)).toContain("history");
  });

  it("puts a passage of today that holds as much of the question before history that repeats it", async () => {
    await write({
      "now.md": "# Now\n",
      "history/2026-10.md": "# History 2026-10\n\n## Kneading trough for spelt dough\n\nThe kneading trough for spelt dough: spelt dough in the kneading trough.\n",
      "state/notes/dough.md": `# Notes\n\n## Work\n\nAmong much else about the shop, the carts and the shutters, somebody wrote once that the kneading trough for spelt dough stands by the window. ${"The shutters were painted. ".repeat(20)}\n`,
    });
    expect((await ask("kneading trough spelt dough")).passages.map(({ kind }) => kind)).toEqual(["note", "history"]);
  });

  it("weighs a passage of history less than the same words of today", async () => {
    const same = "## Shutters\n\nThe shutters of the front window are green.\n";
    await write({ "now.md": `# Now\n\n${same}`, "history/2026-10.md": `# Now\n\n${same}` });
    const instance = loadInstance(root, "it");
    const places = { rootDir: root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance) };
    const { scored } = await scoredPassages(places, placesAsked(places), "green shutters of the front window");
    const score = (kind: string): number => scored.find(({ passage }) => passage.record.kind === kind && passage.text.includes("green"))!.score;
    expect(score("history")).toBeLessThan(score("now") * 0.6);
  });

  it("weighs a later idea less than the same words of today", async () => {
    const same = "## Awning\n\nThe awning over the door is striped.\n";
    await write({ "now.md": `# Now\n\n${same}`, "later.md": `# Now\n\n${same}` });
    const instance = loadInstance(root, "it");
    const places = { rootDir: root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance) };
    const { scored } = await scoredPassages(places, placesAsked(places), "striped awning over the door");
    const score = (kind: string): number => scored.find(({ passage }) => passage.record.kind === kind && passage.text.includes("striped"))!.score;
    expect(score("later")).toBeLessThan(score("now") * 0.6);
  });

  it("puts what is of today first among passages about equal, however new the history", () => {
    const scored = (kind: string, date: string, score: number): ScoredPassage => ({ passage: { record: { kind, file: kind }, line: 1, headings: [], text: "", date } as never, score, share: 1, found: [], titled: new Set(), titledShare: 0 });
    const ordered = whatHoldsFirst([scored("history", "2026-12-01", 1), scored("note", "2026-01-01", 0.95)], new Map());
    expect(ordered.map(({ passage }) => passage.record.kind)).toEqual(["note", "history"]);
  });

  it("says the month of history, under the heading of its own piece, and leaves the line of the move out", async () => {
    const past = (await ask("sacks of flour counted by the miller")).passages[0];
    expect(past).toMatchObject({ kind: "history", month: "2026-10", heading: "History 2026-10" });
    expect(past.text).not.toContain("moved");
    expect(past).not.toHaveProperty("date");
  });

  it("finds later ideas as their own kind", async () => {
    expect((await ask("second temperature probe")).passages[0].kind).toBe("later");
  });
});

describe("find in a project without the page", () => {
  it("answers as before, whatever lies in a history folder or a file of later ideas", async () => {
    await write({ "todos.md": "# Todos\n\n- [ ] Set the oven temperature for rye loaves.\n" });
    const before = await ask("oven temperature rye loaves");
    await write({ "history/2026-10.md": PAST, "later.md": "# Later\n\nOven temperature of rye loaves.\n" });
    expect(await ask("oven temperature rye loaves")).toEqual(before);
  });
});

describe("find after a move in a project without the page", () => {
  it("still finds what was moved", async () => {
    await write({ "todos.md": "# Todos\n\n## Ovens\n\nThe oven temperature for rye loaves was raised.\n" });
    await historyMove({ rootDir: root, projectDir: join(root, BAKERY), project: "bakery", file: "todos.md", take: ["## Ovens"] });
    expect((await ask("oven temperature rye loaves")).passages[0].kind).toBe("history");
  });
});

describe("the start of a session", () => {
  const page = () => write({ "now.md": NOW });

  it("gives the page of the project its folder belongs to", async () => {
    await page();
    for (const cwd of [join(root, "codebases", "bakery", "src"), join(root, BAKERY, "state")]) {
      expect(startLines(root, { cwd })).toContain("two hundred and twenty");
      expect(startLines(root, { cwd })).toContain(`${BAKERY}/now.md`);
    }
  });

  it("names the projects with a page where the project is not known", async () => {
    await page();
    await write({ "now.md": "# Now\n\nsmith words\n" }, "workspaces/work/projects/forge");
    for (const cwd of [root, join(root, "codebases", "mill"), "/elsewhere"]) {
      const said = startLines(root, { cwd });
      expect(said).toContain(`bakery (${BAKERY}/now.md)`);
      expect(said).toContain("forge (workspaces/work/projects/forge/now.md)");
      expect(said).not.toContain("smith words");
    }
  });

  it("says nothing where no project has the page", () => {
    expect(startLines(root, { cwd: join(root, "codebases", "bakery") })).toBe("");
  });

  it("gives a page whole that is within the limit its project set", async () => {
    await write({ "now.md": `# Now\n${"a line of the page\n".repeat(400)}`, "state/meta.yaml": "limits:\n  now: 9000\n" });
    expect(startLines(root, { cwd: join(root, BAKERY) })).not.toContain("cut here");
  });

  it("cuts a page that does not fit and names the file to read", async () => {
    await write({ "now.md": `# Now\n${"a line of the page\n".repeat(400)}` });
    const said = startLines(root, { cwd: join(root, BAKERY), limit: 1000 });
    expect(said.length).toBeLessThanOrEqual(1000 + 800);
    expect(said).toContain(`read ${BAKERY}/now.md`);
  });
});

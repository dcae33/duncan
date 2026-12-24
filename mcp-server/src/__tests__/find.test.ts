import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

jest.mock("../config.js", () => ({
  config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/domains/it/projects", codebasesDir: "/nonexistent/codebases" },
}));

import { runReadOnly } from "../commands/read-only";
import { DEFAULT_FIND_BUDGET, find, type FindAnswer, type FindPlaces } from "../find/find";
import { workspaceContext } from "../workspaces/commands";
import { initWorkspace } from "../workspaces/init";
import { loadInstance } from "../workspaces/instance";
import { renderPage } from "./helpers/knowledge-fixture";

/** find on an invented workspace: a bakery's web shop at work and a garden at home. */

let root: string;

const SHOP = "workspaces/work/projects/bakery-shop";

const FILES: Record<string, string> = {
  [`${SHOP}/project.md`]: "# bakery-shop\n\n## Vision\n\nPeople order bread before eight and collect it on their way to the station.\n",
  [`${SHOP}/roadmap.md`]: "# Roadmap\n\n## Next\n\n- Vouchers that a customer gives to a friend.\n",
  [`${SHOP}/todos.md`]: "# Todos\n\n## Open\n\n- [ ] Replace the cracked label printer in the back room.\n",
  [`${SHOP}/summary.md`]: "# Summary\n\n### allergen-labels\n\n**Completed**: 2026-05-02\n\n**Notes**: Every loaf now carries its allergens.\n",
  [`${SHOP}/decisions/2026-03-04-shop-program.md`]: [
    "# The shop program",
    "",
    "**Date**: 2026-03-04",
    "",
    "## Money",
    "",
    "1. **Payment is taken at the counter** (owner, 2026-03-04). Nobody pays in the web shop, because the card fees eat the margin of a single roll.",
    "2. **Prices are kept in cents** (owner, 2026-03-05). A price is a whole number and is never rounded twice.",
    "",
    "## Night work",
    "",
    `3. **The ovens are never driven by the shop** (owner, 2026-03-09). ${"The baker starts them by hand and writes the temperature down. ".repeat(60)}A remote start was asked for by the supplier Quillfeather and refused.`,
    "",
  ].join("\n"),
  [`${SHOP}/decisions/2026-04-01-delivery.md`]: "# Bread goes out by bicycle\n\n**Date**: 2026-04-01\n\nThe courier leaves at six. A van was looked at and is too dear for four streets.\n",
  [`${SHOP}/specs/pickup-window.md`]: "# pickup-window\n\n**Created**: 2026-02-10\n\n## Functional Requirements\n\n### FR-001: A slot of ten minutes\n\nA customer picks a slot of ten minutes in which the bag is ready.\n",
  [`${SHOP}/state/notes/pickup-window.md`]: "# Notes\n\n## Trial of 2026-02-20\n\nThe barcode scanner misreads wet paper bags.\n",
  [`${SHOP}/research/2026-01-15-flour.md`]: "# Flour suppliers\n\n**Date**: 2026-01-15\n\nThe mill at Ostrava delivers spelt twice a week.\n",
  [`${SHOP}/knowledge/stock-count.md`]: renderPage({
    topic: "stock-count",
    title: "Stock count",
    aliases: ["inventory"],
    sources: { "bakery-shop/api": ["src/stock.ts"] },
    verified: { "bakery-shop/api": { date: "2026-06-01", commit: "abc1234" } },
    currentTruth: ["The shelves are counted by the closing shift and stored per product."],
  }),
  "workspaces/work/memory/topic_suppliers.md": "# Suppliers\n\n- Call the mill before noon; the office closes for lunch.\n",
  "workspaces/work/memory/MEMORY.md": "# Memory index\n\n- [Suppliers](topic_suppliers.md) — call the mill before noon\n",
  "workspaces/work/conventions.md": "# Conventions\n\n## Learned Conventions\n\n- Test names say what the customer sees.\n",
  "workspaces/work/areas/hiring.md": "# Hiring\n\nThe trainee contract runs for three years.\n",
  "workspaces/life/projects/garden/project.md": "# garden\n\n## Vision\n\nTomatoes from June, and a hedge that keeps the wind off.\n",
  "workspaces/life/decisions/2026-02-01-watering.md": "# Watering at dawn\n\n**Date**: 2026-02-01\n\nThe beds are watered at dawn, since the noon sun burns wet leaves.\n",
};

const SKILLS = [{ name: "plan-harvest", description: "Work out which beds to pick this week and in which order", file: "domains/it/playbooks/plan-harvest/SKILL.md" }];

async function write(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text, "utf-8");
  }
}

function places(): FindPlaces {
  const instance = loadInstance(root, "it");
  return { rootDir: root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance), skills: async () => SKILLS };
}

const ask = (question: string, more: { project?: string; budget?: number } = {}): Promise<FindAnswer> => find(places(), { question, ...more });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "find-"));
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
  await write(FILES);
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("find gives the passage that decides", () => {
  it.each([
    ["where do customers pay for an order?", `${SHOP}/decisions/2026-03-04-shop-program.md`, 7, "decision", "2026-03-04", "Money"],
    ["how long is a pickup slot?", `${SHOP}/specs/pickup-window.md`, 7, "spec", "2026-02-10", "A slot of ten minutes"],
    ["which bags does the scanner misread?", `${SHOP}/state/notes/pickup-window.md`, 3, "note", "2026-02-20", "Trial of 2026-02-20"],
    ["who delivers the spelt?", `${SHOP}/research/2026-01-15-flour.md`, 1, "research", "2026-01-15", "Flour suppliers"],
    ["is there a label printer to replace?", `${SHOP}/todos.md`, 3, "todo", undefined, "Open"],
    ["can a customer give a voucher to a friend?", `${SHOP}/roadmap.md`, 3, "roadmap", undefined, "Next"],
    ["when did loaves get their allergens?", `${SHOP}/summary.md`, 3, "summary", "2026-05-02", "allergen-labels"],
    ["when do people collect their bread on the way to the station?", `${SHOP}/project.md`, 3, "project", undefined, "Vision"],
    ["how is the inventory done?", `${SHOP}/knowledge/stock-count.md`, 15, "knowledge", "2026-06-01", "Stock count"],
    ["when should I call the mill?", "workspaces/work/memory/topic_suppliers.md", 1, "memory", undefined, "Suppliers"],
    ["what should test names say?", "workspaces/work/conventions.md", 3, "convention", undefined, "Learned Conventions"],
    ["how long does the trainee contract run?", "workspaces/work/areas/hiring.md", 1, "area", undefined, "Hiring"],
    ["which skill works out the beds to pick?", "domains/it/playbooks/plan-harvest/SKILL.md", 1, "skill", undefined, "plan-harvest"],
  ])("%s", async (question, file, line, kind, date, heading) => {
    const { passages } = await ask(question);
    expect(passages[0]).toMatchObject({ file, line, kind });
    expect(passages[0].date).toBe(date);
    expect(passages[0].heading).toContain(heading);
  });

  it("finds a decision asked for in other words than its title, and in other forms of a word", async () => {
    const { passages } = await ask("are deliveries made with a van?");
    expect(passages[0]).toMatchObject({ kind: "decision", file: `${SHOP}/decisions/2026-04-01-delivery.md`, date: "2026-04-01" });
    expect((await ask("rounding a priced thing")).passages[0].text).toContain("Prices are kept in cents");
  });

  it("gives a numbered decision whole and alone", async () => {
    const { passages } = await ask("are prices in cents?");
    expect(passages[0].text).toMatch(/^2\. \*\*Prices are kept in cents\*\*.*rounded twice\.$/);
    expect(passages[0].shortened).toBeUndefined();
  });

  it("finds a day however it is written", async () => {
    await write({ [`${SHOP}/state/notes/fair.md`]: "# Fair\n\n## Stall\n\nThe stall must be ready by 2027-03-09.\n\n## Other stall\n\nThe other stall opens in March.\n" });
    expect((await ask("what must be ready by 9 March 2027?")).passages[0].text).toContain("2027-03-09");
  });

  it("labels each workspace with its boundary", async () => {
    const answer = await ask("when are the beds watered and when is the mill called?");
    const labels = answer.passages.map(({ workspace, boundary }) => `${workspace} ${boundary}`);
    expect(labels).toContain("life may-sync");
    expect(labels).toContain("work never-leaves");
  });

  it("reads one project's records and what holds for its workspace when a project is named", async () => {
    const answer = await ask("when do the tomatoes come?", { project: "Garden" });
    expect(answer.passages.map((passage) => passage.file)).toContain("workspaces/life/projects/garden/project.md");
    expect((await ask("when is the mill called?", { project: "Garden" })).passages).toEqual([]);
    expect((await ask("when are the beds watered?", { project: "Garden" })).passages[0].file).toContain("workspaces/life/decisions/");
    await expect(ask("anything at all", { project: "gardn" })).rejects.toThrow(/nearest names: garden/);
  });

  it("counts a project's name in the question for that project and narrows nothing", async () => {
    await write({ "workspaces/life/projects/garden/roadmap.md": "# Roadmap\n\n## Next\n\n- Labels for the seed drawers.\n", [`${SHOP}/state/notes/labels.md`]: "# Labels\n\n## Next\n\n- Labels for the seed drawers.\n" });
    expect((await ask("labels for the garden's seed drawers")).passages[0].file).toContain("projects/garden/");
    expect((await ask("labels for the bakery shop's seed drawers")).passages[0].file).toContain("bakery-shop/");
    expect((await ask("when does the garden call the mill?")).passages[0].file).toContain("topic_suppliers.md");
  });
});

describe("what find leaves out", () => {
  it("says plainly that nothing bears on the question, with the folders to look in", async () => {
    const answer = await ask("does the submarine need a periscope?");
    expect(answer.passages).toEqual([]);
    expect(answer.message).toMatch(/Nothing in the records bears on this question/);
    expect(answer.lookIn).toContain(`${SHOP}/decisions/`);
    expect(answer.lookIn).toContain("workspaces/life/memory/");
    expect(answer.lookIn?.some((folder) => folder.includes("garden/specs"))).toBe(false);
  });

  it("does not fill up with a passage that shares one everyday word", async () => {
    const answer = await ask("are prices kept in cents and never rounded twice?");
    expect(answer.passages).toHaveLength(1);
  });

  it("refuses an empty question and a budget that is no number", async () => {
    await expect(ask("  ")).rejects.toThrow("Missing required: question");
    await expect(ask("bread", { budget: -1 })).rejects.toThrow(/Invalid budget/);
  });
});

describe("the budget", () => {
  it("shortens a long passage around the words that matched, and marks it", async () => {
    const answer = await ask("did Quillfeather ask for a remote start?");
    expect(answer.passages[0].text).toContain("The ovens are never driven by the shop");
    expect(answer.passages[0].text).toContain("Quillfeather");
    expect(answer.passages[0].text).toContain("…");
    expect(answer.passages[0].shortened).toBe(true);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(DEFAULT_FIND_BUDGET);
  });

  it.each([400, 900, 1500, 3000])("holds at %d characters and keeps the best passage", async (budget) => {
    const answer = await ask("baker temperature ovens bread customer mill delivery", { budget });
    expect(answer.passages[0]).toMatchObject({ file: `${SHOP}/decisions/2026-03-04-shop-program.md`, line: 12 });
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(budget);
  });
});

describe("where find works", () => {
  it("answers as a read-only command", async () => {
    const answer = (await runReadOnly("find", places(), { question: "are prices in cents?" })) as FindAnswer;
    expect(answer.passages[0].text).toContain("Prices are kept in cents");
  });

  it("works in a root with no workspaces, with nothing tagged", async () => {
    const legacy = await mkdtemp(join(tmpdir(), "find-legacy-"));
    try {
      await mkdir(join(legacy, "domains/it/projects/bakery-shop/decisions"), { recursive: true });
      await writeFile(join(legacy, "domains/it/projects/bakery-shop/decisions/2026-04-01-delivery.md"), FILES[`${SHOP}/decisions/2026-04-01-delivery.md`], "utf-8");
      await mkdir(join(legacy, "assistant/memory"), { recursive: true });
      await writeFile(join(legacy, "assistant/memory/topic_suppliers.md"), FILES["workspaces/work/memory/topic_suppliers.md"], "utf-8");
      const here = { rootDir: legacy, projectsDir: join(legacy, "domains/it/projects") };
      const [delivery] = (await find(here, { question: "is a van too dear?" })).passages;
      expect(delivery).toMatchObject({ kind: "decision", file: "domains/it/projects/bakery-shop/decisions/2026-04-01-delivery.md" });
      expect(delivery.workspace).toBeUndefined();
      expect((await find(here, { question: "when to call the mill" })).passages[0].file).toBe("assistant/memory/topic_suppliers.md");
    } finally {
      await rm(legacy, { recursive: true, force: true });
    }
  });
});

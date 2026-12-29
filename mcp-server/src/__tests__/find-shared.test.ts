// find -> drift -> layout -> page -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));
// Every git command still runs; what was asked is counted, since a project without the line has to start none.
const asked: string[][] = [];
jest.mock("../utils/own-git.js", () => {
  const real = jest.requireActual("../utils/own-git.js");
  return { ...real, ownGit: (folder: string, args: string[], options: unknown) => (asked.push(args), real.ownGit(folder, args, options)) };
});

import { readFileSync, renameSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { find, printedPassage, type FindAnswer, type FindPlaces, type Passage, type ScoredPassage } from "../find/find";
import { MESSAGE_LIMIT, runMessageHook, textOf } from "../find/message";
import { rootsFromProjectsDir } from "../knowledge/layout";
import { searchKnowledge } from "../knowledge/search";
import { workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { commitFiles, git } from "./helpers/knowledge-fixture";
import { DECISION, MONEY, PROJECT, REPOSITORY, SLOTS, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** A question about an invented bakery whose pages lie beside its code, and whether the answer says that the code has moved on. */

jest.setTimeout(60_000);

const SHARED = `codebases/${REPOSITORY}/docs/project`;
const OWN = `workspaces/main/projects/${PROJECT}`;
const QUESTION = "how long does a pickup slot last?";

let shop: SharedFixture;

beforeEach(async () => {
  shop = await makeSharedFixture("find-shared-");
  shop.write([SLOTS]);
  asked.length = 0;
}, 60_000);
afterEach(() => shop.cleanup());

const places = (): FindPlaces => {
  const instance = loadInstance(shop.install.root, "it");
  return { rootDir: shop.install.root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance), skills: async () => [] };
};
const ask = (question = QUESTION, more: { project?: string; budget?: number } = {}): Promise<FindAnswer> => find(places(), { question, ...more });
const pageOf = (answer: FindAnswer, file = `${SHARED}/knowledge/pickup-slots.md`): Passage[] => answer.passages.filter((passage) => passage.file === file);
const moveCode = (): Promise<unknown> => commitFiles(shop.repository, { "src/slots.ts": "export const SLOT_MINUTES = 15;\n" }, "Longer slots");
const searchOf = async (query = QUESTION) => searchKnowledge(rootsFromProjectsDir(join(shop.install.root, "workspaces", "main", "projects"), shop.install.root), { query, project: PROJECT });

describe("a shared page", () => {
  it("is given as shared, with no word while its code stands", async () => {
    const [passage] = pageOf(await ask());
    expect(passage).toMatchObject({ shared: true });
    expect(passage).not.toHaveProperty("moved");
    expect(passage).not.toHaveProperty("own");
    expect((await searchOf()).hits[0]).not.toHaveProperty("moved");
  });

  it("says once the code has moved on, in which sources and of which day", async () => {
    await moveCode();
    const day = git(shop.repository, ["log", "-1", "--format=%cs"]).trim();
    const [passage] = pageOf(await ask());
    expect(passage.moved).toBe(`The default branch has other code than this page was checked against, in ${REPOSITORY} src/slots.ts; the newest step that changed it is of ${day}.`);
    expect((await searchOf()).hits[0]).toMatchObject({ topic: "pickup-slots", shared: true, moved: passage.moved });
  });

  it("says that it could not be told for a page without a fingerprint", async () => {
    const file = join(shop.repository, "docs", "project", "knowledge", "pickup-slots.md");
    put(file, readFileSync(file, "utf-8").replace(/\n +code: .*/, ""));
    const [passage] = pageOf(await ask());
    expect(passage.moved).toMatch(/^It could not be told whether the code this page was checked against still stands: .*fingerprint/);
  });

  it("says that it could not be told in a clone that cannot be measured", async () => {
    renameSync(join(shop.repository, ".git"), join(shop.repository, ".git-away"));
    mkdirSync(join(shop.repository, ".git"));
    const [passage] = pageOf(await ask());
    expect(passage.moved).toMatch(/^It could not be told .*codebases\/bakery\/shop-api/);
  });

  it("reckons the code of the pages it gives and of no other", async () => {
    shop.write([{ topic: "ovens", answer: "Started by hand.", facts: [{ says: "A baker lights each oven.", source: `${REPOSITORY}:src/ovens/start.ts` }] }]);
    asked.length = 0;
    expect(pageOf(await ask())).not.toEqual([]);
    expect(asked.flat().filter((argument) => argument.includes("src/slots.ts"))).not.toEqual([]);
    expect(asked.flat().filter((argument) => argument.includes("src/ovens"))).toEqual([]);
  });

  it("is given once when its topic stands in the workspace too, and the workspace's own as own", async () => {
    put(join(shop.own, "knowledge", "pickup-slots.md"), readFileSync(join(shop.repository, "docs", "project", "knowledge", "pickup-slots.md"), "utf-8").replace("ten minutes", "nine minutes"));
    const answer = await ask();
    expect(pageOf(answer)).toHaveLength(1);
    expect(pageOf(answer, `${OWN}/knowledge/pickup-slots.md`)).toEqual([]);
    put(join(shop.own, "knowledge", "stock.md"), "---\ntopic: stock\ntitle: Stock count\n---\n\n## Current truth\n\n- The shelves are counted each night.\n");
    const [own] = pageOf(await ask("when are the shelves counted?"), `${OWN}/knowledge/stock.md`);
    expect(own).toMatchObject({ own: true });
    expect(own).not.toHaveProperty("shared");
  });

  it("gives a shared decision as shared and without a word on code", async () => {
    await moveCode();
    const [decision] = pageOf(await ask("may somebody pay on the web?"), `${SHARED}/${DECISION}`);
    expect(decision).toMatchObject({ shared: true });
    expect(decision).not.toHaveProperty("moved");
  });

  it("gives one decision where both places hold the name", async () => {
    put(join(shop.own, DECISION), "# Money at the counter\n\nNobody pays on the web, so the workspace says too.\n");
    const answer = await ask("may somebody pay on the web?");
    expect(pageOf(answer, `${OWN}/${DECISION}`)).toEqual([]);
    expect(pageOf(answer, `${SHARED}/${DECISION}`).length).toBeGreaterThan(0);
  });

  it("keeps to the budget with the new fields", async () => {
    shop.write([MONEY]);
    await moveCode();
    for (const budget of [400, 700, 1500]) {
      const answer = await ask(QUESTION, { budget });
      if (answer.passages.length > 1) expect(JSON.stringify(answer).length).toBeLessThanOrEqual(budget);
      expect(pageOf(answer)[0]?.moved).toBeDefined();
    }
    expect(JSON.stringify(await ask(QUESTION, { budget: 700 })).length).toBeLessThanOrEqual(700);
  });

  it("is given with the word to a session with a question", async () => {
    await moveCode();
    // The index says the same as the page, and two that do are left to find.
    rmSync(join(shop.repository, "docs", "project", "knowledge", "INDEX.md"));
    mkdirSync(join(shop.install.root, ".state"));
    const raw = JSON.stringify({ prompt: "What is a pickup slot?", session_id: "bakery-session" });
    const { additionalContext } = (JSON.parse(await runMessageHook(raw, { rootDir: shop.install.root, stateDir: join(shop.install.root, ".state") })) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput;
    expect(additionalContext).toContain("shared; The default branch has other code");
    expect(additionalContext.length).toBeLessThanOrEqual(900);
  });
});

describe("a link below a folder of the shared pages", () => {
  it("is refused by name, as one beside the pages is", async () => {
    const diary = join(shop.install.root, "workspaces", "main", "memory", "diary.md");
    put(diary, "# Diary\n\nA pickup slot is what the miller takes long to fill.\n");
    const folder = join(shop.repository, "docs", "project", "knowledge", "more");
    mkdirSync(folder);
    symlinkSync(diary, join(folder, "diary.md"));
    await expect(ask(QUESTION, { project: PROJECT })).rejects.toThrow("docs/project/knowledge/more/diary.md is a link or no plain file");
  });
});

describe("a passage of the shared index", () => {
  const INDEX = `${SHARED}/knowledge/INDEX.md`;
  const BY_INDEX = "within how many minutes do customers collect their order?";
  const indexFile = (): string => join(shop.repository, "docs", "project", "knowledge", "INDEX.md");
  const rewrite = (...lines: string[]): void => put(indexFile(), ["# bakery/shop-api", "", "## Topics", "", ...lines, ""].join("\n"));
  const COLLECT = "- [Pickup slots](pickup-slots.md): Customers collect their order within ten minutes.";

  it("carries the word for a page on it whose code has moved, to find and to the message alike", async () => {
    rewrite(COLLECT);
    expect(pageOf(await ask(BY_INDEX), INDEX)[0]).not.toHaveProperty("moved");
    await moveCode();
    const [passage] = pageOf(await ask(BY_INDEX), INDEX);
    expect(passage.moved).toMatch(/^pickup-slots\.md: The default branch has other code .* src\/slots\.ts/);
    // The message hook gives a passage only where its headings hold what was asked.
    put(indexFile(), `# bakery/shop-api\n\n## Topics\n\n### Minutes within which customers collect their order\n\n${COLLECT}\n`);
    const prompt = `${PROJECT}: ${BY_INDEX}`;
    const hook = JSON.parse(await runMessageHook(JSON.stringify({ prompt, session_id: "" }), { rootDir: shop.install.root })).hookSpecificOutput.additionalContext as string;
    expect(hook).toContain("INDEX.md");
    expect(hook).toContain("pickup-slots.md: The default branch has other code");
  });

  it("says that it could not be told for a page it names that is not there", async () => {
    rewrite("- [Collecting](collecting.md): Customers collect their order within ten minutes.");
    const [passage] = pageOf(await ask(BY_INDEX), INDEX);
    expect(passage.moved).toMatch(/^collecting\.md: It could not be told .*no page of that name/);
  });

  it("names every doubtful page briefly where their sentences would not fit", async () => {
    const names = ["one", "two", "three", "four", "five"].map((name) => `collecting-${name}`);
    rewrite(COLLECT, ...names.map((name) => `- [Collecting](${name}.md): Customers collect their order.`));
    await moveCode();
    const [passage] = pageOf(await ask(BY_INDEX), INDEX);
    for (const name of ["pickup-slots", ...names]) expect(passage.moved).toContain(`${name}.md`);
    expect(passage.moved).toContain("take no line of it for checked");
    expect(passage.moved!.length).toBeLessThan(500);
  });

  it("names no more pages than a message has room for, and says how many it leaves out", async () => {
    // Short lines, so that the whole section is one passage.
    rewrite(...Array.from({ length: 29 }, (_, at) => `- [c](c${at}.md): x.`), COLLECT);
    const [passage] = pageOf(await ask(BY_INDEX), INDEX);
    expect(passage.moved).toContain("c11.md and 17 more.");
    expect(passage.moved).not.toContain("c12.md");
  });

  it("keeps a message within its limit where what is said of moved code leaves no room for a second passage", () => {
    const passage = (file: string, moved: string): ScoredPassage => ({
      passage: { record: { file, kind: "knowledge", shared: true, text: "" }, line: 1, headings: [], text: "Customers collect their order. ".repeat(20), aliases: [] },
      share: 1,
      titledShare: 1,
      score: 1,
      found: [],
      titled: new Set(),
      moved,
    });
    const two = [passage("a/knowledge/INDEX.md", "moved ".repeat(70)), passage("a/knowledge/pickup-slots.md", "moved ".repeat(40))];
    const { given, text } = textOf(two, printedPassage);
    expect(given).toEqual(two.slice(0, 1));
    expect(text.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
  });
});

describe("a question beside other projects and missing parts", () => {
  const second = (): void => {
    const folder = join(shop.install.root, "workspaces", "main", "projects", "allotment");
    put(join(folder, "project.md"), "# allotment\n\n## Vision\n\nBeans.\n");
    put(join(folder, "knowledge", "watering.md"), "---\ntopic: watering\ntitle: Watering\n---\n\n## Current truth\n\n- The beans are watered at dawn.\n");
  };

  it("leaves a project without the line unmarked in a question over every project", async () => {
    second();
    const [bean] = (await ask("when are the beans watered?")).passages;
    expect(bean.file).toBe("workspaces/main/projects/allotment/knowledge/watering.md");
    expect(Object.keys(bean)).not.toEqual(expect.arrayContaining(["own"]));
    expect(Object.keys(bean)).not.toEqual(expect.arrayContaining(["shared"]));
  });

  it("starts no process for a project without the line", async () => {
    second();
    await ask("when are the beans watered?", { project: "allotment" });
    expect(asked).toEqual([]);
  });

  it("answers from the rest and says that a repository is not cloned", async () => {
    put(join(shop.own, "knowledge", "stock.md"), "---\ntopic: stock\ntitle: Stock count\n---\n\n## Current truth\n\n- The shelves are counted each night.\n");
    rmSync(join(shop.repository), { recursive: true, force: true });
    const answer = await ask("when are the shelves counted?");
    expect(answer.passages[0].file).toBe(`${OWN}/knowledge/stock.md`);
    expect((answer as { notes?: string[] }).notes).toEqual([`The shared pages of ${PROJECT} are not here: codebases/${REPOSITORY} is not cloned.`]);
  });

  it("says that the folder is not there yet", async () => {
    rmSync(join(shop.repository, "docs"), { recursive: true, force: true });
    const answer = await ask("when are the shelves counted?");
    expect((answer as { notes?: string[] }).notes?.[0]).toContain("has no docs/project/ yet");
  });

  it("does not fall back to the workspace's pages when the line is at fault", async () => {
    put(join(shop.own, "knowledge", "stock.md"), "---\ntopic: stock\ntitle: Stock count\n---\n\n## Current truth\n\n- The shelves are counted each night.\n");
    put(join(shop.own, "project.md"), `# bakery-shop\n\n**Shared pages**: ${REPOSITORY}\n**Shared pages**: ${REPOSITORY}\n`);
    await expect(ask(QUESTION, { project: PROJECT })).rejects.toThrow("2 lines for shared pages");
    const answer = await ask("when are the shelves counted?");
    expect(answer.passages.filter(({ file }) => file.includes("/knowledge/"))).toEqual([]);
    expect((answer as { notes?: string[] }).notes?.[0]).toContain("2 lines for shared pages");
  });
});

describe("a page in a folder below docs/project/knowledge/", () => {
  const BY = "within how many minutes do customers collect their order?";
  const BELOW = `${SHARED}/knowledge/counter/collecting.md`;
  const knowledge = (...path: string[]): string => join(shop.repository, "docs", "project", "knowledge", ...path);
  const writeBelow = (): void => put(knowledge("counter", "collecting.md"), "---\ntopic: collecting\ntitle: Collecting\n---\n\n# Collecting\n\n## Current truth\n\n- Customers collect their order within ten minutes.\n");

  it("is no page, to find and to the message alike", async () => {
    writeBelow();
    expect(pageOf(await ask(BY), BELOW)).toEqual([]);
    expect(pageOf(await ask(BY, { project: PROJECT }), BELOW)).toEqual([]);
    const hook = JSON.parse(await runMessageHook(JSON.stringify({ prompt: `${PROJECT}: ${BY}`, session_id: "" }), { rootDir: shop.install.root })).hookSpecificOutput.additionalContext as string;
    expect(hook).not.toContain("counter/collecting.md");
  });

  it("could not be told for an index line that links it", async () => {
    writeBelow();
    put(knowledge("INDEX.md"), "# bakery/shop-api\n\n## Topics\n\n- [Collecting](counter/collecting.md): Customers collect their order within ten minutes.\n");
    const [passage] = pageOf(await ask(BY), `${SHARED}/knowledge/INDEX.md`);
    expect(passage.moved).toMatch(/^counter\/collecting\.md: It could not be told .*no page of that name/);
  });
});

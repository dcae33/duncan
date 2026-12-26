import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LoadedInstance } from "../workspaces/instance";

let TEST_ROOT: string;
let TEST_INSTANCE: LoadedInstance | undefined;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: TEST_INSTANCE?.workspaces[0].projectsDir ?? join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
      instance: TEST_INSTANCE,
    };
  },
}));

import { READ_ONLY_COMMANDS } from "../commands/read-only";
import { checkKnowledge } from "../knowledge/checks";
import { rootsFromProjectsDir, type KnowledgeRoots } from "../knowledge/layout";
import { parsePage } from "../knowledge/page";
import { keepKnowledge, proposeKnowledge } from "../knowledge/propose";
import { knowledgeText } from "../knowledge/proposed";
import { contentOf, proposalText } from "../rules/proposals";
import { searchKnowledge, type SearchOptions } from "../knowledge/search";
import { runDetect, type DetectOptions } from "../validation/invariants";
import { workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { makeWorkspacesFixture, renderPage, runCli, writeKnowledgeBase, type PageSpec, type WorkspacesFixture } from "./helpers/knowledge-fixture";

/** The connected projects of a knowledge page: how they are read, reported, proposed and searched. Fictional content only. */

let fixture: WorkspacesFixture;

const page = (connects: unknown, overrides: Partial<PageSpec> = {}): PageSpec => ({
  topic: "billing",
  title: "Billing",
  currentTruth: ["Invoices are written once a month."],
  changes: ["2026-10-01 Page written."],
  connects,
  ...overrides,
});
const parsed = (connects: unknown) => parsePage(renderPage(page(connects)), "billing");
const problemsOf = (connects: unknown) => parsed(connects).problems.map(({ rule, identifier }) => [rule, identifier]);
const invalid = (identifier: string) => ["knowledge-frontmatter-invalid", identifier];
const link = (project: string, how = "Shares the sign-in.") => ({ project, how });

const roots = (projectsDir: string): KnowledgeRoots => ({ ...rootsFromProjectsDir(projectsDir, fixture.root), ...workspaceContext(TEST_INSTANCE) });

beforeEach(async () => {
  fixture = await makeWorkspacesFixture({ work: ["acme-portal", "acme-ledger"], life: ["garden", "kitchen"] });
  TEST_ROOT = fixture.root;
  TEST_INSTANCE = loadInstance(fixture.root, "it");
});
afterEach(async () => {
  await fixture.cleanup();
});

describe("reading the connections of a page", () => {
  it("reads each entry trimmed, with its place in the list", () => {
    const { page: read, problems } = parsed([link("  garden  ", "  Feeds it.  "), link("kitchen")]);
    expect(problems).toEqual([]);
    expect(read.connects).toEqual([
      { project: "garden", how: "Feeds it.", entry: 1 },
      { project: "kitchen", how: "Shares the sign-in.", entry: 2 },
    ]);
  });

  it("gives a page without the field, or with an empty one, no field at all", () => {
    for (const value of [undefined, null, []]) {
      const { page: read, problems } = parsed(value);
      expect(problems).toEqual([]);
      expect("connects" in read).toBe(false);
    }
  });

  it("names a field that is no list", () => {
    for (const value of ["acme-portal", { project: "acme-portal" }, 7]) expect(problemsOf(value)).toEqual([invalid("connects")]);
  });

  it.each<[string, unknown]>([
    ["is no mapping", "acme-portal"],
    ["is a list", ["acme-portal"]],
    ["has no project", { how: "Words." }],
    ["has no words", { project: "acme-portal" }],
    ["has a blank project", { project: "  ", how: "Words." }],
    ["has blank words", { project: "acme-portal", how: " " }],
    ["has words that are no text", { project: "acme-portal", how: 4 }],
    ["has another key", { project: "acme-portal", how: "Words.", "acme-secret": true }],
    ["has two lines of words", { project: "acme-portal", how: "One.\nTwo." }],
    ["has words broken by a line separator", { project: "acme-portal", how: "One.\u2028Two." }],
    ["has words broken by a paragraph separator", { project: "acme-portal", how: "One.\u2029Two." }],
    ["has words over the limit", { project: "acme-portal", how: "x".repeat(201) }],
  ])("names an entry that %s by its number, quoting nothing of it, and reads the rest", (_case, entry) => {
    const { page: read, problems } = parsed([link("garden"), entry, link("kitchen")]);
    expect(problems.map(({ rule, identifier }) => [rule, identifier])).toEqual([invalid("connects[2]")]);
    expect(problems[0].message).not.toMatch(/acme|Words|One\.|xxx/);
    expect(read.connects?.map(({ project }) => project)).toEqual(["garden", "kitchen"]);
  });

  it("takes words of exactly the limit", () => {
    expect(problemsOf([link("garden", "x".repeat(200))])).toEqual([]);
  });

  it("reads the first 50 places and names the rest as one problem", () => {
    const many = Array.from({ length: 51 }, (_, at) => link(`project-${at}`));
    const { page: read, problems } = parsed(many);
    expect(read.connects).toHaveLength(50);
    expect(problems.map(({ identifier }) => identifier)).toEqual(["connects"]);
    expect(parsed(Array.from({ length: 10_000 }, () => 1)).problems).toHaveLength(51);
  });
});

/** The knowledge findings of a project as validate gives them. */
const findings = async (project: string, options: DetectOptions = {}) =>
  (await runDetect(project, options)).violations.filter(({ rule }) => rule.startsWith("knowledge-"));

async function write(projectsDir: string, project: string, connects: unknown): Promise<void> {
  await writeKnowledgeBase(projectsDir, project, [page(connects)]);
}

describe("what validate reports", () => {
  it("reports, on a page that never leaves, a project the install does not hold by its name, the page's own and one named twice", async () => {
    await write(fixture.work, "acme-portal", [link("nowhere"), link("acme-portal"), link("garden"), link("garden"), link("acme-ledger")]);
    const found = await findings("acme-portal");
    expect(found.map(({ rule, identifier }) => [rule, identifier])).toEqual([invalid("connects[1]"), invalid("connects[2]"), invalid("connects[4]")]);
    expect(found[0].message).toContain('"nowhere"');
    expect(found[1].message).toContain("own project");
    expect(found[2].message).toContain("connection 3");
  });

  it.each(["constructor", "__proto__", "toString", "../work/projects/acme-portal", "/etc", "Garden", ".", "a/b"])("takes %s as a project that is not there", async (name) => {
    await write(fixture.work, "acme-portal", [link(name)]);
    expect((await findings("acme-portal")).map(({ identifier }) => identifier)).toEqual(["connects[1]"]);
  });

  it("reports first and alone, on a page that may be synced, a project that never leaves, and never names it", async () => {
    await write(fixture.life, "garden", [link("acme-portal"), link("acme-portal"), link("not-mounted"), link("kitchen")]);
    const found = await findings("garden");
    expect(found.map(({ identifier }) => identifier)).toEqual(["connects[1]", "connects[2]", "connects[3]"]);
    for (const { message } of found) expect(message).toContain("may be synced");
    expect(JSON.stringify(found)).not.toMatch(/acme|not-mounted/);
  });

  it("reports the page's own project and a repeat on a page that may be synced by number alone", async () => {
    await write(fixture.life, "garden", [link("garden"), link("kitchen"), link("kitchen")]);
    const found = await findings("garden");
    expect(found.map(({ identifier }) => identifier)).toEqual(["connects[1]", "connects[3]"]);
    expect(JSON.stringify(found.map(({ identifier, message }) => [identifier, message]))).not.toContain("kitchen");
  });

  it("keeps the name back however the caller hands the folder over", async () => {
    await write(fixture.life, "garden", [link("acme-portal")]);
    const handed = await findings("garden", { projectsDir: fixture.life, rootDir: fixture.root });
    const readOnly = await READ_ONLY_COMMANDS.get("validate")!.run({ rootDir: fixture.root, ...workspaceContext(TEST_INSTANCE) } as never, { project: "garden" });
    for (const answer of [handed, readOnly]) {
      expect(JSON.stringify(answer)).toContain("connects[1]");
      expect(JSON.stringify(answer)).not.toContain("acme");
    }
    const printed = runCli(fixture.root, "validate", { project: "garden" }).stdout;
    expect(printed).toContain("connects[1]");
    expect(printed).not.toContain("acme");
  });

  it("counts a page whose workspace has no known kind as one that may be synced, and a project of unknown kind as one that never leaves", async () => {
    await write(fixture.work, "acme-portal", [link("acme-ledger")]);
    await write(fixture.life, "garden", [link("kitchen")]);
    const folders = [{ name: "work", projectsDir: fixture.work }, { name: "life", projectsDir: fixture.life }];
    const base = rootsFromProjectsDir(fixture.work, fixture.root);
    const unknownPage = await checkKnowledge({ ...base, workspaces: folders }, "acme-portal");
    const elsewhere = await checkKnowledge({ ...base, workspaces: [] }, "acme-portal");
    const unknownTarget = await checkKnowledge({ ...base, projectsDir: fixture.life, workspaces: [folders[0], { ...folders[1], boundary: undefined }] }, "garden");
    for (const found of [unknownPage, elsewhere, unknownTarget]) {
      expect(found.map(({ identifier }) => identifier)).toEqual(["connects[1]"]);
      expect(JSON.stringify(found.map(({ message }) => message))).not.toMatch(/acme|kitchen/);
    }
  });

  it("tells all in an install without workspaces", async () => {
    const projectsDir = join(fixture.root, "plain", "projects");
    await mkdir(join(projectsDir, "other"), { recursive: true });
    await write(projectsDir, "demo", [link("other"), link("nowhere")]);
    const found = await checkKnowledge(rootsFromProjectsDir(projectsDir, fixture.root), "demo");
    expect(found.map(({ identifier }) => identifier)).toEqual(["connects[2]"]);
    expect(found[0].message).toContain('"nowhere"');
  });
});

describe("proposing connections", () => {
  const places = (projectsDir: string) => ({ ...roots(projectsDir), place: "the workspace" });
  const propose = (projectsDir: string, project: string, fields: Record<string, unknown>) =>
    proposeKnowledge({ project, pages: [{ topic: "billing", ...fields }] }, places(projectsDir), "2026-10-02");
  const fresh = async (projectsDir: string, project: string, fields: Record<string, unknown>) => {
    await mkdir(join(projectsDir, project, "decisions"), { recursive: true });
    await writeFile(join(projectsDir, project, "decisions", "2026-10-01-monthly.md"), "# Monthly\n\nText.\n", "utf-8");
    return propose(projectsDir, project, { answer: "Monthly.", facts: [{ says: "Invoices are written once a month.", source: "decisions/2026-10-01-monthly.md" }], ...fields });
  };
  const standing = async (projectsDir: string, project: string) =>
    parsePage(await readFile(join(projectsDir, project, "knowledge", "billing.md"), "utf-8"), "billing").page.connects?.map(({ project: name }) => name);

  it("writes the list a page is given, and the person reads what comes and what goes", async () => {
    const first = await fresh(fixture.work, "acme-portal", { connects: [link("acme-ledger", "Reads its totals.")] });
    expect(knowledgeText(first)).toContain("Connected projects:\n- acme-ledger: Reads its totals.");
    keepKnowledge(first, fixture.root, join(fixture.work, "acme-portal"));
    expect(await standing(fixture.work, "acme-portal")).toEqual(["acme-ledger"]);

    const kept = await propose(fixture.work, "acme-portal", {});
    expect(knowledgeText(kept)).not.toContain("Connected projects");
    expect(parsePage(kept.files[0].text, "billing").page.connects).toHaveLength(1);

    const replaced = await propose(fixture.work, "acme-portal", { connects: [link("garden")] });
    expect(knowledgeText(replaced)).toContain("Connected projects, no longer:\n- acme-ledger: Reads its totals.\nConnected projects, from now on:\n- garden: Shares the sign-in.");
    expect(knowledgeText(replaced)).not.toContain("Its statements stay as they are");
    expect(replaced.files[0].text).toContain("2026-10-02 Brought up to date.");

    const emptied = await propose(fixture.work, "acme-portal", { connects: [] });
    expect(emptied.files[0].text).not.toContain("connects");
    expect(knowledgeText(emptied)).toContain("Connected projects, no longer:\n- acme-ledger: Reads its totals.");
  });

  it("refuses what validate would report, naming no project that never leaves", async () => {
    const refused = async (connects: unknown) => fresh(fixture.life, "garden", { connects }).then(() => "taken", (error: Error) => error.message);
    for (const connects of [[link("acme-portal")], [link("acme-portal"), link("acme-portal")], [{ project: "acme-portal", how: "One.\nTwo." }], [{ ...link("acme-portal"), "acme-key": 1 }], ["acme-portal"]]) {
      const said = await refused(connects);
      expect(said).toContain("billing: ");
      expect(said).not.toContain("acme");
    }
    expect(await refused("acme-portal")).toContain("connects is a list");
    expect(await refused([link("garden")])).toContain("own project");
    expect(await refused([link("kitchen")])).toBe("taken");
  });

  it("takes the list through the command, which knows the kinds of the workspaces", async () => {
    await mkdir(join(fixture.life, "garden", "decisions"), { recursive: true });
    await writeFile(join(fixture.life, "garden", "decisions", "2026-10-01-monthly.md"), "# Monthly\n\nText.\n", "utf-8");
    const input = { project: "garden", pages: [{ topic: "billing", answer: "Monthly.", facts: [{ says: "Monthly.", source: "decisions/2026-10-01-monthly.md" }], connects: [link("acme-portal")] }] };
    const result = runCli(fixture.root, "knowledge-propose", input);
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain("may be synced");
    expect(result.stdout + result.stderr).not.toContain("acme-portal");
  });
});

describe("what the search tells", () => {
  const search = (projectsDir: string, options: SearchOptions) => searchKnowledge(roots(projectsDir), options);

  it("gives each connection beside the page it found, and no field for a page without", async () => {
    await writeKnowledgeBase(fixture.work, "acme-portal", [page([link("acme-ledger", "Reads its totals.")]), page(undefined, { topic: "refunds", title: "Refunds" })]);
    const { hits } = await search(fixture.work, { query: "billing refunds invoices", project: "acme-portal" });
    expect(hits.find(({ topic }) => topic === "billing")?.connects).toEqual([{ project: "acme-ledger", how: "Reads its totals." }]);
    expect("connects" in hits.find(({ topic }) => topic === "refunds")!).toBe(false);
  });

  it("finds a page by the connected project's name, as by a statement, and not by the words", async () => {
    await write(fixture.work, "acme-portal", [link("acme-ledger", "Shares the sign-in.")]);
    const named = await search(fixture.work, { query: "ledger", project: "acme-portal" });
    expect(named.hits.map(({ topic, score, lines }) => [topic, score, lines.map(({ text }) => text)])).toEqual([["billing", 1, ["Invoices are written once a month."]]]);
    expect((await search(fixture.work, { query: "sign", project: "acme-portal" })).hits).toEqual([]);
  });

  const QUESTIONS = ["acme portal", "billing", "not mounted invoices", "month"];

  it("answers a page that may be synced as if a connection held back were not written, byte for byte", async () => {
    const answered = async (connects: unknown) => {
      await write(fixture.life, "garden", connects);
      const answers = [];
      for (const query of QUESTIONS) for (const budget of [1500, 330, 100]) answers.push(JSON.stringify(await search(fixture.life, { query, budget })));
      return answers;
    };
    const plain = await answered(undefined);
    expect(await answered([link("acme-portal", "x".repeat(200)), link("not-mounted")])).toEqual(plain);
    const mixed = await answered([link("acme-portal"), link("kitchen")]);
    expect(mixed).toEqual(await answered([link("kitchen")]));
    expect(mixed).not.toEqual(plain);
    expect(mixed.join()).not.toContain('"project":"acme');
  });

  it("tells all on a page that never leaves", async () => {
    await write(fixture.work, "acme-portal", [link("acme-ledger"), link("garden"), link("not-mounted")]);
    const { hits } = await search(fixture.work, { query: "billing" });
    expect(hits[0].connects?.map(({ project }) => project)).toEqual(["acme-ledger", "garden", "not-mounted"]);
  });

  it("keeps the name back through the command, which knows the kinds of the workspaces", async () => {
    await write(fixture.life, "garden", [link("acme-portal"), link("kitchen")]);
    for (const input of [{ query: "billing" }, { query: "billing", project: "garden" }]) {
      const printed = runCli(fixture.root, "knowledge-search", input).stdout;
      expect(printed).toContain('"connects":[{"project":"kitchen"');
      expect(printed).not.toContain("acme");
    }
  });

  const long = (from: number, count: number) => Array.from({ length: count }, (_, at) => link(`project-${from + at}`, `${"word ".repeat(38)}end`));

  it("holds the budget with fifty connections, keeping the first two and saying it was shortened", async () => {
    await write(fixture.work, "acme-portal", long(0, 50));
    const result = await search(fixture.work, { query: "billing", project: "acme-portal" });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(1500);
    expect(result.truncated).toBe(true);
    const kept = result.hits[0].connects!.map(({ project }) => project);
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(kept).toEqual(Array.from({ length: kept.length }, (_, at) => `project-${at}`));
    expect(result.hits[0].lines).toHaveLength(1);
  });

  const full = (topic: string): PageSpec =>
    page(long(0, 3), { topic, title: `Invoices ${topic}`, currentTruth: [1, 2, 3].map((at) => `Invoices of ${topic} are written once a month, rule ${at} of them.`) });

  it("leaves out in turn the further connections, the lower findings' lines and pages, the first two, then the best page's lines", async () => {
    await writeKnowledgeBase(fixture.work, "acme-portal", ["first", "second", "third"].map(full));
    const shape = async (budget: number) => {
      const result = await search(fixture.work, { query: "invoices", project: "acme-portal", budget });
      return { result, shape: result.hits.map(({ lines, connects }) => `${lines.length}/${connects?.length ?? 0}`).join(" ") };
    };
    const whole = await shape(100_000);
    expect(whole.shape).toBe("3/3 3/3 3/3");
    const usual = await shape(1500);
    expect(JSON.stringify(usual.result).length).toBeLessThanOrEqual(1500);
    expect(usual.result.truncated).toBe(true);
    expect(usual.result.hits[0].connects).toHaveLength(2);

    const seen: string[] = [];
    for (let budget = JSON.stringify(whole.result).length; budget > 100; budget -= 10) {
      const next = (await shape(budget)).shape;
      if (seen.at(-1) !== next) seen.push(next);
    }
    const order = [
      ...["3/3 3/3 3/3", "3/3 3/3 3/2", "3/3 3/3 3/1", "3/3 3/3 3/0", "3/3 3/2 3/0", "3/3 3/1 3/0", "3/3 3/0 3/0", "3/2 3/0 3/0"],
      ...["3/2 3/0 2/0", "3/2 3/0 1/0", "3/2 3/0 0/0", "3/2 2/0 0/0", "3/2 1/0 0/0", "3/2 0/0 0/0"],
      ...["3/2 0/0", "3/2", "3/1", "3/0", "2/0", "1/0", "0/0"],
    ];
    // A step of the budget may pass over a state, never put one before an earlier one.
    const places = seen.map((state) => order.indexOf(state));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(seen).toContain("3/2");
  });
});

describe("a proposal that takes out a connection that is told nowhere", () => {
  const taken = async () => {
    await writeKnowledgeBase(fixture.life, "garden", [page([link("kitchen", "Cooks its harvest."), link("acme-portal", "Holds the ledger of it.")])]);
    const places = { ...roots(fixture.life), place: "the workspace" };
    return proposeKnowledge({ project: "garden", pages: [{ topic: "billing", connects: [] }] }, places, "2026-10-02");
  };
  const told = "Connected projects, no longer:\n- kitchen: Cooks its harvest.\n- entry 2 of the page as it stands, a connection that is told nowhere";

  it("says it by the number of its entry, with neither name nor words, also once saved and read back", async () => {
    const input = await taken();
    expect(knowledgeText(input)).toContain(`${told}\n`);
    expect(knowledgeText(input)).not.toMatch(/acme|ledger of it/);
    const read = contentOf("knowledge", JSON.parse(JSON.stringify(input)));
    expect(proposalText(read, {} as never)).toBe(knowledgeText(input));
  });

  it("reads a saved proposal without the field as before, and refuses another form of it", async () => {
    const input = await taken();
    const [changed, ...rest] = input.files;
    const { heldBack, ...old } = changed;
    expect(heldBack).toEqual([2]);
    const read = contentOf("knowledge", { ...input, files: [old, ...rest] });
    expect(proposalText(read, {} as never)).toContain("- acme-portal: Holds the ledger of it.");
    for (const wrong of ["2", [0], [1.5], ["2"]]) expect(() => contentOf("knowledge", { ...input, files: [{ ...old, heldBack: wrong }, ...rest] })).toThrow("needs files");
  });

  it("says nothing of a connection held back that stays on the page", async () => {
    await writeKnowledgeBase(fixture.life, "garden", [page([link("acme-portal", "Holds the ledger of it.")])]);
    const input = await proposeKnowledge({ project: "garden", pages: [{ topic: "billing" }] }, { ...roots(fixture.life), place: "the workspace" }, "2026-10-02");
    expect(knowledgeText(input)).not.toMatch(/Connected projects|told nowhere|acme|ledger of it/);
    expect(knowledgeText(input)).toContain("Its statements stay as they are");
  });

  it("gives no field where nothing is held back", async () => {
    await writeKnowledgeBase(fixture.life, "garden", [page([link("kitchen")])]);
    const input = await proposeKnowledge({ project: "garden", pages: [{ topic: "billing", connects: [] }] }, { ...roots(fixture.life), place: "the workspace" }, "2026-10-02");
    expect(input.files.some((file) => "heldBack" in file)).toBe(false);
  });
});

describe("a frontmatter with connections that does not parse", () => {
  const read = (...front: string[]) => parsePage(["---", "topic: billing", "title: Billing", ...front, "---", "", "# Billing", ""].join("\n"), "billing");
  const said = (...front: string[]) => read(...front).problems.filter(({ identifier }) => identifier === "frontmatter").map(({ message }) => message);

  it.each<[string, string[], number]>([
    ["an alias", ["connects:", "  - project: *acme-portal", "    how: Words."], 5],
    ["a quote left open", ["connects:", '  - project: "acme-portal', "    how: Words."], 6],
    ["the same field twice", ["connects: [{ project: acme-portal, how: x }]", "connects: []"], 5],
    ["a quoted field name", ['"connects":', "  - project: *acme-portal", "    how: Words."], 5],
  ])("says the line of %s and none of the parser's words", (_case, front, line) => {
    expect(said(...front)).toEqual([`The frontmatter does not parse as YAML at line ${line}.`]);
  });

  it("keeps the parser's words for a page without the field", () => {
    expect(said("owner: *nobody")).toEqual([expect.stringMatching(/^The frontmatter does not parse as YAML: Unresolved alias .*nobody/)]);
  });

  it("warns of nothing, so no warning quotes a name", () => {
    const warned = jest.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const printed = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      read("connects:", "  - project: !acme-portal x", "    how: Words.");
      read("connects:", "  - ? [acme-portal, secret]", "    : Words.");
      expect([...warned.mock.calls, ...printed.mock.calls]).toEqual([]);
    } finally {
      warned.mockRestore();
      printed.mockRestore();
    }
  });
});

describe("a project name no folder can have", () => {
  it("is a malformed entry over 255 characters, named by its number", () => {
    expect(problemsOf([link("x".repeat(255))])).toEqual([]);
    const { page: read, problems } = parsed([link("garden"), link("x".repeat(256))]);
    expect(problems.map(({ identifier, message }) => [identifier, message])).toEqual([["connects[2]", "Connection 2 names a project of more than 255 characters."]]);
    expect(read.connects?.map(({ project }) => project)).toEqual(["garden"]);
  });
});

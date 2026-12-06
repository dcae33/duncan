// scaffold -> self-improving/metadata -> utils/files -> config (import.meta); mocked so the suite loads.
jest.mock("../config.js", () => ({ config: {} }));

import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scaffoldKnowledge } from "../knowledge/scaffold";
import { parseIndex, parsePage } from "../knowledge/page";
import { listPageTopics, type KnowledgeRoots } from "../knowledge/layout";

let roots: KnowledgeRoots;
const dir = (): string => join(roots.projectsDir, "demo", "knowledge");
const rel = (name: string): string => `domains/it/projects/demo/knowledge/${name}`;

async function snapshot(): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of (await readdir(dir())).sort()) files[name] = await readFile(join(dir(), name), "utf-8");
  return files;
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "knowledge-scaffold-"));
  roots = { rootDir: root, projectsDir: join(root, "domains", "it", "projects"), codebasesDir: join(root, "codebases") };
  await mkdir(join(roots.projectsDir, "demo"), { recursive: true });
});
afterEach(async () => {
  await rm(roots.rootDir, { recursive: true, force: true });
});

describe("knowledge-scaffold", () => {
  it("creates the index and the template on the first run", async () => {
    const result = await scaffoldKnowledge(roots, "demo");
    expect(result).toEqual({ project: "demo", created: [rel("INDEX.md"), rel("_template.md")], kept: [], updated: [] });

    const index = await readFile(join(dir(), "INDEX.md"), "utf-8");
    expect(index).toMatch(/^# Demo\n/);
    expect(index).toMatch(/^Stack: /m);
    expect(index).toMatch(/^## Topics$/m);
    expect(parseIndex(index).entries).toEqual([]);

    const template = await readFile(join(dir(), "_template.md"), "utf-8");
    for (const key of ["topic:", "title:", "aliases:", "sources:", "verified:"]) expect(template).toContain(key);
    for (const heading of ["Current truth", "Where in code", "Why", "Common confusions", "Changes"]) {
      expect(template).toContain(`## ${heading}\n\n<!-- `);
    }
    expect(await listPageTopics(roots.projectsDir, "demo")).toEqual([]);
  });

  it("creates nothing and leaves every byte as it was on a second identical run", async () => {
    await scaffoldKnowledge(roots, "demo", ["roles-and-permissions"]);
    const before = await snapshot();
    const again = await scaffoldKnowledge(roots, "demo", ["roles-and-permissions"]);
    expect(again.created).toEqual([]);
    expect(again.updated).toEqual([]);
    expect(again.kept.sort()).toEqual([rel("INDEX.md"), rel("_template.md"), rel("roles-and-permissions.md")]);
    expect(await snapshot()).toEqual(before);
  });

  it("creates a page per named topic and an index bullet for each", async () => {
    const result = await scaffoldKnowledge(roots, "demo", ["roles-and-permissions", "stack"]);
    expect(result.created).toEqual([rel("INDEX.md"), rel("_template.md"), rel("roles-and-permissions.md"), rel("stack.md")]);
    const index = parseIndex(await readFile(join(dir(), "INDEX.md"), "utf-8"));
    expect(index.entries.map((entry) => [entry.topic, entry.title, entry.answer])).toEqual([
      ["roles-and-permissions", "Roles and permissions", ""],
      ["stack", "Stack", ""],
    ]);
  });

  it("appends bullets for pages created later, at the end of the Topics section", async () => {
    await scaffoldKnowledge(roots, "demo", ["stack"]);
    const indexPath = join(dir(), "INDEX.md");
    await writeFile(indexPath, `${await readFile(indexPath, "utf-8")}\n## Notes\n\nKept as written.\n`, "utf-8");
    const result = await scaffoldKnowledge(roots, "demo", ["stack", "roles"]);
    expect(result.created).toEqual([rel("roles.md")]);
    expect(result.updated).toEqual([rel("INDEX.md")]);
    const index = await readFile(indexPath, "utf-8");
    expect(parseIndex(index).entries.map((entry) => entry.topic)).toEqual(["stack", "roles"]);
    expect(index).toContain("## Notes\n\nKept as written.\n");
    expect(index.indexOf("(roles.md)")).toBeLessThan(index.indexOf("## Notes"));
  });

  it("lists every existing page when it writes the index afresh after INDEX.md was deleted", async () => {
    await scaffoldKnowledge(roots, "demo", ["roles-and-permissions", "stack"]);
    await rm(join(dir(), "INDEX.md"));
    const result = await scaffoldKnowledge(roots, "demo", ["exports"]);
    expect(result.created).toEqual([rel("INDEX.md"), rel("exports.md")]);
    const index = parseIndex(await readFile(join(dir(), "INDEX.md"), "utf-8"));
    expect(index.entries.map((entry) => entry.topic)).toEqual(["exports", "roles-and-permissions", "stack"]);
  });

  it("leaves an existing page with the same name untouched and reports it kept", async () => {
    await scaffoldKnowledge(roots, "demo");
    await writeFile(join(dir(), "roles.md"), "hand-written\n", "utf-8");
    const result = await scaffoldKnowledge(roots, "demo", ["roles"]);
    expect(result.kept).toContain(rel("roles.md"));
    expect(result.created).toEqual([]);
    expect(await readFile(join(dir(), "roles.md"), "utf-8")).toBe("hand-written\n");
  });

  it("writes pages and an index the parser reads without problems", async () => {
    await scaffoldKnowledge(roots, "demo", ["roles-and-permissions", "data-model"]);
    for (const topic of ["roles-and-permissions", "data-model"]) {
      const { page, problems } = parsePage(await readFile(join(dir(), `${topic}.md`), "utf-8"), topic);
      expect(problems).toEqual([]);
      expect(page.topic).toBe(topic);
      expect(page.aliases).toEqual([]);
      expect(page.sources).toEqual({});
      expect(page.verified).toEqual({});
      expect(page.currentTruth).toEqual([]);
    }
  });

  it("builds pages from the project's own template when it has one", async () => {
    await mkdir(dir(), { recursive: true });
    const custom =
      '---\ntopic: ""\ntitle: ""\n---\n\n# Title\n\nHouse note.\n\n## Current truth\n\n## Where in code\n\n## Why\n\n## Common confusions\n\n## Changes\n';
    await writeFile(join(dir(), "_template.md"), custom, "utf-8");
    await scaffoldKnowledge(roots, "demo", ["roles"]);
    const page = await readFile(join(dir(), "roles.md"), "utf-8");
    expect(page).toContain("# Roles\n\nHouse note.");
    expect(parsePage(page, "roles").problems).toEqual([]);
  });

  it("refuses a topic that is not kebab-case, naming it, and writes nothing", async () => {
    await expect(scaffoldKnowledge(roots, "demo", ["roles", "Data Model"])).rejects.toThrow('Invalid topic "Data Model"');
    await expect(readdir(dir())).rejects.toThrow();
  });

  it("refuses a project that does not exist", async () => {
    await expect(scaffoldKnowledge(roots, "nope")).rejects.toThrow('Project "nope" not found');
  });
});

describe("knowledge-scaffold in the CLI", () => {
  const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("appears in help and in dispatch, loaded lazily", () => {
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}knowledge-scaffold .*requires: project; optional topics\[\]/m);
    expect(cli).toContain('"knowledge-scaffold": cmdKnowledgeScaffold,');
    expect(cli.slice(0, cli.indexOf("function parseArgs"))).not.toMatch(/knowledge\//);
  });
});

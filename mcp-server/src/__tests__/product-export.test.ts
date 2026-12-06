import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The export regenerates the skills map, which loads the file helpers and so the configuration.
jest.mock("../config.js", () => ({ config: {} }));

import { exportProduct, ExportError, freshSetupState, removeSections } from "../product/export";
import { parseDenyList } from "../product/scan";
import { readSetupState } from "../setup/state";

const MANIFEST = `
version: 1
engine:
  - "engine-manifest.yaml"
  - "src/**"
  - "README.md"
  - "AGENTS.md"
  - "mcp-server/templates/**"
  - "playbooks/**"
  - "evals/README.md"
  - "projects/README.md"
instance:
  - "projects/**"
  - "evals/rows/**"
  - "playbooks/secret-one/**"
  - ".ai/**"
neutralized:
  - path: ".gitignore"
    template: "gitignore"
  - path: "conventions.md"
    removeSection:
      - "Learned"
      - "Stray block"
  - path: "playbooks/SKILLS.md"
    regenerate: skills-map
shipsEmpty:
  - "projects"
  - "evals/rows"
  - "notes"
`;

const DENY = parseDenyList(`
version: 1
patterns:
  - name: operator-name
    pattern: "Jane Roe"
  - name: employer-host
    pattern: "acme-corp.example"
`);

let source: string;
let work: string;

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

function skill(name: string, description: string): string {
  return ["---", `name: ${name}`, `description: ${description}`, `dedup-key: skill:${name}`, "---", `# ${name}`, ""].join("\n");
}

/** Every file under a directory, relative, sorted. */
async function listAll(root: string, relative = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
    const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await listAll(root, path)));
    else found.push(path);
  }
  return found.sort();
}

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "export-"));
  source = join(work, "parent");
  await put(source, "engine-manifest.yaml", MANIFEST);
  await put(source, "src/a.ts", "export const a = 1;\n");
  await put(source, "README.md", "A sample tool.\n");
  await put(source, "AGENTS.md", "Rules.\n");
  await put(source, "mcp-server/templates/product/gitignore", "node_modules/\n");
  await put(source, ".gitignore", "node_modules/\n# PERSONAL BRANCH: Jane Roe tracks the journal here\n/journal/\n");
  await put(
    source,
    "conventions.md",
    "# Conventions\n\n## Code\n\nKeep it simple.\n\n## Learned\n\nJane Roe says tabs.\n\n### Detail\n\nMore of hers.\n\n## Stray block (learned 2026-01-01)\n\nLong stray text.\n\n## Naming\n\nUse names.\n",
  );
  await put(source, "playbooks/alpha/SKILL.md", skill("alpha", "The alpha playbook"));
  await put(source, "playbooks/secret-one/SKILL.md", skill("secret-one", "Never ships"));
  await put(source, "playbooks/SKILLS.md", "# Skills Map\n\n- **alpha**\n- **secret-one**\n");
  await put(source, "projects/README.md", "Projects go here.\n");
  await put(source, "projects/shop/project.md", "By Jane Roe at acme-corp.example\n");
  await put(source, "evals/README.md", "Eval contract.\n");
  await put(source, "evals/rows/row.yaml", "id: mine\n");
  await put(source, ".ai/deny-list.yaml", "version: 1\n");
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

describe("exportProduct", () => {
  it("builds a clean tree: engine copied, instance left out, neutralized written neutral, empty folders created", async () => {
    const target = join(work, "child");
    const report = await exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY });

    const files = await listAll(target);
    expect(files).toEqual([
      ".ai/setup-state.yaml",
      ".gitignore",
      "AGENTS.md",
      "README.md",
      "conventions.md",
      "engine-manifest.yaml",
      "evals/README.md",
      "evals/rows/.gitkeep",
      "mcp-server/templates/product/gitignore",
      "notes/.gitkeep",
      "playbooks/SKILLS.md",
      "playbooks/alpha/SKILL.md",
      "projects/README.md",
      "src/a.ts",
    ]);

    // Not copied: instance data, the deny-list, the instance playbook.
    expect(files.join("\n")).not.toMatch(/project\.md|row\.yaml|secret-one|deny-list/);

    // Neutralized: the template, the sections removed (and only those), the rebuilt index.
    expect(await readFile(join(target, ".gitignore"), "utf-8")).toBe("node_modules/\n");
    const conventions = await readFile(join(target, "conventions.md"), "utf-8");
    expect(conventions).toBe("# Conventions\n\n## Code\n\nKeep it simple.\n\n## Naming\n\nUse names.\n");
    const map = await readFile(join(target, "playbooks/SKILLS.md"), "utf-8");
    expect(map).toContain("**alpha**");
    expect(map).not.toContain("secret-one");

    // A copied engine file is byte for byte the source's.
    expect(await readFile(join(target, "src/a.ts"), "utf-8")).toBe("export const a = 1;\n");

    expect(report).toMatchObject({ dryRun: false, ok: true, written: 14, scan: { ok: true, preview: false, findings: [] } });
    expect(report.counts).toEqual({ copy: 8, template: 1, "remove-section": 1, regenerate: 1, "create-empty": 2, generate: 1 });
  });

  it("writes a setup state marked incomplete, so the first-run gate applies", async () => {
    const target = join(work, "child");
    await exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY });
    const state = await readSetupState(join(target, ".ai/setup-state.yaml"));
    expect(state).toMatchObject({ present: true, completed: false, gated: true });
    expect(freshSetupState()).toContain("completed: false");
  });

  it("does not create a .gitkeep in a ships-empty folder that already holds a shipped file", async () => {
    const target = join(work, "child");
    await exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY });
    expect(existsSync(join(target, "projects/.gitkeep"))).toBe(false);
    expect(existsSync(join(target, "evals/rows/.gitkeep"))).toBe(true);
  });

  it("never runs git", async () => {
    const target = join(work, "child");
    await exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY });
    expect(existsSync(join(target, ".git"))).toBe(false);
  });

  it("dry run lists the plan, writes nothing and creates no target", async () => {
    const target = join(work, "child");
    const report = await exportProduct({ sourceRoot: source, target, denyList: DENY });
    expect(report.dryRun).toBe(true);
    expect(report.written).toBe(0);
    expect(existsSync(target)).toBe(false);
    expect(report.plan.map((item) => `${item.action} ${item.path}`)).toEqual(
      expect.arrayContaining([
        "copy src/a.ts",
        "template .gitignore",
        "remove-section conventions.md",
        "regenerate playbooks/SKILLS.md",
        "create-empty notes/.gitkeep",
        "generate .ai/setup-state.yaml",
      ]),
    );
    expect(report.plan.map((item) => item.path)).not.toContain("projects/shop/project.md");
    // The source is untouched too.
    expect((await stat(join(source, "conventions.md"))).isFile()).toBe(true);
    expect(await readFile(join(source, ".gitignore"), "utf-8")).toContain("Jane Roe");
  });

  it("dry run previews the scan over the text the plan would write", async () => {
    await put(source, "src/leak.ts", "// by Jane Roe\n");
    const report = await exportProduct({ sourceRoot: source, target: join(work, "child"), denyList: DENY });
    expect(report.scan.preview).toBe(true);
    expect(report.scan.findings).toEqual([{ file: "src/leak.ts", line: 1, column: 7, pattern: "operator-name", kind: "deny-list" }]);
    expect(existsSync(join(work, "child"))).toBe(false);
  });

  it("fails the export when a personal identifier is planted in an engine file, naming the file", async () => {
    await put(source, "src/leak.ts", "// contact Jane Roe\n");
    const target = join(work, "child");
    const failure = await exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ExportError);
    expect((failure as ExportError).message).toMatch(/src\/leak\.ts/);
    expect((failure as ExportError).message).toMatch(/1 findings in 1 files/);
    expect((failure as ExportError).findings).toEqual([{ file: "src/leak.ts", line: 1, column: 12, pattern: "operator-name", kind: "deny-list" }]);
    // The matched text is not in the message.
    expect((failure as ExportError).message).not.toContain("Jane");
  });

  it("fails on an identifier that survives in a neutralized file's kept text", async () => {
    await put(source, "conventions.md", "# Conventions\n\n## Code\n\nWritten at acme-corp.example.\n\n## Learned\n\nx\n");
    const failure = await exportProduct({ sourceRoot: source, target: join(work, "child"), dryRun: false, denyList: DENY }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ExportError);
    expect((failure as ExportError).message).toMatch(/conventions\.md/);
  });

  it("refuses a target that already holds files unless overwrite is given, and never deletes", async () => {
    const target = join(work, "child");
    await put(target, "existing.txt", "mine\n");
    await expect(exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY })).rejects.toThrow(/already holds files/);
    await expect(exportProduct({ sourceRoot: source, target, denyList: DENY })).rejects.toThrow(/already holds files/);

    const report = await exportProduct({ sourceRoot: source, target, dryRun: false, overwrite: true, denyList: DENY });
    expect(report.ok).toBe(true);
    expect(await readFile(join(target, "existing.txt"), "utf-8")).toBe("mine\n");
    expect(existsSync(join(target, "src/a.ts"))).toBe(true);
  });

  it("counts the files an overwrite would replace", async () => {
    const target = join(work, "child");
    await exportProduct({ sourceRoot: source, target, dryRun: false, denyList: DENY });
    const again = await exportProduct({ sourceRoot: source, target, overwrite: true, denyList: DENY });
    expect(again.overwrites).toBe(14);
  });

  it("refuses a target inside the source tree's own files, and the source itself", async () => {
    await expect(exportProduct({ sourceRoot: source, target: join(source, "src"), dryRun: false, denyList: DENY })).rejects.toThrow(/inside the source tree's own files/);
    await expect(exportProduct({ sourceRoot: source, target: source, dryRun: false, denyList: DENY })).rejects.toThrow(/source repository/);
    await expect(exportProduct({ sourceRoot: source, target: work, dryRun: false, denyList: DENY })).rejects.toThrow(/source repository/);
  });

  it("allows a new folder inside the source tree that holds none of its files, given relative to the source", async () => {
    const report = await exportProduct({ sourceRoot: source, target: "codebases/product", dryRun: false, denyList: DENY });
    expect(report.target).toBe(join(source, "codebases", "product"));
    expect(existsSync(join(source, "codebases", "product", "src", "a.ts"))).toBe(true);
  });

  it("refuses to export while a path is unclassified", async () => {
    await put(source, "stray/file.txt", "x\n");
    await expect(exportProduct({ sourceRoot: source, target: join(work, "child"), dryRun: false, denyList: DENY })).rejects.toThrow(/1 paths are unclassified.*stray\/file\.txt/);
  });

  it("names a missing template instead of writing a half tree", async () => {
    await rm(join(source, "mcp-server/templates/product/gitignore"));
    await expect(exportProduct({ sourceRoot: source, target: join(work, "child"), dryRun: false, denyList: DENY })).rejects.toThrow(/template mcp-server\/templates\/product\/gitignore, which does not exist/);
    expect(existsSync(join(work, "child"))).toBe(false);
  });
});

describe("removeSections", () => {
  const doc = "# Title\n\n## One\n\na\n\n## Two\n\nb\n\n### Two B\n\nc\n\n## Three\n\nd\n";

  it("drops a section with its subsections, up to the next heading of the same level", () => {
    expect(removeSections(doc, ["Two"]).text).toBe("# Title\n\n## One\n\na\n\n## Three\n\nd\n");
  });

  it("matches a heading by its start and reports a name that matched nothing", () => {
    const result = removeSections(doc, ["Th", "Missing"]);
    expect(result.text).toBe("# Title\n\n## One\n\na\n\n## Two\n\nb\n\n### Two B\n\nc\n");
    expect(result.notFound).toEqual(["Missing"]);
  });

  it("stops a section at a heading of a higher level", () => {
    expect(removeSections("## A\n\nx\n\n# Top\n\ny\n", ["A"]).text).toBe("# Top\n\ny\n");
  });

  it("does not read a # line inside a code fence as a heading", () => {
    const fenced = "## Keep\n\n```sh\n# comment\n```\n\n## Drop\n\n```sh\n## not a heading\n```\n\nmore\n\n## After\n\nz\n";
    expect(removeSections(fenced, ["Drop"]).text).toBe("## Keep\n\n```sh\n# comment\n```\n\n## After\n\nz\n");
  });

  it("keeps Windows line endings", () => {
    expect(removeSections("## A\r\nx\r\n## B\r\ny\r\n", ["A"]).text).toBe("## B\r\ny\r\n");
  });
});

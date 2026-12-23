import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// engine-paths -> mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { correctEnginePaths } from "../upgrade/engine-paths";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "engine-paths-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const MEMORY = [
  "- Read engine/1.0.0/domains/it/agent-rules.md before acting.",
  "- The retired guide engine/1.0.0/domains/it/retired.md is gone.",
  "- Already right: engine/domains/it/agent-rules.md.",
  "- Nothing else here.",
  "",
].join("\n");
const PLAN = "# Plan\n\nSee engine/1.0.0/domains/it/conventions.md first.\n";
const CLAUDE = "Rules in engine/1.0.0/domains/it/agent-rules.md.\n";

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}

async function install(): Promise<void> {
  await put("workspaces/main/workspace.yaml", "name: main\nsphere: main\nboundary: never-leaves\n");
  await put("instance.yaml", "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.1.0\n  migrations: []\n");
  for (const version of ["1.0.0", "1.1.0"]) {
    await put(`engine/${version}/domains/it/agent-rules.md`, `Rules of ${version}\n`);
    await put(`engine/${version}/domains/it/conventions.md`, `Conventions of ${version}\n`);
  }
  await put("engine/1.0.0/domains/it/retired.md", "Only the older version has this\n");
  await put("workspaces/main/memory/rule.md", MEMORY);
  await put("workspaces/main/profile.md", "Profile text without pointers.\n");
  await put("workspaces/main/projects/billing/plans/20260101-plan.md", PLAN);
  await put("CLAUDE.md", CLAUDE);
}

async function everyFile(folder = root): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(folder, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) files[join(entry.parentPath, entry.name)] = await readFile(join(entry.parentPath, entry.name), "utf-8");
  }
  return files;
}

const run = (extra: { dryRun?: boolean; installed?: boolean } = {}) => correctEnginePaths({ rootDir: root, domain: "it", installed: true, ...extra });

describe("engine-paths on an install with two engine folders", () => {
  it("lists a mention in a memory file with its line and what it becomes, and changes no file in the dry run", async () => {
    await install();
    const before = await everyFile();

    const report = await run();

    expect(report.status).toBe("pending");
    expect(report.dryRun).toBe(true);
    expect(report.files).toEqual([
      { file: "workspaces/main/memory/rule.md", mentions: [{ line: 1, mention: "engine/1.0.0/domains/it/agent-rules.md", now: "engine/domains/it/agent-rules.md", text: "- Read engine/1.0.0/domains/it/agent-rules.md before acting." }] },
    ]);
    expect(await everyFile()).toEqual(before);
  });

  it("corrects the mention in the applied run, leaves one whose target the newer folder lacks and names it", async () => {
    await install();

    const report = await run({ dryRun: false });

    expect(report.status).toBe("applied");
    expect(report.left).toEqual([
      {
        file: "workspaces/main/memory/rule.md",
        line: 2,
        mention: "engine/1.0.0/domains/it/retired.md",
        text: "- The retired guide engine/1.0.0/domains/it/retired.md is gone.",
        reason: "engine/1.1.0/domains/it/retired.md does not exist in engine/1.1.0",
      },
    ]);
    const memory = await readFile(join(root, "workspaces/main/memory/rule.md"), "utf-8");
    expect(memory.split("\n")).toEqual([
      "- Read engine/domains/it/agent-rules.md before acting.",
      "- The retired guide engine/1.0.0/domains/it/retired.md is gone.",
      "- Already right: engine/domains/it/agent-rules.md.",
      "- Nothing else here.",
      "",
    ]);
  });

  it("leaves a record that names the older folder, a root file and every engine file as they were, counting the record", async () => {
    await install();
    const before = await everyFile();

    const report = await run({ dryRun: false });

    expect(report.records).toEqual([{ folder: "workspaces/main/projects/billing/plans", files: 1, mentions: 1 }]);
    const after = await everyFile();
    const changed = Object.keys(after).filter((path) => after[path] !== before[path]);
    expect(changed).toEqual([join(root, "workspaces/main/memory/rule.md")]);
    expect(after[join(root, "CLAUDE.md")]).toBe(CLAUDE);
    expect(after[join(root, "workspaces/main/projects/billing/plans/20260101-plan.md")]).toBe(PLAN);
  });

  it("lists nothing in a second run, in the dry run and the applied one", async () => {
    await install();
    await run({ dryRun: false });

    for (const dryRun of [true, false]) {
      const again = await run({ dryRun });
      expect(again.status).toBe("nothing");
      expect(again.files).toEqual([]);
    }
  });

  it("does not take a longer path for the shorter one that has a target", async () => {
    await install();
    await put("workspaces/main/memory/rule.md", "See engine/1.0.0/domains/it and engine/1.0.0/domains/it/retired.md.\n");

    await run({ dryRun: false });

    expect(await readFile(join(root, "workspaces/main/memory/rule.md"), "utf-8")).toBe("See engine/domains/it and engine/1.0.0/domains/it/retired.md.\n");
  });
});

const LIVE_TEXT = "Load engine/1.0.0/domains/it/agent-rules.md first.\n";
const LIVE_FILES = ["workspaces/main/projects/billing/project.md", "workspaces/main/tools/capture.mjs", "workspaces/main/tools/helper.js", "workspaces/main/skills/notes/SKILL.md", ".claude/agents/reviewer.md", ".gemini/agents/reviewer.md"];

describe("engine-paths on the live files beyond memory", () => {
  const isNote = (file: string): boolean => file.startsWith("workspaces/") && file.endsWith(".md");
  const corrected = (file: string): string => LIVE_TEXT.replace("engine/1.0.0/", isNote(file) ? "engine/" : "engine/1.1.0/");

  it("lists a project description, scripts, a skill and the operator's own agent files, and writes nothing in the dry run", async () => {
    await install();
    for (const file of LIVE_FILES) await put(file, LIVE_TEXT);
    const before = await everyFile();

    const report = await run();

    expect(report.files.map((live) => live.file)).toEqual([...LIVE_FILES, "workspaces/main/memory/rule.md"].sort());
    expect(await everyFile()).toEqual(before);
  });

  it("corrects them in the applied run and leaves the agent files the product ships, a record and the root files", async () => {
    await install();
    for (const file of LIVE_FILES) await put(file, LIVE_TEXT);
    await put(".claude/agents/README.md", LIVE_TEXT);
    await put(".claude/agents/reviewer.example.md", LIVE_TEXT);
    await put(".claude/agents/nested/deep.md", LIVE_TEXT);

    await run({ dryRun: false });

    for (const file of LIVE_FILES) expect(await readFile(join(root, file), "utf-8")).toBe(corrected(file));
    for (const file of [".claude/agents/README.md", ".claude/agents/reviewer.example.md", ".claude/agents/nested/deep.md"]) expect(await readFile(join(root, file), "utf-8")).toBe(LIVE_TEXT);
    expect(await readFile(join(root, "workspaces/main/projects/billing/plans/20260101-plan.md"), "utf-8")).toBe(PLAN);
    expect(await readFile(join(root, "CLAUDE.md"), "utf-8")).toBe(CLAUDE);
  });

  it("corrects an agent file that names the engine folder by an absolute path, from the root on", async () => {
    await install();
    await put(".claude/agents/reviewer.md", `Persona: ${root}/engine/1.0.0/domains/it/agent-rules.md\n`);

    const report = await run({ dryRun: false });

    expect(report.files.map((live) => live.file)).toContain(".claude/agents/reviewer.md");
    expect(await readFile(join(root, ".claude/agents/reviewer.md"), "utf-8")).toBe(`Persona: ${root}/engine/1.1.0/domains/it/agent-rules.md\n`);
  });

  it("names an agent file's pointer whose target the folder in use lacks as left", async () => {
    await install();
    await put(".claude/agents/reviewer.md", "Persona: engine/1.0.0/domains/it/retired.md\n");

    const report = await run({ dryRun: false });

    expect(report.left).toContainEqual({ file: ".claude/agents/reviewer.md", line: 1, mention: "engine/1.0.0/domains/it/retired.md", text: "Persona: engine/1.0.0/domains/it/retired.md", reason: "engine/1.1.0/domains/it/retired.md does not exist in engine/1.1.0" });
    expect(await readFile(join(root, ".claude/agents/reviewer.md"), "utf-8")).toBe("Persona: engine/1.0.0/domains/it/retired.md\n");
  });
});

describe("engine-paths on whether an old engine folder is free", () => {
  const onlyCorrectable = "- Read engine/1.0.0/domains/it/agent-rules.md before acting.\n";

  it("holds the folder in the dry run while a live file names it and frees it after the applied correction", async () => {
    await install();
    await put("workspaces/main/memory/rule.md", onlyCorrectable);

    const dry = await run();
    expect(dry.folders).toEqual([{ path: "engine/1.0.0", mentions: 1, left: 0, free: false }]);

    const applied = await run({ dryRun: false });
    expect(applied.folders).toEqual([{ path: "engine/1.0.0", mentions: 0, left: 0, free: true }]);
    expect(applied.message).toContain("engine/1.0.0 is named by no live file and is free");
    expect((await run()).folders).toEqual([{ path: "engine/1.0.0", mentions: 0, left: 0, free: true }]);
  });

  it("holds the folder by an agent file that imports from it behind an at sign, and frees it after the correction", async () => {
    await install();
    await put("workspaces/main/memory/rule.md", "Nothing here.\n");
    const imports = (version: string): string => `@${root}/engine/${version}/domains/it/agent-rules.md\nAlso @engine/${version}/domains/it/agent-rules.md, not jane@engine/1.0.0/domains/it/agent-rules.md\n`;
    await put(".claude/agents/reviewer.md", imports("1.0.0"));

    const dry = await run();
    expect(dry.files.map((live) => live.file)).toEqual([".claude/agents/reviewer.md"]);
    expect(dry.folders).toEqual([{ path: "engine/1.0.0", mentions: 2, left: 0, free: false }]);

    const applied = await run({ dryRun: false });
    expect(applied.folders).toEqual([{ path: "engine/1.0.0", mentions: 0, left: 0, free: true }]);
    expect(await readFile(join(root, ".claude/agents/reviewer.md"), "utf-8")).toBe(imports("1.1.0"));
  });

  it("leaves the folder free when only a record names it", async () => {
    await install();
    await put("workspaces/main/memory/rule.md", "Nothing here.\n");

    const report = await run();

    expect(report.records).toEqual([{ folder: "workspaces/main/projects/billing/plans", files: 1, mentions: 1 }]);
    expect(report.folders).toEqual([{ path: "engine/1.0.0", mentions: 0, left: 0, free: true }]);
  });

  it("holds the folder by a pointer it cannot correct and counts it", async () => {
    await install();

    const applied = await run({ dryRun: false });

    expect(applied.folders).toEqual([{ path: "engine/1.0.0", mentions: 1, left: 1, free: false }]);
    expect(applied.message).toContain("engine/1.0.0 is still named by 1 live mention, 1 of them left as they are");
  });

  it("answers two old folders apart and leaves the one in use out", async () => {
    await install();
    await put("engine/0.9.0/domains/it/agent-rules.md", "Rules of 0.9.0\n");
    await put("engine/not-a-version/readme.md", "x\n");
    await put("workspaces/main/memory/rule.md", "- Read engine/0.9.0/domains/it/agent-rules.md before acting.\n- Also engine/1.0.0/domains/it/retired.md.\n");

    const dry = await run();
    expect(dry.folders).toEqual([
      { path: "engine/0.9.0", mentions: 1, left: 0, free: false },
      { path: "engine/1.0.0", mentions: 1, left: 1, free: false },
    ]);

    const applied = await run({ dryRun: false });
    expect(applied.folders).toEqual([
      { path: "engine/0.9.0", mentions: 0, left: 0, free: true },
      { path: "engine/1.0.0", mentions: 1, left: 1, free: false },
    ]);
  });
});

describe("engine-paths where the engine is the root", () => {
  it("answers that there is nothing to correct and writes nothing", async () => {
    await install();
    const before = await everyFile();

    const report = await run({ installed: false, dryRun: false });

    expect(report).toMatchObject({ status: "nothing", files: [], left: [], records: [] });
    expect(report.message).toMatch(/Nothing to correct/);
    expect(await everyFile()).toEqual(before);
  });
});

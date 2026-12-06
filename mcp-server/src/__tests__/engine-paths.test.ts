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
  "- Already right: engine/1.1.0/domains/it/agent-rules.md.",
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
      { file: "workspaces/main/memory/rule.md", mentions: [{ line: 1, mention: "engine/1.0.0/domains/it/agent-rules.md", now: "engine/1.1.0/domains/it/agent-rules.md" }] },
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
        reason: "engine/1.1.0/domains/it/retired.md does not exist in engine/1.1.0",
      },
    ]);
    const memory = await readFile(join(root, "workspaces/main/memory/rule.md"), "utf-8");
    expect(memory.split("\n")).toEqual([
      "- Read engine/1.1.0/domains/it/agent-rules.md before acting.",
      "- The retired guide engine/1.0.0/domains/it/retired.md is gone.",
      "- Already right: engine/1.1.0/domains/it/agent-rules.md.",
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

    expect(await readFile(join(root, "workspaces/main/memory/rule.md"), "utf-8")).toBe("See engine/1.1.0/domains/it and engine/1.0.0/domains/it/retired.md.\n");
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

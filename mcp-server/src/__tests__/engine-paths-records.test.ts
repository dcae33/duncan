import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// engine-paths -> mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { correctEnginePaths } from "../upgrade/engine-paths";
import { recordFolder } from "../workspaces/moved-mentions";

/** A file in a research folder and a file with a date in its name state what was read once, so engine-paths counts them as records and never rewrites them. */

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "engine-paths-records-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const MENTION = "The rules read from engine/1.0.0/domains/it/agent-rules.md held 900 words.\n";
const RESEARCH = "workspaces/main/projects/billing/research/2026-11-02-rules.md";
const DEEP_RESEARCH = "workspaces/main/projects/billing/research/older/notes.md";
const DATED = "workspaces/main/projects/billing/machine-handover-2026-12-09.md";
const MEMORY = "workspaces/main/memory/rule.md";
const AGENT = ".claude/agents/reviewer.md";

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}
const read = (path: string): Promise<string> => readFile(join(root, path), "utf-8");

async function install(): Promise<void> {
  await put("workspaces/main/workspace.yaml", "name: main\nsphere: main\nboundary: never-leaves\n");
  await put("instance.yaml", "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 1.1.0\n  migrations: []\n");
  for (const version of ["1.0.0", "1.1.0"]) await put(`engine/${version}/domains/it/agent-rules.md`, `Rules of ${version}\n`);
  for (const path of [RESEARCH, DEEP_RESEARCH, DATED, MEMORY, AGENT]) await put(path, MENTION);
}

const run = (dryRun: boolean) => correctEnginePaths({ rootDir: root, domain: "it", installed: true, dryRun });

describe("engine-paths and the records that state what was read", () => {
  it("counts a file in a research folder, at any depth, under records, and holds its bytes after an applied run", async () => {
    await install();
    const report = await run(false);
    expect(report.records).toContainEqual({ folder: "workspaces/main/projects/billing/research", files: 2, mentions: 2 });
    expect(report.files.map((live) => live.file)).not.toContain(RESEARCH);
    expect(await read(RESEARCH)).toBe(MENTION);
    expect(await read(DEEP_RESEARCH)).toBe(MENTION);
  });

  it("counts a file with a date in its name at the top of a project under its folder, and holds its bytes after an applied run", async () => {
    await install();
    const report = await run(false);
    expect(report.records).toContainEqual({ folder: "workspaces/main/projects/billing", files: 1, mentions: 1 });
    expect(report.files.map((live) => live.file)).not.toContain(DATED);
    expect(await read(DATED)).toBe(MENTION);
  });

  it("rewrites a memory file and an agent file with the same mention, as today", async () => {
    await install();
    const dry = await run(true);
    expect(dry.files.map((live) => live.file).sort()).toEqual([AGENT, MEMORY]);
    await run(false);
    expect(await read(MEMORY)).toBe(MENTION.replace("engine/1.0.0", "engine"));
    expect(await read(AGENT)).toBe(MENTION.replace("engine/1.0.0", "engine/1.1.0"));
  });

  it("does not count a mention in a record as naming the engine folder", async () => {
    await install();
    await run(false);
    expect((await run(true)).folders).toEqual([{ path: "engine/1.0.0", mentions: 0, left: 0, free: true }]);
  });

  it("leaves the shared scan of the migration, the mount and the move as it reads today", () => {
    expect(recordFolder(RESEARCH)).toBeUndefined();
    expect(recordFolder(DATED)).toBeUndefined();
    expect(recordFolder(RESEARCH, { dated: true })).toBe("workspaces/main/projects/billing/research");
    expect(recordFolder(DATED, { dated: true })).toBe("workspaces/main/projects/billing");
    expect(recordFolder(MEMORY, { dated: true })).toBeUndefined();
    expect(recordFolder("workspaces/main/projects/billing/history/2026-10.md")).toBe("workspaces/main/projects/billing/history");
    expect(recordFolder("workspaces/main/projects/billing/plans/20260101-plan.md")).toBe("workspaces/main/projects/billing/plans");
  });
});

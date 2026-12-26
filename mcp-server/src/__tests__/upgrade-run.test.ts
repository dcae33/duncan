import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// run -> mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { loadInstance } from "../workspaces/instance";
import { readEngineState } from "../upgrade/state";
import { upgrade, type RootFiles } from "../upgrade/run";
import { correctEnginePaths } from "../upgrade/engine-paths";
import type { CommandEngine } from "../config-root";
import type { Migration } from "../upgrade/registry";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "upgrade-run-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const INSTANCE = `version: 1
default: work
workspaces:
  - name: work
    path: workspaces/work
`;

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf-8");
}

async function instanceAt(engine = ""): Promise<void> {
  await put("workspaces/work/workspace.yaml", "name: work\nsphere: work\nboundary: never-leaves\n");
  await put("instance.yaml", INSTANCE + engine);
}

/** A migration that writes a marker file when applied, and fails when told to. */
function marker(id: string, version: string, options: { fail?: boolean } = {}): Migration {
  return {
    id,
    version,
    description: `marks ${id}`,
    async plan() {
      return [{ kind: "create", path: `${id}.marker` }];
    },
    async apply() {
      if (options.fail) throw new Error(`${id} broke`);
      await writeFile(join(root, `${id}.marker`), "done", "utf-8");
      return { changed: [`${id}.marker`], needsOperator: [`check ${id}.marker`] };
    },
  };
}

const NOTES = ["# Upgrade notes", "", "## 1.1.0", "", "Check the new setting.", "", "## 1.0.0", "", "Commit the move.", "", "## 0.9.0", "", "Old news.", ""].join("\n");

async function exists(path: string): Promise<boolean> {
  return stat(join(root, path)).then(
    () => true,
    () => false,
  );
}

describe("upgrade, nothing pending", () => {
  it("is a clean report when the recorded version equals the tree's", async () => {
    await instanceAt("engine:\n  version: 1.0.0\n  migrations: [001-a]\n");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [marker("001-a", "1.0.0")], notesText: NOTES });
    expect(report).toMatchObject({ status: "current", dryRun: true, engineVersion: "1.0.0", recordedVersion: "1.0.0", pending: [], notes: [], skipped: ["001-a"] });
    expect(report.message).toMatch(/Nothing to do/);
    expect(report.checkpoint).toBeUndefined();
  });

  it("treats an instance that recorded nothing as 0.9.0, which is current for a 0.9.0 tree", async () => {
    await instanceAt();
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "0.9.0", migrations: [marker("001-a", "1.0.0")] });
    expect(report).toMatchObject({ status: "current", recordedVersion: "0.9.0" });
  });
});

describe("upgrade, a tree older than the recorded version", () => {
  it("is refused with a message and changes nothing", async () => {
    await instanceAt("engine:\n  version: 1.1.0\n  migrations: [001-a]\n");
    const before = await read("instance.yaml");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations: [marker("001-a", "1.0.0")] });
    expect(report.status).toBe("refused");
    expect(report.message).toMatch(/last upgraded to engine 1\.1\.0.*working tree is engine 1\.0\.0.*only moves forward.*not upgraded in place.*migration of an instance into a new install/s);
    expect(await read("instance.yaml")).toBe(before);
  });
});

describe("upgrade, dry run", () => {
  it("is the default: lists the pending migrations and the notes between, and writes nothing", async () => {
    await instanceAt();
    const before = await read("instance.yaml");
    const report = await upgrade({
      rootDir: root,
      domain: "it",
      engineVersion: "1.1.0",
      migrations: [marker("001-a", "1.0.0"), marker("002-b", "1.1.0")],
      notesText: NOTES,
    });
    expect(report.status).toBe("pending");
    expect(report.dryRun).toBe(true);
    expect(report.pending.map((item) => [item.id, item.operations.map((operation) => operation.path)])).toEqual([
      ["001-a", ["001-a.marker"]],
      ["002-b", ["002-b.marker"]],
    ]);
    // The notes of every version after the recorded 0.9.0, up to the tree's 1.1.0, oldest first.
    expect(report.notes.map((note) => note.version)).toEqual(["1.0.0", "1.1.0"]);
    expect(report.notes[0].text).toBe("Commit the move.");
    expect(report.checkpoint).toBe("git branch checkpoint/before-upgrade-1.1.0");
    expect(report.message).toMatch(/Nothing was written/);
    expect(await read("instance.yaml")).toBe(before);
    expect(await exists("001-a.marker")).toBe(false);
  });

  it("reads UPGRADE.md from the root when no text is passed", async () => {
    await instanceAt();
    await put("UPGRADE.md", NOTES);
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [marker("001-a", "1.0.0")] });
    expect(report.notes.map((note) => note.version)).toEqual(["1.0.0"]);
  });

  it("reads UPGRADE.md from the engine folder when the engine sits in one of its own, and records the state under the root", async () => {
    await instanceAt("engine:\n  version: 0.9.0\n");
    await put("engine/1.0.0/UPGRADE.md", NOTES);
    await put("UPGRADE.md", "# Upgrade notes\n\n## 1.0.0\n\nNot the engine's.\n");
    const engineDir = join(root, "engine", "1.0.0");
    const dry = await upgrade({ rootDir: root, engineDir, domain: "it", engineVersion: "1.0.0", migrations: [marker("001-a", "1.0.0")] });
    expect(dry.notes).toEqual([{ version: "1.0.0", text: "Commit the move." }]);

    const applied = await upgrade({ rootDir: root, engineDir, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations: [marker("001-a", "1.0.0")] });
    expect(applied.status).toBe("applied");
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-a"] });
    expect(await exists("engine/1.0.0/instance.yaml")).toBe(false);
    expect(await read("engine/1.0.0/UPGRADE.md")).toBe(NOTES);
  });

  it("reports a newer tree with no migrations as pending, so the version still gets recorded", async () => {
    await instanceAt();
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [], notesText: NOTES });
    expect(report.status).toBe("pending");
    expect(report.pending).toEqual([]);
    expect(report.notes.map((note) => note.version)).toEqual(["1.0.0"]);
  });
});

describe("upgrade, apply", () => {
  it("applies in order, records each id and the version, and lists what changed and what needs the operator", async () => {
    await instanceAt();
    const report = await upgrade({
      rootDir: root,
      domain: "it",
      engineVersion: "1.1.0",
      dryRun: false,
      migrations: [marker("001-a", "1.0.0"), marker("002-b", "1.1.0")],
      notesText: NOTES,
    });
    expect(report.status).toBe("applied");
    expect(report.applied).toEqual([
      { id: "001-a", version: "1.0.0" },
      { id: "002-b", version: "1.1.0" },
    ]);
    expect(report.checkpoint).toBe("git branch checkpoint/before-upgrade-1.1.0");
    expect(report.changed).toEqual(["001-a.marker", "002-b.marker", "instance.yaml (engine 1.1.0 recorded)"]);
    expect(report.needsOperator.slice(0, 2)).toEqual(["check 001-a.marker", "check 002-b.marker"]);
    expect(report.needsOperator.join("\n")).toMatch(/upgrade notes for 1\.0\.0, 1\.1\.0/);
    expect(report.needsOperator.join("\n")).toMatch(/commit them yourself.*Upgrade to engine 1\.1\.0/);
    expect(report.commitMessage).toBe("Upgrade to engine 1.1.0");
    expect(readEngineState(root)).toEqual({ version: "1.1.0", migrations: ["001-a", "002-b"] });
    expect(await exists("001-a.marker")).toBe(true);
    // Other fields of the instance file survive.
    expect(loadInstance(root, "it").default).toBe("work");
    expect(await read("instance.yaml")).toContain("path: workspaces/work");
  });

  it("is idempotent: a second apply finds nothing pending", async () => {
    await instanceAt();
    const migrations = [marker("001-a", "1.0.0")];
    await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations });
    const again = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations });
    expect(again.status).toBe("current");
    expect(again.skipped).toEqual(["001-a"]);
  });

  it("records only the version when the new tree ships no migration", async () => {
    await instanceAt("engine:\n  version: 1.0.0\n  migrations: [001-a]\n");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.1", dryRun: false, migrations: [marker("001-a", "1.0.0")] });
    expect(report.status).toBe("applied");
    expect(report.applied).toEqual([]);
    expect(readEngineState(root)).toEqual({ version: "1.0.1", migrations: ["001-a"] });
  });

  it("stops at a failing migration, keeps the earlier ids, leaves the version and continues on the next run", async () => {
    await instanceAt();
    const broken = [marker("001-a", "1.0.0"), marker("002-b", "1.0.0", { fail: true }), marker("003-c", "1.0.0")];
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations: broken });
    expect(report.status).toBe("failed");
    expect(report.failed).toMatchObject({ id: "002-b", message: "002-b broke", notRun: ["003-c"] });
    expect(report.applied).toEqual([{ id: "001-a", version: "1.0.0" }]);
    expect(report.needsOperator.join("\n")).toMatch(/002-b failed: 002-b broke/);
    expect(readEngineState(root)).toEqual({ version: "0.9.0", migrations: ["001-a"] });
    expect(await exists("003-c.marker")).toBe(false);

    const fixed = [marker("001-a", "1.0.0"), marker("002-b", "1.0.0"), marker("003-c", "1.0.0")];
    const next = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations: fixed });
    expect(next.status).toBe("applied");
    expect(next.applied.map((item) => item.id)).toEqual(["002-b", "003-c"]);
    expect(next.skipped).toEqual(["001-a"]);
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-a", "002-b", "003-c"] });
  });
});

describe("upgrade with the engine's own migrations", () => {
  it("moves a legacy install to 1.0.0: dry run lists migration 001, apply creates the workspace, then nothing is pending", async () => {
    await put("domains/it/projects/README.md", "# Projects\n");
    await put("domains/it/projects/garden/project.md", "# Garden\nSee assistant/profile.md\n");
    await put("assistant/profile.md", "# Profile\n");
    await put("UPGRADE.md", NOTES);

    const dry = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0" });
    expect(dry.status).toBe("pending");
    expect(dry.recordedVersion).toBe("0.9.0");
    expect(dry.pending.map((item) => item.id)).toEqual(["001-legacy-to-main"]);
    expect(await exists("instance.yaml")).toBe(false);

    const applied = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false });
    expect(applied.status).toBe("applied");
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: ["001-legacy-to-main"] });
    expect(await read("workspaces/main/projects/garden/project.md")).toContain("workspaces/main/profile.md");
    expect(applied.needsOperator.join("\n")).toMatch(/git -C workspaces\/main init/);

    const after = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0" });
    expect(after.status).toBe("current");
    expect(after.message).toMatch(/Nothing to do/);
  });

  it("leaves a 0.9.0 tree alone", async () => {
    await put("domains/it/projects/garden/project.md", "# Garden\n");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "0.9.0", dryRun: false });
    expect(report.status).toBe("current");
    expect(await exists("instance.yaml")).toBe(false);
  });
});

/** The command of the folder engine/{name}/ of the root, as the entry reports where it sits. */
function sitsIn(name: string): CommandEngine {
  return { engineDir: join(root, "engine", name), inRootEngineFolder: true, name };
}

describe("upgrade of an install, run from the command of the version being taken", () => {
  async function twoEngines(): Promise<void> {
    await instanceAt("engine:\n  version: 1.0.0\n  migrations: [001-a]\n");
    await put("engine/1.0.0/UPGRADE.md", "# Upgrade notes\n\n## 1.0.0\n\nOld news.\n");
    await put("engine/1.1.0/UPGRADE.md", NOTES);
  }
  const registry = (): Migration[] => [marker("001-a", "1.0.0"), marker("002-b", "1.1.0")];

  it("reads the notes of the version being taken from the folder the command sits in, in the dry run and the applied run", async () => {
    await twoEngines();
    const common = { rootDir: root, domain: "it", engineVersion: "1.1.0", engineDir: join(root, "engine", "1.0.0"), command: sitsIn("1.1.0"), migrations: registry() };
    const dry = await upgrade(common);
    expect(dry.status).toBe("pending");
    expect(dry.notes).toEqual([{ version: "1.1.0", text: "Check the new setting." }]);
    const applied = await upgrade({ ...common, dryRun: false });
    expect(applied.status).toBe("applied");
    expect(applied.notes).toEqual([{ version: "1.1.0", text: "Check the new setting." }]);
  });

  it("refuses a command outside the root's engine folder, names the folder it would have to sit in and leaves instance.yaml as it was", async () => {
    await twoEngines();
    const before = await read("instance.yaml");
    const report = await upgrade({
      rootDir: root,
      domain: "it",
      engineVersion: "1.1.0",
      dryRun: false,
      command: { engineDir: "/work/checkout", inRootEngineFolder: false, name: "checkout" },
      migrations: registry(),
    });
    expect(report.status).toBe("refused");
    expect(report.message).toContain("/work/checkout");
    expect(report.message).toContain(join(root, "engine", "1.1.0"));
    expect(report.applied).toEqual([]);
    expect(await read("instance.yaml")).toBe(before);
    expect(await exists("002-b.marker")).toBe(false);
  });

  it("refuses a folder whose name is not the version the command carries, the same way", async () => {
    await twoEngines();
    const before = await read("instance.yaml");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", dryRun: false, command: sitsIn("unpacked"), migrations: registry() });
    expect(report.status).toBe("refused");
    expect(report.message).toContain("unpacked");
    expect(report.message).toContain(join(root, "engine", "1.1.0"));
    expect(await read("instance.yaml")).toBe(before);
    expect(await exists("001-a.marker")).toBe(false);
  });

  it("answers current from the old version's command, with each later version unpacked that holds a command and the line that runs it", async () => {
    await twoEngines();
    await put("engine/1.1.0/mcp-server/dist/cli.js", "");
    await put("engine/1.3.0/mcp-server/dist/cli.js", "");
    await put("engine/1.2.0/UPGRADE.md", NOTES);
    await put("engine/0.9.0/mcp-server/dist/cli.js", "");
    await put("engine/spare/mcp-server/dist/cli.js", "");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", engineDir: join(root, "engine", "1.0.0"), command: sitsIn("1.0.0"), migrations: [marker("001-a", "1.0.0")] });
    expect(report.status).toBe("current");
    expect(report.message).toMatch(/Nothing to do/);
    expect(report.newer).toEqual([
      { version: "1.1.0", command: "node engine/1.1.0/mcp-server/dist/cli.js upgrade '{}'" },
      { version: "1.3.0", command: "node engine/1.3.0/mcp-server/dist/cli.js upgrade '{}'" },
    ]);
  });

  it("names no later version where the engine is the root or none is unpacked", async () => {
    await twoEngines();
    const none = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", command: sitsIn("1.0.0"), migrations: [marker("001-a", "1.0.0")] });
    expect(none.newer).toBeUndefined();
    await put("engine/1.1.0/mcp-server/dist/cli.js", "");
    const asRoot = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [marker("001-a", "1.0.0")] });
    expect(asRoot.newer).toBeUndefined();
  });
});

describe("upgrade of an install, the root's files and an answer that fits the root", () => {
  async function installed(): Promise<void> {
    await instanceAt("engine:\n  version: 1.0.0\n  migrations: [001-a]\n");
    await put("engine/1.0.0/UPGRADE.md", "# Upgrade notes\n");
    await put("engine/1.1.0/UPGRADE.md", NOTES);
  }

  /** A stand-in for the generators that records what the instance said when it was called. */
  function fakeRootFiles(options: { fail?: boolean } = {}): RootFiles & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      kinds: ["the init files", "the host settings", "the command wrappers"],
      files: ["CLAUDE.md", ".claude/settings.json"],
      async write() {
        calls.push(await read("instance.yaml"));
        if (options.fail) throw new Error("no template");
        return { written: ["CLAUDE.md", ".claude/settings.json"], removedWrappers: [".claude/skills/retired/SKILL.md"], needsOperator: [] };
      },
    };
  }

  const run = (rootFiles: RootFiles, extra: Record<string, unknown> = {}) =>
    upgrade({
      rootDir: root,
      domain: "it",
      engineVersion: "1.1.0",
      engineDir: join(root, "engine", "1.0.0"),
      command: sitsIn("1.1.0"),
      rootFiles,
      migrations: [marker("001-a", "1.0.0"), marker("002-b", "1.1.0")],
      ...extra,
    });
  const textsOf = (report: Awaited<ReturnType<typeof run>>): string => [report.message, report.checkpoint, report.commitMessage, ...report.needsOperator].join("\n");

  it("names what the apply writes in the dry run and writes nothing", async () => {
    await installed();
    const rootFiles = fakeRootFiles();
    const report = await run(rootFiles);
    expect(report.status).toBe("pending");
    expect(report.willWrite).toEqual(rootFiles.kinds);
    expect(rootFiles.calls).toEqual([]);
    expect(await exists("002-b.marker")).toBe(false);
  });

  it("writes the root's files after the version is recorded, lists them under changed and the removed wrappers apart", async () => {
    await installed();
    const rootFiles = fakeRootFiles();
    const report = await run(rootFiles, { dryRun: false });
    expect(report.status).toBe("applied");
    expect(rootFiles.calls).toHaveLength(1);
    expect(rootFiles.calls[0]).toContain("version: 1.1.0");
    expect(report.changed).toEqual(expect.arrayContaining(["002-b.marker", "instance.yaml (engine 1.1.0 recorded)", "CLAUDE.md", ".claude/settings.json"]));
    expect(report.removedWrappers).toEqual([".claude/skills/retired/SKILL.md"]);
    expect(report.willWrite).toBeUndefined();
  });

  it("writes none of them when a migration fails", async () => {
    await installed();
    const rootFiles = fakeRootFiles();
    const report = await run(rootFiles, { dryRun: false, migrations: [marker("001-a", "1.0.0"), marker("002-b", "1.1.0", { fail: true })] });
    expect(report.status).toBe("failed");
    expect(rootFiles.calls).toEqual([]);
    expect(report.changed).not.toContain("CLAUDE.md");
  });

  it("tells the operator what is left when the generators fail, the version being recorded", async () => {
    await installed();
    const report = await run(fakeRootFiles({ fail: true }), { dryRun: false });
    expect(report.status).toBe("applied");
    expect(report.needsOperator.join("\n")).toMatch(/root files could not be written: no template.*gen-init-files and sync-wrappers/);
  });

  it("writes no root file where the engine is the root", async () => {
    await instanceAt("engine:\n  version: 1.0.0\n  migrations: [001-a]\n");
    const rootFiles = fakeRootFiles();
    const dry = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", rootFiles, migrations: [marker("001-a", "1.0.0")] });
    const applied = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", dryRun: false, rootFiles, migrations: [marker("001-a", "1.0.0")] });
    expect(rootFiles.calls).toEqual([]);
    expect(dry.willWrite).toBeUndefined();
    expect(applied.removedWrappers).toBeUndefined();
  });

  it("names no git command, checkpoint or commit message in a root that is no repository, and says what is left to the operator", async () => {
    await installed();
    const dry = await run(fakeRootFiles());
    expect(dry.checkpoint).toBeUndefined();
    expect(dry.commitMessage).toBeUndefined();
    expect(textsOf(dry)).not.toMatch(/git|checkpoint|commit/i);

    const applied = await run(fakeRootFiles(), { dryRun: false });
    expect(applied.checkpoint).toBeUndefined();
    expect(applied.commitMessage).toBeUndefined();
    expect(textsOf(applied)).not.toMatch(/git|checkpoint|commit/i);
    expect(applied.needsOperator).toEqual(
      expect.arrayContaining([
        "Start a new agent session, so that the host loads the new hooks and init files.",
        "The old engine folder engine/1.0.0 is left as it was and may be removed once engine-paths reports it free: ./duncan engine-paths '{}'. Nothing live names it now.",
      ]),
    );
  });

  it("keeps the git lines in an install whose root is a repository, and adds the session and old folder lines", async () => {
    await installed();
    await mkdir(join(root, ".git"));
    const dry = await run(fakeRootFiles());
    expect(dry.checkpoint).toBe("git branch checkpoint/before-upgrade-1.1.0");
    expect(dry.message).toMatch(/checkpoint command/);
    const applied = await run(fakeRootFiles(), { dryRun: false });
    expect(applied.commitMessage).toBe("Upgrade to engine 1.1.0");
    expect(applied.needsOperator.join("\n")).toMatch(/git status and git diff.*Upgrade to engine 1\.1\.0/);
    expect(applied.needsOperator).toContain("Start a new agent session, so that the host loads the new hooks and init files.");
  });

  it("keeps the git lines where the engine is the root, repository or not", async () => {
    await instanceAt();
    const dry = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [marker("001-a", "1.0.0")] });
    expect(dry.checkpoint).toBe("git branch checkpoint/before-upgrade-1.0.0");
    const applied = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", dryRun: false, migrations: [marker("001-a", "1.0.0")] });
    expect(applied.commitMessage).toBe("Upgrade to engine 1.0.0");
    expect(applied.needsOperator.join("\n")).not.toMatch(/new agent session|old engine folder/);
  });
});

describe("upgrade of an install, the live files that name the old engine folder", () => {
  const RULE = "- Read engine/1.0.0/domains/it/agent-rules.md before acting.\n- Nothing else here.\n";
  const PLAN = "# Plan\n\nSee engine/1.0.0/domains/it/conventions.md first.\n";

  async function withMentions(): Promise<void> {
    await instanceAt("engine:\n  version: 1.0.0\n  migrations: [001-a]\n");
    await put("engine/1.0.0/UPGRADE.md", "# Upgrade notes\n");
    await put("engine/1.1.0/UPGRADE.md", NOTES);
    await put("workspaces/work/memory/rule.md", RULE);
    await put("workspaces/work/projects/billing/plans/20260101-plan.md", PLAN);
    await put("CLAUDE.md", "Rules in engine/1.0.0/domains/it/agent-rules.md.\n");
  }

  const rootFiles: RootFiles = {
    kinds: ["the init files"],
    files: ["CLAUDE.md"],
    async write() {
      await put("CLAUDE.md", "Rules in engine/1.1.0/domains/it/agent-rules.md.\n");
      return { written: ["CLAUDE.md"], removedWrappers: [], needsOperator: [] };
    },
  };
  const run = (extra: Record<string, unknown> = {}) =>
    upgrade({
      rootDir: root,
      domain: "it",
      engineVersion: "1.1.0",
      engineDir: join(root, "engine", "1.0.0"),
      command: sitsIn("1.1.0"),
      rootFiles,
      migrations: [marker("001-a", "1.0.0")],
      ...extra,
    });

  it("lists a memory file with its line and the path under the new folder, counts a plan under its record folder and rewrites neither, in the dry run", async () => {
    await withMentions();
    const report = await run();
    expect(report.stale).toEqual([
      {
        file: "workspaces/work/memory/rule.md",
        mentions: [{ line: 1, mention: "engine/1.0.0/domains/it/agent-rules.md", now: "engine/1.1.0/domains/it/agent-rules.md" }],
      },
    ]);
    expect(report.records).toEqual([{ folder: "workspaces/work/projects/billing/plans", files: 1, mentions: 1 }]);
    expect(await read("workspaces/work/memory/rule.md")).toBe(RULE);
    expect(await read("workspaces/work/projects/billing/plans/20260101-plan.md")).toBe(PLAN);
  });

  it("counts a research file and a file with a date in its name under records, and lists the same files as engine-paths once the version is recorded", async () => {
    await withMentions();
    await put("workspaces/work/projects/billing/research/2026-11-02-rules.md", PLAN);
    await put("workspaces/work/projects/billing/handover-2026-12-09.md", PLAN);
    expect((await run()).records).toHaveLength(3);
    const report = await run({ dryRun: false });
    const paths = await correctEnginePaths({ rootDir: root, domain: "it", installed: true });
    expect(report.records).toEqual([
      { folder: "workspaces/work/projects/billing", files: 1, mentions: 1 },
      { folder: "workspaces/work/projects/billing/plans", files: 1, mentions: 1 },
      { folder: "workspaces/work/projects/billing/research", files: 1, mentions: 1 },
    ]);
    expect(paths.records).toEqual(report.records);
    expect(report.stale?.map((live) => live.file)).toEqual([...new Set([...paths.files.map((live) => live.file), ...paths.left.map((entry) => entry.file)])]);
  });

  it("carries the same list in the applied run, without the files that run wrote again", async () => {
    await withMentions();
    const report = await run({ dryRun: false });
    expect(report.status).toBe("applied");
    expect(report.stale?.map((live) => live.file)).toEqual(["workspaces/work/memory/rule.md"]);
    expect(report.records).toEqual([{ folder: "workspaces/work/projects/billing/plans", files: 1, mentions: 1 }]);
    expect(await read("workspaces/work/memory/rule.md")).toBe(RULE);
    expect(await read("workspaces/work/projects/billing/plans/20260101-plan.md")).toBe(PLAN);
  });

  it("carries the command line that corrects the list, in the dry run and the applied run, and names it for the operator", async () => {
    await withMentions();
    const dry = await run();
    const applied = await run({ dryRun: false });
    for (const report of [dry, applied]) {
      expect(report.correctWith).toBe("./duncan engine-paths '{}'");
      expect(report.needsOperator.join("\n")).toContain(report.correctWith);
    }
    expect(dry.needsOperator.join("\n")).not.toMatch(/git|checkpoint|commit/i);
  });

  it("carries no command line when the list is empty", async () => {
    await withMentions();
    await rm(join(root, "workspaces/work/memory/rule.md"));
    const dry = await run();
    const applied = await run({ dryRun: false });
    for (const report of [dry, applied]) {
      expect(report.stale).toEqual([]);
      expect(report.correctWith).toBeUndefined();
    }
    expect(dry.needsOperator.join("\n")).not.toContain("engine-paths");
    expect(applied.needsOperator.join("\n")).not.toContain("Show what would change");
    expect(applied.needsOperator.join("\n")).toContain("may be removed once engine-paths reports it free: ./duncan engine-paths '{}'. Nothing live names it now.");
  });

  it("leaves out a stray file at the root's top that names the old folder and lists a file the engine reads there", async () => {
    await withMentions();
    await put("notes.txt", "A person's note: engine/1.0.0/domains/it/agent-rules.md.\n");
    await put("config.json", '{"readme": "engine/1.0.0/domains/it/agent-rules.md"}\n');
    await put(".claude/settings.json", '{"hook": "engine/1.0.0/scripts/hook.sh"}\n');
    const report = await run();
    expect(report.stale?.map((live) => live.file)).toEqual([".claude/settings.json", "config.json", "workspaces/work/memory/rule.md"]);
  });

  it("keeps the files the upgrade itself writes out of the list, as before", async () => {
    await withMentions();
    await put("duncan", "engine/1.0.0\n");
    const report = await run({ rootFiles: { ...rootFiles, files: ["CLAUDE.md", "duncan"] } });
    expect(report.stale?.map((live) => live.file)).toEqual(["workspaces/work/memory/rule.md"]);
  });

  it("lists nothing where the engine is the root or the recorded version has no folder of its own", async () => {
    await withMentions();
    const asRoot = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", migrations: [marker("001-a", "1.0.0")] });
    expect(asRoot.stale).toBeUndefined();
    expect(asRoot.records).toBeUndefined();
    await rm(join(root, "engine", "1.0.0"), { recursive: true });
    await put("engine/1.0.0/UPGRADE.md", "# Upgrade notes\n");
    await rm(join(root, "engine", "1.0.0"), { recursive: true });
    const noFolder = await run();
    expect(noFolder.stale).toBeUndefined();
    expect(noFolder.records).toBeUndefined();
  });
});

describe("upgrade, and the service of the host", () => {
  const SENTENCE = "The service of the host names an old engine.";

  it("says what is handed in about the description in place, in a dry run, after the apply and when nothing is pending", async () => {
    await instanceAt("engine:\n  version: 1.0.0\n");
    const asked: string[] = [];
    const service = (engineDir: string): string | undefined => {
      asked.push(engineDir);
      return SENTENCE;
    };
    const dryRun = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", migrations: [], service });
    expect(dryRun.needsOperator).toContain(SENTENCE);
    const applied = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", migrations: [], service, dryRun: false });
    expect(applied.needsOperator).toContain(SENTENCE);
    const current = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", migrations: [], service });
    expect(current).toMatchObject({ status: "current", needsOperator: [SENTENCE] });
    expect(asked).toEqual([root, root, root]);
  });

  it("says nothing of a service where there is nothing to say", async () => {
    await instanceAt("engine:\n  version: 1.0.0\n");
    const report = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [], service: () => undefined });
    expect(report.needsOperator).toEqual([]);
  });
});

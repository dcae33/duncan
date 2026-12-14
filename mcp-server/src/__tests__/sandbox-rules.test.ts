import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter, transcriptFolderName } from "../models/claude-adapter";
import { HOOK_RECORD_FILES, HOOK_RECORD_FOLDERS, accessOf, describeSandbox, isPersonsFolder, machineFacts, makeSandboxFolders, type MachineFacts, type SandboxDescription, type SandboxInstall, type SandboxRequest } from "../sandbox/rules";

let root: string;
let home: string;
let install: SandboxInstall;
let facts: MachineFacts;

function executable(path: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
}

beforeEach(() => {
  // Not under /tmp, where a session sees a folder of its own instead.
  root = realpathSync(mkdtempSync(join("/var/tmp", "duncan-sandbox-rules-")));
  home = join(root, "home");
  const installRoot = join(root, "install");
  mkdirSync(join(installRoot, "workspaces", "main"), { recursive: true });
  mkdirSync(join(root, "elsewhere", "home-workspace"), { recursive: true });
  install = {
    rootDir: installRoot,
    workspaces: [
      { name: "main", dir: join(installRoot, "workspaces", "main") },
      { name: "home", dir: join(root, "elsewhere", "home-workspace") },
    ],
  };

  // A CLI installed in the home, found through a link on the path, as its installer leaves it.
  executable(join(home, ".local", "share", "claude", "versions", "2.0.0"));
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  symlinkSync(join(home, ".local", "share", "claude", "versions", "2.0.0"), join(home, ".local", "bin", "claude"));
  executable(join(home, ".nvm", "versions", "node", "v24.0.0", "bin", "node"));
  executable(join(root, "system", "bin", "git"));

  const cli = join(home, ".claude");
  mkdirSync(join(cli, "hooks"), { recursive: true });
  mkdirSync(join(cli, "skills"), { recursive: true });
  mkdirSync(join(cli, "projects", "-other-project"), { recursive: true });
  mkdirSync(join(cli, "file-history"), { recursive: true });
  writeFileSync(join(cli, "settings.json"), "{}\n");
  writeFileSync(join(cli, ".credentials.json"), "{}\n");
  writeFileSync(join(home, ".claude.json"), "{}\n");
  mkdirSync(join(home, "documents"), { recursive: true });

  facts = machineFacts({ PATH: [join(home, ".local", "bin"), join(home, ".nvm", "versions", "node", "v24.0.0", "bin"), join(root, "system", "bin")].join(":") }, home, claudeAdapter.files);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const sessionFolder = (): string => join(root, "sessions", "one");

function descriptionFor(request: Partial<SandboxRequest> & Pick<SandboxRequest, "workingFolder">): SandboxDescription {
  return describeSandbox(install, { sessionFolder: sessionFolder(), signIn: "subscription", ...request }, facts);
}

/** The folders of a night: one per date, a working folder per job and the settings beside them. */
function nightJob(job: string): { workDir: string; nightDir: string; settingsFile: string } {
  const date = join(root, "cache", "night-work", "2026-01-01");
  const workDir = join(date, job);
  const nightDir = join(root, "records", "nights", "2026-01-01");
  mkdirSync(workDir, { recursive: true });
  mkdirSync(nightDir, { recursive: true });
  writeFileSync(join(date, `${job}.settings.json`), "{}\n");
  return { workDir, nightDir, settingsFile: join(date, `${job}.settings.json`) };
}

function expectCommon(description: SandboxDescription): void {
  expect(accessOf(description, "/usr/bin/env")).toBe("read-only");
  expect(accessOf(description, install.rootDir)).toBe("read-only");
  expect(accessOf(description, join(install.rootDir, "workspaces", "main", "memory"))).toBe("read-only");
  expect(accessOf(description, join(root, "elsewhere", "home-workspace"))).toBe("read-only");
  expect(accessOf(description, join(home, ".local", "share", "claude", "versions", "2.0.0"))).toBe("read-only");
  expect(accessOf(description, join(home, ".nvm", "versions", "node", "v24.0.0", "lib"))).toBe("read-only");
  expect(accessOf(description, "/tmp/anything")).toBe("writable");
  expect(accessOf(description, join(home, "documents"))).toBe("absent");
  expect(accessOf(description, join(home, ".ssh", "id_ed25519"))).toBe("absent");
  expect(accessOf(description, join(home, ".claude.json"))).toBe("absent");
  expect(accessOf(description, root)).toBe("absent");
}

describe("the description of each kind of session Duncan starts", () => {
  it("the night's probe writes its working folder and the night's records, and reads its settings", () => {
    const job = nightJob("probe");
    const description = descriptionFor({ workingFolder: job.workDir, writable: [job.nightDir], settingsFile: job.settingsFile });
    expectCommon(description);
    expect(accessOf(description, join(job.workDir, "answer.md"))).toBe("writable");
    expect(accessOf(description, join(job.nightDir, "records.jsonl"))).toBe("writable");
    expect(accessOf(description, job.settingsFile)).toBe("read-only");
    expect(accessOf(description, join(root, "records"))).toBe("absent");
  });

  it("memory compaction writes its working folder only and reads the workspace's memory", () => {
    const job = nightJob("compaction-main");
    const description = descriptionFor({ workingFolder: job.workDir, settingsFile: job.settingsFile });
    expectCommon(description);
    expect(accessOf(description, join(job.workDir, "plan.json"))).toBe("writable");
    expect(accessOf(description, join(install.workspaces[0].dir, "memory", "MEMORY.md"))).toBe("read-only");
    expect(accessOf(description, join(root, "records", "nights"))).toBe("absent");
  });

  it("a benchmark run writes its run folder", () => {
    const runDir = join(root, "cache", "benchmark-runs", "round-1", "task-1");
    mkdirSync(runDir, { recursive: true });
    const description = descriptionFor({ workingFolder: runDir, settingsFile: join(runDir, "..", "settings.json") });
    expectCommon(description);
    expect(accessOf(description, join(runDir, "src", "index.ts"))).toBe("writable");
    expect(accessOf(description, join(runDir, "..", "task-2"))).toBe("read-only");
  });

  it("the recall eval writes nothing in its working folder, which is the install", () => {
    const description = descriptionFor({ workingFolder: install.rootDir, writesWorkingFolder: false });
    expectCommon(description);
    expect(accessOf(description, join(install.rootDir, "AGENTS.md"))).toBe("read-only");
    expect(description.paths.filter((entry) => entry.access === "writable").map((entry) => entry.path)).not.toContain(install.rootDir);
  });

  it("a session in the install writes, of the install, only what its hooks record, and the records that hold an agent in check stay read-only", () => {
    const description = descriptionFor({ workingFolder: install.rootDir, writesWorkingFolder: false });
    const root = install.rootDir;
    expect(HOOK_RECORD_FOLDERS).toEqual(["assistant/activity"]);
    expect(HOOK_RECORD_FILES).toEqual(["assistant/self-improving/reminder-uses.jsonl"]);
    expect(accessOf(description, join(root, "assistant", "activity", "events.jsonl"))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "activity", "context-budget.json.1.tmp"))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "self-improving", "reminder-uses.jsonl"))).toBe("writable");
    const protectedRecords = ["spending-limit.yaml", "session-sandbox.yaml", "assistant/models/spent.json", "assistant/tests/billing/known-failures.json", "assistant/tests/sub-agents/a1.json", "assistant/reviews/billing/2026-12-14T10-20-30Z-01.json", "assistant/reviews/billing/2026-12-14T10-20-30Z-01.kept/a.test.ts", "assistant/graph/graph.db", "assistant/self-improving/telemetry.db", "assistant/metrics/snapshots.jsonl", ".claude/settings.json", ".claude/hooks/turn-marker.sh", "engine/1.0.0/mcp-server/dist/cli.js", "workspaces/main/memory/MEMORY.md"];
    for (const path of protectedRecords) expect([path, accessOf(description, join(root, path))]).toEqual([path, "read-only"]);
  });

  it("gives no record of the hooks to a session that is not run in the install, which has no hook of the install", () => {
    const job = nightJob("probe");
    for (const workingFolder of [job.workDir, join(install.rootDir, "workspaces", "main"), join(install.rootDir, "codebases", "orders-api")]) {
      mkdirSync(workingFolder, { recursive: true });
      const description = descriptionFor({ workingFolder, writesWorkingFolder: false });
      expect(accessOf(description, join(install.rootDir, "assistant", "activity", "events.jsonl"))).not.toBe("writable");
      expect(accessOf(description, join(install.rootDir, "assistant", "self-improving", "reminder-uses.jsonl"))).not.toBe("writable");
    }
  });

  it("makes the folder of activity and the empty file of uses before the sandbox is built, and leaves what they hold as it is", async () => {
    const used = join(install.rootDir, "assistant", "self-improving", "reminder-uses.jsonl");
    const description = descriptionFor({ workingFolder: install.rootDir, writesWorkingFolder: false });
    await makeSandboxFolders(description);
    expect(statSync(join(install.rootDir, "assistant", "activity")).isDirectory()).toBe(true);
    expect(statSync(used).size).toBe(0);
    writeFileSync(used, '{"a":1}\n');
    await makeSandboxFolders(description);
    expect(statSync(used).size).toBe(8);
  });

  it("shows read-only a file the starter keeps in the working folder to know the session's process, only where it made one", () => {
    const runDir = join(root, "cache", "benchmark-runs", "round-1", "task-1");
    mkdirSync(runDir, { recursive: true });
    expect(accessOf(descriptionFor({ workingFolder: runDir }), join(runDir, "agent.pid"))).toBe("writable");
    writeFileSync(join(runDir, "agent.pid"), "");
    const description = descriptionFor({ workingFolder: runDir });
    expect(accessOf(description, join(runDir, "agent.pid"))).toBe("read-only");
    expect(accessOf(description, join(runDir, "other.txt"))).toBe("writable");
    expect(description.paths.findIndex((entry) => entry.path === runDir)).toBeLessThan(description.paths.findIndex((entry) => entry.path === join(runDir, "agent.pid")));
  });

  it("a session's own working folder inside the install is writable inside a read-only folder, and says what it lies in", () => {
    const workingFolder = join(install.rootDir, ".ai", "scratch", "job");
    mkdirSync(workingFolder, { recursive: true });
    const description = descriptionFor({ workingFolder });
    const entry = description.paths.find((path) => path.path === workingFolder);
    expect(entry).toEqual({ path: workingFolder, access: "writable", within: install.rootDir });
    expect(description.paths.findIndex((path) => path.path === install.rootDir)).toBeLessThan(description.paths.indexOf(entry!));
  });
});

describe("the CLI's own files", () => {
  const cli = (): string => join(home, ".claude");

  it("keeps its settings, hooks and skills read-only beside its writable transcripts", () => {
    const job = nightJob("probe");
    const description = descriptionFor({ workingFolder: job.workDir });
    expect(accessOf(description, join(cli(), "settings.json"))).toBe("read-only");
    expect(accessOf(description, join(cli(), "hooks", "check.sh"))).toBe("read-only");
    expect(accessOf(description, join(cli(), "skills", "review", "SKILL.md"))).toBe("read-only");
    const transcripts = join(cli(), "projects", transcriptFolderName(job.workDir));
    expect(accessOf(description, join(transcripts, "session.jsonl"))).toBe("writable");
    expect(description.paths.find((entry) => entry.path === transcripts)).toMatchObject({ from: transcripts, made: true, within: cli() });
  });

  it("shows none of the person's other transcripts and records: the CLI's folder is one of the session's own", () => {
    const description = descriptionFor({ workingFolder: nightJob("probe").workDir });
    const folder = description.paths.find((entry) => entry.path === cli());
    expect(folder).toEqual({ path: cli(), access: "writable", from: join(sessionFolder(), "cli"), made: true });
    for (const entry of description.paths.filter((path) => path.within === cli() || path.path.startsWith(`${cli()}/`))) {
      expect(entry.path).not.toBe(join(cli(), "projects", "-other-project"));
      expect(entry.path).not.toBe(join(cli(), "file-history"));
    }
    expect(description.environment.CLAUDE_CONFIG_DIR).toBe(cli());
  });

  it("shows no transcripts of a folder a person also works in: the install's and a workspace's go to the session's own folder", () => {
    const elsewhere = join(root, "elsewhere", "home-workspace");
    for (const workingFolder of [install.rootDir, join(install.rootDir, "codebases", "orders-api"), elsewhere]) {
      mkdirSync(workingFolder, { recursive: true });
      const description = descriptionFor({ workingFolder, writesWorkingFolder: false });
      const transcripts = join(cli(), "projects", transcriptFolderName(workingFolder));
      expect(description.paths.map((entry) => entry.path)).not.toContain(transcripts);
      const holder = [...description.paths].reverse().find((entry) => transcripts.startsWith(`${entry.path}/`));
      expect(holder).toMatchObject({ path: cli(), from: join(sessionFolder(), "cli") });
    }
    expect(isPersonsFolder(install, nightJob("probe").workDir)).toBe(false);
    expect(isPersonsFolder(undefined, install.rootDir)).toBe(false);
  });

  it("gives the sign-in on the subscription, writable, and not on a key", () => {
    const workingFolder = nightJob("probe").workDir;
    expect(accessOf(descriptionFor({ workingFolder }), join(cli(), ".credentials.json"))).toBe("writable");
    const onKey = descriptionFor({ workingFolder, signIn: "key" });
    expect(onKey.paths.map((entry) => entry.path)).not.toContain(join(cli(), ".credentials.json"));
  });

  it("follows the folder the CLI's variable names", () => {
    const configured = join(root, "cli-config");
    mkdirSync(join(configured, "commands"), { recursive: true });
    facts = machineFacts({ PATH: "", CLAUDE_CONFIG_DIR: configured }, home, claudeAdapter.files);
    const description = descriptionFor({ workingFolder: nightJob("probe").workDir });
    expect(accessOf(description, join(configured, "commands", "ship.md"))).toBe("read-only");
    expect(description.environment.CLAUDE_CONFIG_DIR).toBe(configured);
    expect(accessOf(description, join(home, ".claude", "hooks"))).toBe("absent");
  });

  it("lays a link where the path finds the CLI, since the folder it is found in is not seen", () => {
    const description = descriptionFor({ workingFolder: nightJob("probe").workDir });
    expect(description.links).toContainEqual({ path: join(home, ".local", "bin", "claude"), target: join(home, ".local", "share", "claude", "versions", "2.0.0") });
    expect(accessOf(description, join(home, ".local", "bin"))).toBe("absent");
  });
});

describe("the order and the parts of a description", () => {
  it("lays each path after every path that holds it", () => {
    const job = nightJob("probe");
    const description = descriptionFor({ workingFolder: job.workDir, writable: [job.nightDir], settingsFile: job.settingsFile });
    description.paths.forEach((entry, index) => {
      const later = description.paths.slice(index + 1);
      expect(later.some((other) => entry.path.startsWith(`${other.path}/`))).toBe(false);
      if (entry.within !== undefined) expect(description.paths.slice(0, index).map((other) => other.path)).toContain(entry.within);
    });
  });

  it("states the doors, the home and the temporary folder, and no bubblewrap", () => {
    const description = descriptionFor({ workingFolder: nightJob("probe").workDir, doors: [{ name: "keeper", port: 4100, socket: join(root, "doors", "keeper.sock") }], environment: { LANG: "C.UTF-8", TMPDIR: "/elsewhere" } });
    expect(description.doors).toEqual([{ name: "keeper", port: 4100, socket: join(root, "doors", "keeper.sock") }]);
    expect(description.home).toBe(home);
    expect(description.temporaryFolder).toBe("/tmp");
    expect(description.paths.find((entry) => entry.path === "/tmp")).toMatchObject({ from: join(sessionFolder(), "tmp"), access: "writable" });
    expect(description.environment).toMatchObject({ LANG: "C.UTF-8", TMPDIR: "/tmp", HOME: home });
    expect(JSON.stringify(description)).not.toMatch(/bwrap|bubblewrap|--bind/);
  });

  it("makes the folders it needs outside, the session's own closed to others", async () => {
    const workingFolder = nightJob("probe").workDir;
    const description = descriptionFor({ workingFolder });
    await makeSandboxFolders(description);
    for (const entry of description.paths.filter((path) => path.made === true)) expect(realpathSync(entry.from ?? entry.path)).toBeTruthy();
    expect(realpathSync(join(home, ".claude", "projects", transcriptFolderName(workingFolder)))).toBeTruthy();
    expect(statSync(join(sessionFolder(), "cli")).mode & 0o077).toBe(0);
  });
});

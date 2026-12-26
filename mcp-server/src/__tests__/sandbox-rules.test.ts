import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../models/claude-adapter";
import { HOOK_RECORD_FILES, HOOK_RECORD_FOLDERS, MOUNT_BOUND, accessOf, describeSandbox, foldersAReaderSees, isPersonsFolder, machineFacts, makeSandboxFolders, removePlacedFolders, type MachineFacts, type SandboxDescription, type SandboxInstall, type SandboxRequest } from "../sandbox/rules";
import { withHidden } from "../sandbox/hidden";
import { transcriptFolderName } from "../utils/claude-transcripts";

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
    expect(HOOK_RECORD_FOLDERS).toEqual(["assistant/activity", "assistant/rules/after", "assistant/rules/called", "assistant/rules/slips", "assistant/rules/proposals"]);
    expect(HOOK_RECORD_FILES).toEqual(["assistant/self-improving/reminder-uses.jsonl", "assistant/rules/events.jsonl", "assistant/rules/notes.jsonl"]);
    expect(accessOf(description, join(root, "assistant", "rules", "events.jsonl"))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "rules", "after", "toolu_01.json"))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "rules", "called", "session-1.json"))).toBe("writable");
    for (const path of ["slips/session-1.json", "proposals/rule-short.json", "notes.jsonl"]) expect(accessOf(description, join(root, "assistant", "rules", path))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "activity", "events.jsonl"))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "activity", "context-budget.json.1.tmp"))).toBe("writable");
    expect(accessOf(description, join(root, "assistant", "self-improving", "reminder-uses.jsonl"))).toBe("writable");
    const protectedRecords = ["spending-limit.yaml", "session-sandbox.yaml", "assistant/models/spent.json", "assistant/tests/billing/known-failures.json", "assistant/tests/sub-agents/a1.json", "assistant/reviews/billing/2026-12-14T10-20-30Z-01.json", "assistant/reviews/billing/2026-12-14T10-20-30Z-01.kept/a.test.ts", "assistant/host/host.json", "assistant/host/sessions/index.json", "assistant/rules/other.jsonl", "assistant/rules/repositories.json", "assistant/rules/notes.jsonl.tmp", "rules-settings.yaml", ".ai/rules.md", "assistant/rules/events.jsonl.tmp", "assistant/graph/graph.db", "assistant/self-improving/telemetry.db", "assistant/metrics/snapshots.jsonl", ".claude/settings.json", ".claude/hooks/turn-marker.sh", "engine/1.0.0/mcp-server/dist/cli.js", "workspaces/main/memory/MEMORY.md"];
    for (const path of protectedRecords) expect([path, accessOf(description, join(root, path))]).toEqual([path, "read-only"]);
  });

  it("gives no record of the hooks to a session that is not run in the install, which has no hook of the install", () => {
    const job = nightJob("probe");
    for (const workingFolder of [job.workDir, join(install.rootDir, "workspaces", "main"), join(install.rootDir, "codebases", "orders-api")]) {
      mkdirSync(workingFolder, { recursive: true });
      const description = descriptionFor({ workingFolder, writesWorkingFolder: false });
      expect(accessOf(description, join(install.rootDir, "assistant", "activity", "events.jsonl"))).not.toBe("writable");
      expect(accessOf(description, join(install.rootDir, "assistant", "self-improving", "reminder-uses.jsonl"))).not.toBe("writable");
      for (const path of ["events.jsonl", "notes.jsonl", "slips/s1.json", "proposals/a.json"]) expect(accessOf(description, join(install.rootDir, "assistant", "rules", path))).not.toBe("writable");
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
    writeFileSync(join(root, "pid-target"), "");
    rmSync(join(runDir, "agent.pid"));
    symlinkSync(join(root, "pid-target"), join(runDir, "agent.pid"));
    expect(descriptionFor({ workingFolder: runDir }).paths.map((entry) => entry.path)).not.toContain(join(runDir, "agent.pid"));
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

describe("a session of the host, at the install's root", () => {
  const put = (path: string, content = "x\n"): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  };

  beforeEach(() => {
    const at = (path: string): string => join(install.rootDir, path);
    for (const path of ["instance.yaml", "AGENTS.md", "config.json", ".claude/settings.json", ".claude/hooks/turn-marker.sh", "assistant/models/spent.json", "assistant/host/host.json"]) put(at(path));
    put(at("workspaces/main/projects/billing/project.md"));
    put(at("workspaces/main/.git/config"));
    put(at("workspaces/main/.git/hooks/pre-commit"));
    put(join(root, "elsewhere", "home-workspace", ".claude", "settings.json"));
    put(at("codebases/orders-api/src/index.ts"));
    put(at("codebases/orders-api/.claude/settings.json"));
    put(at("codebases/orders-api/.claude/hooks/check.sh"));
    put(at("codebases/orders-api/.gemini/commands/plan.toml"));
    put(at("codebases/orders-api/.git/config"));
    put(at("codebases/orders-api/.git/hooks/pre-push"));
    put(at("codebases/duncan/mcp-server/dist/cli.js"));
    // The engine a link to a checkout among the codebases, as an install made from a checkout has it.
    mkdirSync(at("engine"));
    symlinkSync(at("codebases/duncan"), at("engine/1.0.0"));
  });

  const hostSession = (extra: Partial<SandboxRequest> = {}): SandboxDescription => descriptionFor({ workingFolder: install.rootDir, isHostSession: true, ...extra });

  it("writes the workspaces, the codebases, the scratch folder and what the hooks record", () => {
    const description = hostSession();
    const at = (path: string): string => join(install.rootDir, path);
    for (const path of [at("workspaces/main/projects/billing/project.md"), join(root, "elsewhere", "home-workspace", "notes.md"), at("codebases/orders-api/src/index.ts"), at("codebases/new-one/a.ts"), at(".ai/scratch/draft.md"), at("assistant/activity/events.jsonl"), at("assistant/self-improving/reminder-uses.jsonl")]) {
      expect([path, accessOf(description, path)]).toEqual([path, "writable"]);
    }
    expect(description.paths.find((entry) => entry.path === at(".ai/scratch"))).toMatchObject({ access: "writable", made: true });
  });

  it("holds read-only, laid over what it writes, everything that guards it", () => {
    const description = hostSession();
    const at = (path: string): string => join(install.rootDir, path);
    const guarded = [
      install.rootDir,
      at("instance.yaml"),
      at("AGENTS.md"),
      at("config.json"),
      at("spending-limit.yaml"),
      at("session-sandbox.yaml"),
      at("rules-settings.yaml"),
      at(".claude/settings.json"),
      at(".claude/hooks/turn-marker.sh"),
      at("assistant/models/spent.json"),
      at("assistant/host/host.json"),
      at("assistant/host/sessions/one/record.json"),
      at("engine/1.0.0/mcp-server/dist/cli.js"),
      at("codebases/duncan/mcp-server/dist/cli.js"),
      at("workspaces/main/.git/config"),
      at("workspaces/main/.git/hooks/pre-commit"),
      join(root, "elsewhere", "home-workspace", ".claude", "settings.json"),
      at("codebases/orders-api/.claude/settings.json"),
      at("codebases/orders-api/.claude/hooks/check.sh"),
      at("codebases/orders-api/.gemini/commands/plan.toml"),
      at("codebases/orders-api/.git/config"),
      at("codebases/orders-api/.git/hooks/pre-push"),
    ];
    for (const path of guarded) expect([path, accessOf(description, path)]).toEqual([path, "read-only"]);
    description.paths.forEach((entry, index) => {
      if (entry.access !== "read-only" || entry.within === undefined) return;
      expect(description.paths.slice(0, index).map((other) => other.path)).toContain(entry.within);
    });
  });

  it("is not a session that writes nothing, nor one that writes its working folder whole", () => {
    const description = hostSession();
    expect(description.paths.find((entry) => entry.path === install.rootDir)).toMatchObject({ access: "read-only" });
    const elsewhere = descriptionFor({ workingFolder: install.rootDir, writesWorkingFolder: false });
    expect(accessOf(elsewhere, join(install.rootDir, "codebases", "orders-api", "src", "index.ts"))).toBe("read-only");
  });

  it("keeps its conversation in the folder it names, at the place the CLI keeps the working folder's transcripts, and nothing else of the CLI's folder", () => {
    const conversation = join(install.rootDir, "assistant", "host", "sessions", "one", "conversation");
    const description = hostSession({ transcriptsFolder: conversation });
    const cli = join(home, ".claude");
    const transcripts = join(cli, "projects", transcriptFolderName(install.rootDir));
    expect(description.paths.find((entry) => entry.path === transcripts)).toEqual({ path: transcripts, access: "writable", from: conversation, made: true, within: cli });
    expect(description.paths.find((entry) => entry.path === cli)).toMatchObject({ from: join(sessionFolder(), "cli") });
    expect(accessOf(description, conversation)).toBe("read-only");
    expect(accessOf(description, join(install.rootDir, "assistant", "host", "sessions", "two", "conversation"))).toBe("read-only");
    expect(description.paths.map((entry) => entry.path)).not.toContain(join(cli, "projects", "-other-project"));
  });

  it("without a folder named, its conversation goes to the session's own folder as before", () => {
    const description = hostSession();
    expect(description.paths.map((entry) => entry.path)).not.toContain(join(home, ".claude", "projects", transcriptFolderName(install.rootDir)));
  });

  it("lays every folder above a guard on itself, writable, before what it holds, and no other", () => {
    const description = hostSession();
    const at = (path: string): string => join(install.rootDir, path);
    const pins = description.paths.filter((entry) => entry.pin === true);
    expect(pins.map((entry) => entry.path)).toEqual(expect.arrayContaining([at("codebases/orders-api"), at("codebases/orders-api/.git"), at("workspaces/main/.git")]));
    for (const pin of pins) {
      expect(pin.access).toBe("writable");
      expect(description.paths.some((entry) => entry.access === "read-only" && entry.path.startsWith(`${pin.path}/`))).toBe(true);
    }
    expect(pins.map((entry) => entry.path)).not.toContain(at("codebases/orders-api/src"));
    expect(descriptionFor({ workingFolder: install.rootDir }).paths.filter((entry) => entry.pin === true)).toEqual([]);
  });

  it("past the bound of mounts shows repositories read-only as a whole, the deepest first, and says which", () => {
    const at = (path: string): string => join(install.rootDir, path);
    for (let index = 0; index < 250; index += 1) put(at(`codebases/r${String(index).padStart(3, "0")}/.git/config`));
    put(at("codebases/r000/part/.claude/settings.json"));
    symlinkSync("r000/part", at("codebases/linked"));
    const description = hostSession();
    expect(description.paths.length).toBeLessThanOrEqual(MOUNT_BOUND);
    expect(description.notes?.[0]).toBe(`${at("codebases/r000/part")} is read-only for this run: the sandbox would need more mounts than it takes.`);
    expect(accessOf(description, at("codebases/r000/part/file"))).toBe("read-only");
    expect(description.paths.map((entry) => entry.path).filter((path) => path.startsWith(`${at("codebases/r000/part")}/`))).toEqual([]);
    const writable = Array.from({ length: 250 }, (_, index) => accessOf(description, at(`codebases/r${String(index).padStart(3, "0")}/file`))).filter((access) => access === "writable");
    expect(writable.length).toBeGreaterThan(50);
    expect(writable.length).toBeLessThan(250);
  });

  describe("where a repository has no hosts' folder or no git hooks", () => {
    const at = (path: string): string => join(install.rootDir, path);
    const elsewhere = (): string => join(root, "elsewhere", "home-workspace");
    const placedPaths = (description: SandboxDescription): string[] => description.paths.filter((entry) => entry.placed === true).map((entry) => entry.path);

    beforeEach(() => {
      put(at("codebases/feature/src/a.ts"));
      // A linked worktree's git is a file that names the repository's.
      put(at("codebases/feature/.git"), "gitdir: /elsewhere/.git/worktrees/feature\n");
    });

    it("shows at each such place an empty folder of the session's own, read-only, and places nothing where one is, in the engine's checkout or in a worktree's git", () => {
      const description = hostSession();
      expect(placedPaths(description).sort()).toEqual(
        [
          at("workspaces/main/.claude"),
          at("workspaces/main/.gemini"),
          at("workspaces/main/.cursor"),
          join(elsewhere(), ".gemini"),
          join(elsewhere(), ".cursor"),
          join(elsewhere(), ".git"),
          at("codebases/orders-api/.cursor"),
          at("codebases/feature/.claude"),
          at("codebases/feature/.gemini"),
          at("codebases/feature/.cursor"),
          ...["workspaces/main/.git", "codebases/orders-api/.git"].flatMap((git) => ["commondir", "config.worktree", "branches", "remotes"].map((name) => at(`${git}/${name}`))),
        ].sort(),
      );
      for (const path of placedPaths(description)) {
        const file = path.endsWith("/commondir") ? "placed-dot" : path.endsWith("/config.worktree") ? "placed-empty" : undefined;
        expect(description.paths.find((entry) => entry.path === path)).toMatchObject({ access: "read-only", from: join(sessionFolder(), file ?? "empty"), made: true, placed: true });
        expect(accessOf(description, join(path, "settings.json"))).toBe("read-only");
      }
      expect(accessOf(description, at("codebases/feature/src/a.ts"))).toBe("writable");
      expect(accessOf(description, at("codebases/new-one/.claude/settings.json"))).toBe("writable");
    });

    it("places git hooks in a repository whose git folder has none", () => {
      rmSync(at("workspaces/main/.git/hooks"), { recursive: true });
      expect(placedPaths(hostSession())).toContain(at("workspaces/main/.git/hooks"));
    });

    it("places nothing for a session that is not the host's", () => {
      expect(placedPaths(descriptionFor({ workingFolder: install.rootDir }))).toEqual([]);
    });

    it("makes the places before the run, takes them away after it while they are empty and its own, and leaves what the person made", async () => {
      const description = hostSession();
      // Made by the person between the description and the run: shown empty for the run, never taken away.
      mkdirSync(at("workspaces/main/.cursor"));
      const placed = await makeSandboxFolders(description);
      expect(placed.map((folder) => folder.path)).not.toContain(at("workspaces/main/.cursor"));
      expect(placed.map((folder) => folder.path).sort()).toEqual(placedPaths(description).filter((path) => path !== at("workspaces/main/.cursor")).sort());
      for (const path of placedPaths(description)) expect(statSync(path).isDirectory()).toBe(!/\/(commondir|config\.worktree)$/.test(path));
      expect(readFileSync(at("workspaces/main/.git/commondir"), "utf-8")).toBe(".\n");
      expect(statSync(join(sessionFolder(), "empty")).isDirectory()).toBe(true);
      put(at("codebases/feature/.claude/settings.json"), "{}\n");
      await removePlacedFolders(placed);
      expect(placedPaths(description).filter((path) => existsSync(path)).sort()).toEqual([at("codebases/feature/.claude"), at("workspaces/main/.cursor")]);
      expect(existsSync(at("codebases/feature/.claude/settings.json"))).toBe(true);
    });

    it("leaves a folder at a placed path that is not the one it made", async () => {
      const placed = await makeSandboxFolders(hostSession());
      const [first] = placed;
      await removePlacedFolders([{ ...first, inode: first.inode + 1 }]);
      expect(existsSync(first.path)).toBe(true);
    });
  });
});

describe("a session that only reads, at the install's root", () => {
  const put = (path: string): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x\n");
  };
  const at = (path: string): string => join(install.rootDir, path);
  const reads = (extra: Partial<SandboxRequest> = {}): SandboxDescription => descriptionFor({ workingFolder: install.rootDir, readsOnly: true, ...extra });

  beforeEach(() => {
    put(at("workspaces/main/projects/billing/project.md"));
    put(at(".ai/scratch/draft.md"));
    put(join(root, "elsewhere", "codebases", "orders-api", "index.ts"));
    put(join(root, "elsewhere", "engine", "cli.js"));
    symlinkSync(join(root, "elsewhere", "codebases"), at("codebases"));
    mkdirSync(at("engine"));
    symlinkSync(join(root, "elsewhere", "engine"), at("engine/1.0.0"));
  });

  it("sees what a session of the host sees, a linked codebases folder and engine among it, and writes none of it", () => {
    const description = reads();
    for (const path of [install.rootDir, at("workspaces/main/projects/billing/project.md"), join(root, "elsewhere", "home-workspace", "notes.md"), join(root, "elsewhere", "codebases", "orders-api", "index.ts"), at(".ai/scratch/draft.md"), join(root, "elsewhere", "engine", "cli.js"), at("assistant/rules/proposals/one.json"), at("assistant/rules/notes.jsonl")]) {
      expect([path, accessOf(description, path)]).toEqual([path, "read-only"]);
    }
    expect(description.paths.filter((entry) => entry.placed === true)).toEqual([]);
    expect(description.written).toBeUndefined();
  });

  it("writes of the install's records those a hook writes, and has no registry of heavy jobs", () => {
    const description = reads();
    for (const path of ["assistant/activity/log.jsonl", "assistant/rules/after/one", "assistant/rules/called/one", "assistant/rules/slips/one", "assistant/rules/events.jsonl", "assistant/self-improving/reminder-uses.jsonl"]) {
      expect([path, accessOf(description, at(path))]).toEqual([path, "writable"]);
    }
    const jobs = description.environment.AI_HEAVY_JOBS_DIR;
    expect(accessOf(description, jobs)).toBe("absent");
    expect(accessOf(descriptionFor({ workingFolder: install.rootDir, isHostSession: true }), jobs)).toBe("writable");
  });

  it("is allowed to read the folders of the install and no other, each by the name it goes by and by its real path", () => {
    const [codebases, engine, mounted] = ["codebases", "engine", "home-workspace"].map((name) => join(root, "elsewhere", name));
    expect(foldersAReaderSees(install).sort()).toEqual([install.rootDir, at("workspaces/main"), mounted, at("codebases"), codebases, at(".ai/scratch"), at("engine/1.0.0"), engine].sort());
  });

  it("writes nothing in its working folder even where the request does not say so", () => {
    expect(accessOf(reads({ writesWorkingFolder: true }), at("AGENTS.md"))).toBe("read-only");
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

describe("the views of a job, a host's session and a question", () => {
  const recorded = join(__dirname, "data", "sandbox-views-before.json");

  const put = (path: string, content = "x\n"): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  };

  it("are described as they were, whole, for the same requests", () => {
    const at = (path: string): string => join(install.rootDir, path);
    for (const path of ["instance.yaml", "AGENTS.md", "config.json", ".claude/settings.json", "assistant/host/host.json", ".ai/rules.md"]) put(at(path));
    put(at("workspaces/main/projects/billing/project.md"));
    put(at("workspaces/main/.git/config"));
    put(at("workspaces/main/.git/hooks/pre-commit"));
    put(at("codebases/orders-api/.claude/settings.json"));
    put(at("codebases/orders-api/.git/config"));
    put(at("codebases/plain/a.ts"));
    put(at("codebases/duncan/mcp-server/dist/cli.js"));
    mkdirSync(at("engine"));
    symlinkSync(at("codebases/duncan"), at("engine/1.0.0"));
    symlinkSync(join(home, "documents"), at("codebases/outside"));
    mkdirSync(at("assistant/host/sessions/one/asked"), { recursive: true });
    const job = nightJob("probe");
    // Invented facts, so that the descriptions are the same on every machine.
    const invented: MachineFacts = {
      home,
      systemFolders: [],
      systemLinks: [{ path: "/bin", target: "usr/bin" }],
      programs: facts.programs,
      host: facts.host,
      heavyJobs: { fromEnvironment: undefined, cacheBase: join(home, ".cache") },
    };
    const describe = (request: Partial<SandboxRequest> & Pick<SandboxRequest, "workingFolder">): SandboxDescription =>
      describeSandbox(install, { sessionFolder: sessionFolder(), signIn: "subscription", environment: { LANG: "C" }, ...request }, invented);
    const requests: Record<string, Partial<SandboxRequest> & Pick<SandboxRequest, "workingFolder">> = {
      job: { workingFolder: job.workDir, writable: [job.nightDir], settingsFile: job.settingsFile, readable: [join(home, "documents")] },
      jobWithoutInstall: { workingFolder: job.workDir, withoutInstall: true },
      hostSession: { workingFolder: install.rootDir, isHostSession: true, writable: [at("assistant/host/sessions/one/asked")] },
      question: { workingFolder: install.rootDir, readsOnly: true },
    };
    const views = Object.fromEntries(Object.entries(requests).flatMap(([name, request]) => [[name, describe(request)], [`${name}, searched`, withHidden(describe(request), install)]]));
    // The CLI names the folder of a transcript after the path, which is new each time.
    const said = JSON.stringify(views, null, 1).split(root).join("<test>").split(transcriptFolderName(root)).join("<test-named>");
    expect(JSON.parse(said)).toEqual(JSON.parse(readFileSync(recorded, "utf-8")));
  });
});

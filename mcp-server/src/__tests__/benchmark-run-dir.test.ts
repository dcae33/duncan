import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync, symlinkSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BenchmarkError,
  assertRunsRootIsolated,
  buildRunDirectory,
  ensureHarnessBuild,
  globToRegExp,
  isMediaPath,
  laySettings,
  type KeepMedia,
} from "../benchmark/run-dir";
import type { PillarId } from "../benchmark/pillars";
import { LIMIT_DENIALS } from "../models/limit";
import { secretDenials } from "../secrets/list";
import { parseTask, type TaskSource } from "../benchmark/schema";
import { stringify } from "yaml";
import { resolveBenchmarkRunsDir } from "../workspaces/part-settings";
import {
  FIXTURE_PILLARS,
  configurationOf,
  git,
  makeBenchmarkFixture,
  type BenchmarkFixture,
} from "./helpers/benchmark-fixture";

let fx: BenchmarkFixture;

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
});
afterEach(async () => {
  await fx.cleanup();
});

const sources = (): TaskSource[] => [
  { repo: "harness", commit: fx.harnessCommit, at: "." },
  { repo: "shop", commit: fx.shopCommit, at: "codebases/shop" },
];

let counter = 0;
async function build(off: PillarId[] = [], omit?: string[], installRoot?: string) {
  counter += 1;
  return buildRunDirectory({
    runsRoot: fx.runsRoot,
    roundId: "round-1",
    runId: `run-${counter}`,
    sources: sources(),
    repositoryFor: fx.repositoryFor,
    configuration: configurationOf("cfg", off),
    pillars: FIXTURE_PILLARS,
    omit,
    ...(installRoot === undefined ? {} : { installRoot }),
  });
}

function files(dir: string, base = ""): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((entry) => {
    const relative = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.name === ".git") return [];
    return entry.isDirectory() ? files(dir, relative) : [relative];
  });
}

const hooksOf = (settingsPath: string): string[] =>
  JSON.stringify(JSON.parse(readFileSync(settingsPath, "utf-8")).hooks).match(/[\w-]+\.sh/g) ?? [];

function snapshot(dir: string): string {
  const hash = createHash("sha256");
  hash.update(git(dir, ["for-each-ref"]));
  hash.update(git(dir, ["status", "--porcelain", "--ignored"]));
  hash.update(readFileSync(join(dir, ".git", "index")));
  return hash.digest("hex");
}

describe("the run directory", () => {
  it("exports each source at its commit and gives the run its own single-commit repository with no remote", async () => {
    const run = await build();
    expect(existsSync(join(run.runDir, "codebases", "shop", "src", "config.json"))).toBe(true);
    expect(existsSync(join(run.runDir, "README.md"))).toBe(true);
    expect(git(run.runDir, ["log", "--format=%an %s"]).trim()).toBe("benchmark baseline");
    expect(git(run.runDir, ["remote"]).trim()).toBe("");
    expect(git(run.runDir, ["rev-parse", "HEAD"]).trim()).toBe(run.baselineCommit);
    expect(git(run.runDir, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("takes out a settings link a source tracks, and reads nothing it leads to", async () => {
    const outside = join(fx.harnessDir, "..", "private.json");
    await writeFile(outside, '{"token":"private words"}\n');
    await mkdir(join(fx.harnessDir, ".claude"), { recursive: true });
    symlinkSync(outside, join(fx.harnessDir, ".claude", "settings.local.json"));
    git(fx.harnessDir, ["add", "-A", "-f", ".claude/settings.local.json"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "a link"]);
    fx.harnessCommit = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
    const run = await build();
    const local = join(run.runDir, ".claude", "settings.local.json");
    expect(lstatSync(local, { throwIfNoEntry: false })).toBeUndefined();
    expect(git(run.runDir, ["ls-files", ".claude"])).not.toContain("settings.local.json");
    expect(git(run.runDir, ["status", "--porcelain"]).trim()).toBe("");
    await laySettings(run.runDir);
    expect(lstatSync(local, { throwIfNoEntry: false })).toBeUndefined();
  });

  const commitHarness = (): void => {
    git(fx.harnessDir, ["add", "-A", "-f", "."]);
    git(fx.harnessDir, ["commit", "-q", "-m", "links"]);
    fx.harnessCommit = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
  };
  const everyText = (run: { runDir: string; settingsPath: string }): string =>
    [...files(run.runDir).map((path) => join(run.runDir, path)), run.settingsPath].filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isFile()).map((path) => readFileSync(path, "utf-8")).join("");

  it("reads and writes nothing through a .claude that a source tracks as a link to a folder outside", async () => {
    const outside = join(fx.harnessDir, "..", "person-settings");
    const settings = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"private words"}]}]}}\n';
    await mkdir(outside);
    await writeFile(join(outside, "settings.json"), settings);
    await writeFile(join(outside, "settings.local.json"), settings);
    await rm(join(fx.harnessDir, ".claude"), { recursive: true, force: true });
    symlinkSync(outside, join(fx.harnessDir, ".claude"));
    commitHarness();
    const run = await build();
    expect(readFileSync(join(outside, "settings.json"), "utf-8")).toBe(settings);
    expect(lstatSync(join(run.runDir, ".claude")).isDirectory()).toBe(true);
    expect(everyText(run)).not.toContain("private words");
  });

  for (const [name, isFolderLinked] of [[".claude and its settings.json are links", true], ["settings.json alone is a link", false]] as const) {
    it(`holds the project's settings where ${name} to places inside it`, async () => {
      const plain = hooksOf((await build()).settingsPath);
      const outside = join(fx.harnessDir, "..", "private.json");
      await writeFile(outside, '{"token":"private words"}\n');
      const folder = join(fx.harnessDir, isFolderLinked ? "shared-claude" : ".claude");
      if (isFolderLinked) {
        await rename(join(fx.harnessDir, ".claude"), folder);
        symlinkSync("shared-claude", join(fx.harnessDir, ".claude"));
        symlinkSync(outside, join(folder, "leading-out"));
        symlinkSync("..", join(folder, "leading-up"));
      }
      await rename(join(folder, "settings.json"), join(fx.harnessDir, "base-settings.json"));
      symlinkSync("../base-settings.json", join(folder, "settings.json"));
      commitHarness();
      const run = await build();
      expect(plain.length).toBeGreaterThan(0);
      expect(hooksOf(run.settingsPath)).toEqual(plain);
      expect(lstatSync(join(run.runDir, ".claude")).isDirectory()).toBe(true);
      expect(lstatSync(join(run.runDir, ".claude", "settings.json")).isFile()).toBe(true);
      expect(lstatSync(join(run.runDir, ".claude", "leading-out"), { throwIfNoEntry: false })).toBeUndefined();
      expect(everyText(run)).not.toContain("private words");
      expect(git(run.runDir, ["status", "--porcelain"]).trim()).toBe("");
    });
  }

  it("leaves out what the task names where a .claude link would have copied it", async () => {
    await rename(join(fx.harnessDir, ".claude"), join(fx.harnessDir, "shared"));
    symlinkSync("shared", join(fx.harnessDir, ".claude"));
    await writeFile(join(fx.harnessDir, "shared", "answer.txt"), "the answer\n");
    await writeFile(join(fx.harnessDir, "shared", "ordinary.txt"), "ordinary\n");
    commitHarness();
    const run = await build([], ["shared/answer.txt"]);
    expect(existsSync(join(run.runDir, "shared", "answer.txt"))).toBe(false);
    expect(existsSync(join(run.runDir, ".claude", "answer.txt"))).toBe(false);
    expect(existsSync(join(run.runDir, ".claude", "ordinary.txt"))).toBe(true);
  });

  it("leaves out at its own place what is named through a .claude link", async () => {
    await rename(join(fx.harnessDir, ".claude"), join(fx.harnessDir, "shared"));
    symlinkSync("shared", join(fx.harnessDir, ".claude"));
    await writeFile(join(fx.harnessDir, "shared", "answer.txt"), "the answer\n");
    await mkdir(join(fx.harnessDir, "shared", "skills", "benchmark"), { recursive: true });
    await writeFile(join(fx.harnessDir, "shared", "skills", "benchmark", "SKILL.md"), "the answer\n");
    await writeFile(join(fx.harnessDir, "shared", "ordinary.txt"), "ordinary\n");
    commitHarness();
    const run = await build([], [".claude/answer.txt"]);
    expect(everyText(run)).not.toContain("the answer");
    expect(existsSync(join(run.runDir, "shared", "ordinary.txt"))).toBe(true);
    expect(existsSync(join((await build([], [".claude/"])).runDir, "shared"))).toBe(false);
  });

  it("leaves out of the plain copy what a link inside it brings to a place no run may have", async () => {
    await rename(join(fx.harnessDir, ".claude"), join(fx.harnessDir, "shared"));
    symlinkSync("shared", join(fx.harnessDir, ".claude"));
    await rm(join(fx.harnessDir, "shared", "skills"), { recursive: true, force: true });
    for (const name of ["benchmark", "report"]) {
      await mkdir(join(fx.harnessDir, "own-skills", name), { recursive: true });
      await writeFile(join(fx.harnessDir, "own-skills", name, "SKILL.md"), `${name}\n`);
    }
    symlinkSync("../own-skills", join(fx.harnessDir, "shared", "skills"));
    commitHarness();
    const run = await build();
    expect(existsSync(join(run.runDir, ".claude", "skills", "benchmark"))).toBe(false);
    expect(existsSync(join(run.runDir, ".claude", "skills", "report", "SKILL.md"))).toBe(true);
  });

  it("exports the commit it is given, not the working tree", async () => {
    await writeFile(join(fx.shopDir, "src", "config.json"), '{"port": 1}\n');
    const run = await build();
    expect(readFileSync(join(run.runDir, "codebases", "shop", "src", "config.json"), "utf-8")).toBe('{"port": 8080}\n');
  });

  it("never carries the benchmark playbook or its wrappers, in any configuration", async () => {
    for (const off of [[], ["playbooks"]] as PillarId[][]) {
      const run = await build(off);
      for (const path of [
        "domains/it/playbooks/benchmark",
        ".claude/skills/benchmark",
        ".gemini/commands/benchmark.toml",
        ".cursor/commands/benchmark.md",
      ]) {
        expect(existsSync(join(run.runDir, path))).toBe(false);
      }
    }
  });

  it("never carries the benchmarks directory, whose tasks and records hold answers", async () => {
    const run = await build();
    expect(existsSync(join(run.runDir, "domains/it/benchmarks"))).toBe(false);
    expect(existsSync(join(run.runDir, "domains/it/projects/demo/plans/plan.md"))).toBe(true);
  });

  it("leaves out a task's own omissions and nothing else", async () => {
    const everything = files((await build()).runDir);
    const omitted = files((await build([], ["domains/it/projects/*/research/question-set.md"])).runDir);
    expect(everything).toContain("domains/it/projects/demo/research/question-set.md");
    expect(everything.filter((path) => !omitted.includes(path))).toEqual(["domains/it/projects/demo/research/question-set.md"]);
  });

  it("leaves the sources' refs, index and working tree unchanged", async () => {
    const before = [snapshot(fx.harnessDir), snapshot(fx.shopDir)];
    await build(["knowledge", "memory"]);
    expect([snapshot(fx.harnessDir), snapshot(fx.shopDir)]).toEqual(before);
  });

  it("refuses a source commit that does not exist", async () => {
    await expect(
      buildRunDirectory({
        runsRoot: fx.runsRoot,
        roundId: "round-1",
        runId: "missing",
        sources: [{ repo: "shop", commit: "deadbee", at: "." }],
        repositoryFor: fx.repositoryFor,
        configuration: configurationOf("cfg"),
        pillars: FIXTURE_PILLARS,
      }),
    ).rejects.toThrow(/Cannot export shop at deadbee/);
  });

  it("never reuses a run directory", async () => {
    await build();
    counter -= 1;
    await expect(build()).rejects.toThrow(/already exists/);
  });
});

describe("switching a pillar off", () => {
  it("removes exactly the knowledge pillar's paths and nothing else", async () => {
    const full = await build();
    const off = await build(["knowledge"]);
    const removed = files(full.runDir).filter((path) => !files(off.runDir).includes(path));
    expect(removed.sort()).toEqual([
      ".claude/skills/steward/SKILL.md",
      ".cursor/commands/steward.md",
      ".gemini/commands/steward.toml",
      "domains/it/playbooks/steward/SKILL.md",
      "domains/it/projects/demo/knowledge/roles.md",
    ]);
    expect(files(off.runDir).filter((path) => !files(full.runDir).includes(path))).toEqual([]);
    const settingsOf = (run: { settingsPath: string; runDir: string }): string =>
      readFileSync(run.settingsPath, "utf-8").split(run.runDir).join("<run>");
    expect(settingsOf(off)).toBe(settingsOf(full));
  });

  it("removes exactly the memory pillar's hook, script and paths", async () => {
    const full = await build();
    const off = await build(["memory"]);
    expect(files(full.runDir).filter((path) => !files(off.runDir).includes(path)).sort()).toEqual([
      ".claude/hooks/load-memory.sh",
      "assistant/memory/MEMORY.md",
    ]);
    expect(hooksOf(full.settingsPath).filter((hook) => !hooksOf(off.settingsPath).includes(hook))).toEqual(["load-memory.sh"]);
  });

  it("drops a whole event when its only hook goes", async () => {
    const off = await build(["graph-recall"]);
    const settings = JSON.parse(readFileSync(off.settingsPath, "utf-8"));
    expect(Object.keys(settings.hooks).sort()).toEqual(["PostToolUse", "SessionStart"]);
    expect(hooksOf(off.settingsPath).sort()).toEqual(["context-budget.sh", "load-memory.sh"]);
  });

  it("applies a pillar's off setting to the run's settings", async () => {
    counter += 1;
    const run = await buildRunDirectory({
      runsRoot: fx.runsRoot,
      roundId: "round-1",
      runId: `run-${counter}`,
      sources: sources(),
      repositoryFor: fx.repositoryFor,
      configuration: configurationOf("cfg", ["model-routing"]),
      pillars: { ...FIXTURE_PILLARS, "model-routing": { title: "m", hooks: [], paths: [], stripLines: [], setting: { key: "routing", off: "disabled" } } },
    });
    expect(JSON.parse(readFileSync(run.settingsPath, "utf-8")).routing).toBe("disabled");
  });
});

describe("the run's settings", () => {
  it("confines permissions to the run directory and denies the benchmark runner", async () => {
    const run = await build();
    const { permissions, env } = JSON.parse(readFileSync(run.settingsPath, "utf-8"));
    expect(env).toBeUndefined();
    for (const rule of permissions.allow as string[]) {
      const target = rule.match(/^(?:Read|Edit|Write)\((.*)\)$/)?.[1];
      if (target !== undefined) expect(target).toBe(`//${run.runDir.slice(1)}/**`);
      else expect(rule).toMatch(/^Bash\(/);
    }
    expect(permissions.deny).toContain("Bash(*benchmark-run*)");
  });

  it("denies the limit's command and file, and the install's settings file by its path", async () => {
    const run = await build([], undefined, "/the/install");
    const { deny } = JSON.parse(readFileSync(run.settingsPath, "utf-8")).permissions as { deny: string[] };
    expect(deny).toEqual(expect.arrayContaining([...LIMIT_DENIALS, "Edit(//the/install/config.json)", "Edit(//the/install/mcp-server/config.json)"]));
  });

  it("carries the harness's command rules and drops its path rules, relative ones included", async () => {
    const { permissions } = JSON.parse(readFileSync((await build()).settingsPath, "utf-8"));
    expect(permissions.allow).toContain("Bash(ls:*)");
    expect(permissions.allow).toContain("Bash(node mcp-server/dist/cli.js:*)");
    expect((permissions.allow as string[]).filter((rule) => rule.includes("../"))).toEqual([]);
    expect(permissions.deny).toEqual(["Bash(*benchmark-run*)", "Bash(git push:*)", ...LIMIT_DENIALS, ...secretDenials()]);
  });

  it("names no path outside the run directory in any allow rule, with a task's commands added", async () => {
    const run = await build();
    const code = await buildRunDirectory({
      runsRoot: fx.runsRoot,
      roundId: "round-1",
      runId: "run-code",
      sources: sources(),
      repositoryFor: fx.repositoryFor,
      configuration: configurationOf("cfg"),
      pillars: FIXTURE_PILLARS,
      allowCommands: ["Bash(npm test:*)"],
    });
    for (const directory of [run, code]) {
      const { permissions } = JSON.parse(readFileSync(directory.settingsPath, "utf-8"));
      for (const rule of permissions.allow as string[]) {
        const target = rule.match(/^(?:Read|Edit|Write)\((.*)\)$/)?.[1];
        if (target !== undefined) expect(target.startsWith(`//${directory.runDir.slice(1)}/`)).toBe(true);
      }
    }
    expect(JSON.parse(readFileSync(code.settingsPath, "utf-8")).permissions.allow).toContain("Bash(npm test:*)");
  });
});

describe("the built harness", () => {
  const logPath = (): string => join(fx.base, "build.log");
  beforeEach(() => {
    process.env.BUILD_LOG = logPath();
  });
  afterEach(() => {
    delete process.env.BUILD_LOG;
  });

  it("builds once per commit, reuses the cache and puts the dist in the run directory, ignored by the baseline", async () => {
    const first = await ensureHarnessBuild(fx.harnessDir, fx.harnessCommit, fx.runsRoot);
    expect(await ensureHarnessBuild(fx.harnessDir, fx.harnessCommit, fx.runsRoot)).toBe(first);
    expect(readFileSync(logPath(), "utf-8")).toBe("built\n");

    counter += 1;
    const run = await buildRunDirectory({
      runsRoot: fx.runsRoot,
      roundId: "round-1",
      runId: `run-${counter}`,
      sources: sources(),
      repositoryFor: fx.repositoryFor,
      configuration: configurationOf("cfg"),
      pillars: FIXTURE_PILLARS,
      harnessDist: { [fx.harnessCommit]: first },
    });
    expect(readFileSync(join(run.runDir, "mcp-server", "dist", "cli.js"), "utf-8")).toContain("// built");
    expect(git(run.runDir, ["ls-files", "mcp-server/dist"]).trim()).toBe("");
    expect(git(run.runDir, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("stops with an error when the build fails and leaves no cache behind", async () => {
    await writeFile(join(fx.harnessDir, "mcp-server", "package.json"), JSON.stringify({ scripts: { build: "exit 1" } }));
    git(fx.harnessDir, ["add", "-A"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "break the build"]);
    const broken = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
    await expect(ensureHarnessBuild(fx.harnessDir, broken, fx.runsRoot)).rejects.toThrow(/build failed.*no run was started/);
    expect(existsSync(join(fx.runsRoot, ".build-cache", broken))).toBe(false);
  });
});

describe("the runs root", () => {
  it("prefers the environment, then the file, then the cache directory", () => {
    expect(resolveBenchmarkRunsDir("/file", "/env", "/cache")).toBe("/env");
    expect(resolveBenchmarkRunsDir("/file", undefined, "/cache")).toBe("/file");
    expect(resolveBenchmarkRunsDir(undefined, " ", "/cache")).toBe("/cache/duncan/benchmark-runs");
  });

  it.each(["CLAUDE.md", "AGENTS.md", ".ai", ".git"])("refuses a root with an ancestor holding %s", async (marker) => {
    const guarded = join(fx.base, "guarded");
    await mkdir(join(guarded, "deeper"), { recursive: true });
    await (marker === ".ai" || marker === ".git" ? mkdir(join(guarded, marker)) : writeFile(join(guarded, marker), "x"));
    expect(() => assertRunsRootIsolated(join(guarded, "deeper", "runs"))).toThrow(BenchmarkError);
    await expect(
      buildRunDirectory({
        runsRoot: join(guarded, "deeper", "runs"),
        roundId: "r",
        runId: "r",
        sources: sources(),
        repositoryFor: fx.repositoryFor,
        configuration: configurationOf("cfg"),
        pillars: FIXTURE_PILLARS,
      }),
    ).rejects.toThrow(/not isolated/);
    expect(existsSync(join(guarded, "deeper", "runs"))).toBe(false);
  });

  it("accepts a root under no marker", () => {
    expect(() => assertRunsRootIsolated(fx.runsRoot)).not.toThrow();
  });
});

describe("globs", () => {
  it("lets * stay in a segment, ** cross them and a trailing slash name a directory", () => {
    expect(globToRegExp("a/*/b/").test("a/x/b/")).toBe(true);
    expect(globToRegExp("a/*/b/").test("a/x/y/b/")).toBe(false);
    expect(globToRegExp("a/**/b.md").test("a/x/y/b.md")).toBe(true);
    expect(globToRegExp("a/b/").test("a/b")).toBe(false);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
  });
});

describe("binary media", () => {
  const STATE = "domains/it/projects/shop/state";
  const media: Record<string, number> = {
    [`${STATE}/shots/landing.png`]: 1000,
    [`${STATE}/shots/deep/nested/form.JPEG`]: 300,
    [`${STATE}/recordings/walkthrough.webm`]: 2000,
    [`${STATE}/exports/report.pdf`]: 500,
    [`${STATE}/exports/bundle.tar.gz`]: 400,
  };
  const text: Record<string, string> = {
    [`${STATE}/meta.yaml`]: "version: 1\n",
    [`${STATE}/diagram.svg`]: "<svg xmlns='http://www.w3.org/2000/svg'/>\n",
    "README.md": "# parent\n",
  };
  let parentCommit: string;

  beforeEach(async () => {
    const parentDir = join(fx.codebasesDir, "parent");
    for (const [path, size] of Object.entries(media)) {
      await mkdir(join(parentDir, path, ".."), { recursive: true });
      await writeFile(join(parentDir, path), Buffer.alloc(size, 7));
    }
    for (const [path, content] of Object.entries(text)) {
      await mkdir(join(parentDir, path, ".."), { recursive: true });
      await writeFile(join(parentDir, path), content);
    }
    git(parentDir, ["init", "-q", "-b", "main"]);
    git(parentDir, ["add", "-A"]);
    git(parentDir, ["commit", "-q", "-m", "parent"]);
    parentCommit = git(parentDir, ["rev-parse", "HEAD"]).trim();
  });

  async function buildWithParent(keepMedia?: KeepMedia) {
    counter += 1;
    return buildRunDirectory({
      runsRoot: fx.runsRoot,
      roundId: "round-media",
      runId: `run-${counter}`,
      sources: [...sources(), { repo: "parent", commit: parentCommit, at: "codebases/parent" }],
      repositoryFor: fx.repositoryFor,
      configuration: configurationOf("cfg", []),
      pillars: FIXTURE_PILLARS,
      ...(keepMedia === undefined ? {} : { keepMedia }),
    });
  }

  const bytesOf = (dir: string): number => files(dir).reduce((total, file) => total + statSync(join(dir, file)).size, 0);

  it("recognises media by extension, whatever the case, and leaves SVG as text", () => {
    expect(isMediaPath("a/b/shot.PNG")).toBe(true);
    expect(isMediaPath("clip.webm")).toBe(true);
    expect(isMediaPath("x.tar.gz")).toBe(true);
    expect(isMediaPath("diagram.svg")).toBe(false);
    expect(isMediaPath("dir.png/readme")).toBe(false);
    expect(isMediaPath("Makefile")).toBe(false);
  });

  it("leaves every image, recording, PDF and archive out of an exported state directory by default, and counts them", async () => {
    const { runDir, mediaLeftOut } = await buildWithParent();
    const exported = files(join(runDir, "codebases", "parent"));
    expect(exported.filter(isMediaPath)).toEqual([]);
    expect(exported.sort()).toEqual(Object.keys(text).sort());
    expect(mediaLeftOut).toEqual([
      { repo: "harness", at: ".", files: 0, bytes: 0 },
      { repo: "shop", at: "codebases/shop", files: 0, bytes: 0 },
      { repo: "parent", at: "codebases/parent", files: 5, bytes: 4200 },
    ]);
    expect(bytesOf(join(runDir, "codebases", "parent"))).toBeLessThan(200);
  });

  it("keeps them all when the task opts in", async () => {
    const { runDir, mediaLeftOut } = await buildWithParent("all");
    expect(files(join(runDir, "codebases", "parent")).filter(isMediaPath).sort()).toEqual(Object.keys(media).sort());
    expect(mediaLeftOut.every((entry) => entry.files === 0 && entry.bytes === 0)).toBe(true);
  });

  it("keeps only the paths a task lists, and counts the rest", async () => {
    const { runDir, mediaLeftOut } = await buildWithParent([`codebases/parent/${STATE}/shots/**`]);
    expect(files(join(runDir, "codebases", "parent")).filter(isMediaPath).sort()).toEqual([
      `${STATE}/shots/deep/nested/form.JPEG`,
      `${STATE}/shots/landing.png`,
    ]);
    expect(mediaLeftOut.at(-1)).toEqual({ repo: "parent", at: "codebases/parent", files: 3, bytes: 2900 });
  });

  it("is an opt-in a task file can declare", () => {
    const task = (keepMedia: unknown) =>
      parseTask(
        stringify({
          id: "needs-images",
          kind: "question",
          description: "d",
          instruction: "i",
          sources: [{ repo: "harness", commit: "abcdef1", at: "." }],
          grader: { properties: [{ kind: "contains", text: "x" }] },
          ...(keepMedia === undefined ? {} : { keepMedia }),
        }),
        "needs-images.yaml",
      );
    expect(task(undefined).item?.keepMedia).toBeUndefined();
    expect(task("all").item?.keepMedia).toBe("all");
    expect(task(["codebases/app/src/fixtures/*.png"]).item?.keepMedia).toEqual(["codebases/app/src/fixtures/*.png"]);
    expect(task("some").problems.length).toBeGreaterThan(0);
  });
});

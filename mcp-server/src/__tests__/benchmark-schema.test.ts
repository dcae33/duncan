import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parsePillars, loadPillars } from "../benchmark/pillars";
import { benchmarkPlaces } from "../workspaces/benchmark-places";
import { loadConfigurations, loadTasks, parseConfiguration, parseTask } from "../benchmark/schema";

const TASK = [
  "id: where-is-config",
  "kind: question",
  "description: Finds the configuration file",
  "instruction: Where is the configuration read from?",
  "sources:",
  "  - { repo: harness, commit: abc1234, at: . }",
  "  - { repo: shop, commit: 0123456789abcdef0123456789abcdef01234567, at: codebases/shop }",
  "tags: [smoke]",
  "grader:",
  "  properties:",
  "    - { kind: contains, text: config.json }",
  "",
].join("\n");

const CONFIGURATION = [
  "name: no-knowledge",
  "description: Everything on except knowledge",
  "off: [knowledge]",
  "model: some-model",
  "",
].join("\n");

const PILLARS = [
  "pillars:",
  ...["knowledge", "memory", "graph-recall", "playbooks", "working-notes", "model-routing"].flatMap((id) => [
    `  ${id}:`,
    `    title: ${id}`,
  ]),
  "",
].join("\n");

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "benchmark-schema-"));
  await mkdir(join(dir, "tasks"));
  await mkdir(join(dir, "configs"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("task files", () => {
  it("accepts a valid question task and defaults its tags", () => {
    const parsed = parseTask(TASK, "where-is-config.yaml");
    expect(parsed.problems).toEqual([]);
    expect(parsed.item?.kind).toBe("question");
    expect(parseTask(TASK.replace("tags: [smoke]\n", ""), "where-is-config.yaml").item?.tags).toEqual([]);
  });

  it("refuses the old placeholder code grader, which named no repo, shipped commit or hidden tests", () => {
    const code = TASK.replace("kind: question", "kind: code").replace(/grader:[\s\S]*$/, "grader: { command: npm test }\n");
    expect(parseTask(code, "where-is-config.yaml").problems.join("\n")).toContain("grader.repo");
  });

  it("refuses an unknown field by name", () => {
    const parsed = parseTask(`${TASK}difficulty: hard\n`, "where-is-config.yaml");
    expect(parsed.item).toBeUndefined();
    expect(parsed.problems.join("\n")).toContain('where-is-config.yaml: Unrecognized key: "difficulty"');
  });

  it("validates question properties with the evals vocabulary", () => {
    const parsed = parseTask(TASK.replace("kind: contains", "kind: matches"), "where-is-config.yaml");
    expect(parsed.item).toBeUndefined();
    expect(parsed.problems[0]).toContain("grader.properties.0");
  });

  it("accepts a nested codebase key and a task's omissions, and refuses an omission outside the run directory", () => {
    const nested = parseTask(TASK.replace("repo: shop", "repo: shop/shop-api"), "where-is-config.yaml");
    expect(nested.problems).toEqual([]);
    expect(parseTask(TASK.replace("repo: shop", "repo: shop//api"), "where-is-config.yaml").problems[0]).toContain("codebase key");
    const omitting = parseTask(`${TASK}omit: [docs/answers.md]\n`, "where-is-config.yaml");
    expect(omitting.item?.omit).toEqual(["docs/answers.md"]);
    expect(parseTask(TASK, "where-is-config.yaml").item?.omit).toEqual([]);
    expect(parseTask(`${TASK}omit: [../answers.md]\n`, "where-is-config.yaml").problems[0]).toContain("inside it");
  });

  it("refuses an id that differs from the file name, a short sha and a destination outside the run directory", () => {
    expect(parseTask(TASK, "other.yaml").problems).toEqual(['other.yaml: id "where-is-config" must equal the file name "other"']);
    expect(parseTask(TASK.replace("abc1234", "abc12"), "where-is-config.yaml").problems[0]).toContain("7 to 40");
    expect(parseTask(TASK.replace("at: codebases/shop", "at: ../shop"), "where-is-config.yaml").problems[0]).toContain("inside it");
  });
});

describe("configuration files", () => {
  it("accepts a valid configuration and defaults the guard to 2", () => {
    const parsed = parseConfiguration(CONFIGURATION, "no-knowledge.yaml");
    expect(parsed.problems).toEqual([]);
    expect(parsed.item?.guardUsd).toBe(2);
  });

  it("refuses an unknown field by name", () => {
    const parsed = parseConfiguration(`${CONFIGURATION}temperature: 0\n`, "no-knowledge.yaml");
    expect(parsed.problems.join("\n")).toContain('Unrecognized key: "temperature"');
  });

  it("refuses an unknown pillar id in off", () => {
    const parsed = parseConfiguration(CONFIGURATION.replace("[knowledge]", "[knowledge, telepathy]"), "no-knowledge.yaml");
    expect(parsed.item).toBeUndefined();
    expect(parsed.problems[0]).toContain("off.1");
  });
});

describe("pillar definitions", () => {
  it("requires all six pillars and defaults hooks and paths to empty", () => {
    const parsed = parsePillars(PILLARS, "pillars.yaml");
    expect(parsed.problems).toEqual([]);
    expect(parsed.pillars?.memory).toEqual({ title: "memory", hooks: [], paths: [], stripLines: [] });

    const missing = parsePillars(PILLARS.replace("  memory:\n    title: memory\n", ""), "pillars.yaml");
    expect(missing.pillars).toBeNull();
    expect(missing.problems[0]).toContain("pillars.yaml: pillars.memory");
  });

  it("refuses an unknown pillar and a hook given as a path", () => {
    expect(parsePillars(`${PILLARS}  telepathy:\n    title: x\n`, "pillars.yaml").pillars).toBeNull();
    expect(parsePillars(PILLARS.replace("title: memory", "title: memory\n    hooks: [.claude/hooks/a.sh]"), "pillars.yaml").pillars).toBeNull();
  });

  it("reports a missing file as a problem", async () => {
    expect((await loadPillars(dir)).problems[0]).toContain("pillars.yaml: file not found");
  });
});

describe("loading a directory", () => {
  it("loads the valid files and names the problems of the others", async () => {
    await writeFile(join(dir, "tasks", "where-is-config.yaml"), TASK);
    await writeFile(join(dir, "tasks", "broken.yaml"), "id: broken\nkind: question\n");
    await writeFile(join(dir, "configs", "no-knowledge.yaml"), CONFIGURATION);

    const tasks = await loadTasks(dir);
    expect(tasks.items.map((task) => task.id)).toEqual(["where-is-config"]);
    expect(tasks.problems.every((problem) => problem.startsWith("broken.yaml: "))).toBe(true);
    expect(tasks.problems.length).toBeGreaterThan(1);
    expect((await loadConfigurations(dir)).items.map((item) => item.name)).toEqual(["no-knowledge"]);
  });

  it("treats a missing directory as empty", async () => {
    expect(await loadTasks(join(dir, "nowhere"))).toEqual({ items: [], problems: [] });
  });
});

describe("loading through the places of an install", () => {
  const workspace = (root: string, name: string) => {
    const wsDir = join(root, "workspaces", name);
    return { name, sphere: name, boundary: "never-leaves" as const, path: `workspaces/${name}`, dir: wsDir, projectsDir: join(wsDir, "projects"), personalDir: wsDir };
  };

  it("loads tasks from two workspaces and the old folder together, each with its workspace", async () => {
    const engineDir = join(dir, "engine");
    const places = benchmarkPlaces({ mode: "instance", rootDir: dir, default: "main", workspaces: [workspace(dir, "main"), workspace(dir, "second")] }, engineDir);
    const put = async (folder: string, id: string) => {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, `${id}.yaml`), TASK.replace("where-is-config", id));
    };
    await put(join(dir, "domains", "it", "benchmarks", "tasks"), "old-task");
    await put(join(dir, "workspaces", "main", "benchmarks", "tasks"), "main-task");
    await put(join(dir, "workspaces", "second", "benchmarks", "tasks"), "second-task");
    const load = await loadTasks(places);
    expect(load.items.map((task) => task.id)).toEqual(["old-task", "main-task", "second-task"]);
    expect(load.workspaces).toEqual({ "old-task": "main", "main-task": "main", "second-task": "second" });
    expect(load.problems).toEqual([]);
  });

  it("reports a task id two workspaces hold, naming both files, and keeps the earlier", async () => {
    const places = benchmarkPlaces({ mode: "instance", rootDir: dir, default: "main", workspaces: [workspace(dir, "main"), workspace(dir, "second")] }, join(dir, "engine"));
    for (const name of ["main", "second"]) {
      await mkdir(join(dir, "workspaces", name, "benchmarks", "tasks"), { recursive: true });
      await writeFile(join(dir, "workspaces", name, "benchmarks", "tasks", "where-is-config.yaml"), TASK);
    }
    const load = await loadTasks(places);
    expect(load.items).toHaveLength(1);
    expect(load.problems).toEqual([
      `${join(dir, "workspaces", "second", "benchmarks", "tasks", "where-is-config.yaml")}: id "where-is-config" is already used by ${join(dir, "workspaces", "main", "benchmarks", "tasks", "where-is-config.yaml")}`,
    ]);
  });

  it("loads the shipped configuration with a calibration one under assistant/benchmarks, and the pillars file from the engine", async () => {
    const engineDir = join(dir, "engine");
    const places = benchmarkPlaces({ mode: "instance", rootDir: dir, default: "main", workspaces: [workspace(dir, "main")] }, engineDir);
    await mkdir(join(engineDir, "domains", "it", "benchmarks", "configs"), { recursive: true });
    await mkdir(join(dir, "assistant", "benchmarks", "configs"), { recursive: true });
    await writeFile(join(engineDir, "domains", "it", "benchmarks", "pillars.yaml"), PILLARS);
    await writeFile(join(engineDir, "domains", "it", "benchmarks", "configs", "no-knowledge.yaml"), CONFIGURATION);
    await writeFile(join(dir, "assistant", "benchmarks", "configs", "calibration-a.yaml"), CONFIGURATION.replace("no-knowledge", "calibration-a"));
    expect((await loadConfigurations(places)).items.map((item) => item.name)).toEqual(["no-knowledge", "calibration-a"]);
    expect((await loadPillars(places)).pillars).not.toBeNull();
  });
});

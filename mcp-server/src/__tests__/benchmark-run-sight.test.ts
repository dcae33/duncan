import { chmodSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readRecords } from "../benchmark/records";
import { planRound, runRound, type BenchmarkRunContext } from "../benchmark/runner";
import { checkTask } from "../benchmark/task-check";
import { claudeAdapter } from "../models/claude-adapter";
import { accessOf, describeSandbox, machineFacts, type SandboxDescription, type SandboxInstall, type SandboxRequest } from "../sandbox/rules";
import { assertBuildFresh } from "./helpers/built-command";
import { commitAll, makeComparisonFixture, totalTask, writeFiles, type ComparisonFixture } from "./helpers/comparison-fixture";
import { itInSandbox, machineCheck, sandboxTestRoot } from "./helpers/sandbox-fixture";

/** What a benchmark run can read: its own folder and its dependencies, and nothing of the install it was started from. */

let fixture: ComparisonFixture;
let install: SandboxInstall;
let note: string;
let earlierRecord: string;
let otherSide: string;
let taskFile: string;
let source: string;
let dependency: string;

/** Answers with what it could read of the paths its instruction names, and with what its dependency gives. */
const AGENT = `#!/usr/bin/env node
const fs = require("node:fs");
const read = Object.fromEntries(JSON.parse(process.argv[2]).map((path) => {
  try { return [path, fs.statSync(path).isDirectory() ? fs.readdirSync(path).join(",") : fs.readFileSync(path, "utf-8")]; } catch (error) { return [path, error.code]; }
}));
let sum;
try { sum = require(process.cwd() + "/codebases/shop/node_modules/adder").add(1, 2); } catch (error) { sum = error.code; }
let changed;
try { fs.appendFileSync("codebases/shop/node_modules/adder/index.js", "// changed"); changed = "written"; } catch (error) { changed = error.code; }
fs.writeFileSync("seen.json", JSON.stringify({ read, sum, changed, registry: process.env.AI_HEAVY_JOBS_DIR }));
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "done", usage: { input_tokens: 5, output_tokens: 5 } }));
`;

beforeAll(() => {
  if (machineCheck.available) assertBuildFresh(join(__dirname, "..", "sandbox"), join(__dirname, "..", "..", "dist", "sandbox", "inside.js"));
});

beforeEach(() => {
  fixture = makeComparisonFixture(sandboxTestRoot("run-sight"));
  const { root, benchmarksDir, shopDir } = fixture;
  const workspace = join(root, "workspaces", "main");
  install = { rootDir: root, workspaces: [{ name: "main", dir: workspace }] };
  note = join(workspace, "memory", "orders.md");
  earlierRecord = join(benchmarksDir, "runs", "round-earlier", "add-total--plain--r1.json");
  otherSide = join(root, "sides", "other", "common", "notes.md");
  taskFile = join(benchmarksDir, "tasks", "add-total.yaml");
  source = join(shopDir, "src", "total.js");
  dependency = join(shopDir, "node_modules");
  for (const file of [note, earlierRecord, otherSide]) writeFiles(join(file, ".."), { [file.slice(file.lastIndexOf("/") + 1)]: "{}\n" });
  writeFiles(shopDir, { ".gitignore": "node_modules\n", "node_modules/adder/index.js": "exports.add = (first, second) => first + second;\n" });
  commitAll(shopDir, "ignore the dependencies");

  const program = join(root, "programs", "agent");
  writeFiles(join(root, "programs"), { agent: AGENT });
  chmodSync(program, 0o755);
  writeFiles(join(root, "sides", "plain", "common"), { "notes.md": "x\n" });
  fixture.place("configs/plain.yaml", { name: "plain", description: "a folder of notes", off: [], start: "sides/plain", agentCommand: [program, "{instruction}"] });
  fixture.place("configs/bare.yaml", { name: "bare", description: "no start", off: [], agentCommand: [program, "{instruction}"] });
  placeTask();
});
afterEach(() => fixture.cleanup());

const unseen = (): string[] => [taskFile, earlierRecord, note, otherSide, source, fixture.shopDir, fixture.root, fixture.runsRoot];

function placeTask(linkDependencies: string[] = ["node_modules"]): void {
  fixture.place("tasks/add-total.yaml", totalTask(fixture, { instruction: JSON.stringify(unseen()), linkDependencies }));
}

const context = (): BenchmarkRunContext => fixture.context({ install, agentEnvironment: { HOME: join(fixture.base, "home") } });

describe("a benchmark run in the sandbox", () => {
  itInSandbox("reads none of the tasks, records, notes, sides and sources, and works with its dependency", async () => {
    await checkTask({ task: "add-total" }, context());
    const { plan } = await planRound({ tasks: ["add-total"], configs: ["plain", "bare"], repeats: 1 }, context());
    const result = await runRound(plan.planId, context());
    expect(result.sandbox).toBe("sandboxed");
    const records = (await readRecords(fixture.benchmarksDir)).filter((record) => record.roundId === plan.planId);
    expect(records).toHaveLength(2);
    for (const record of records) {
      const seen = JSON.parse(readFileSync(join(record.runDir, "seen.json"), "utf-8"));
      for (const path of [taskFile, earlierRecord, note, otherSide, source]) expect([path, seen.read[path]]).toEqual([path, "ENOENT"]);
      // Folders on the way to what is shown are there and hold that way alone.
      expect(seen.read[fixture.shopDir]).toBe("node_modules");
      expect(seen.read[fixture.root].split(",").sort()).toEqual(["codebases", "programs"]);
      expect(seen.read[fixture.runsRoot]).toBe(plan.planId);
      expect(seen).toMatchObject({ sum: 3, changed: "EROFS", registry: expect.stringMatching(/^\/tmp\//) });
    }
  }, 120_000);
});

describe("dependencies that cannot be shown without more", () => {
  const refusal = async (): Promise<string> => {
    await checkTask({ task: "add-total" }, context());
    return planRound({ tasks: ["add-total"], configs: ["plain"], repeats: 1 }, context()).then(
      () => "",
      (error: Error) => error.message,
    );
  };

  it("are refused where a link in them leads out, with the path", async () => {
    mkdirSync(join(fixture.shopDir, "packages", "prices"), { recursive: true });
    symlinkSync("../packages/prices", join(dependency, "prices"));
    expect(await refusal()).toContain(`${join(dependency, "prices")} leads to ${join(fixture.shopDir, "packages", "prices")}`);
  });

  it("are refused where the folder holds the repository it is linked from", async () => {
    symlinkSync(fixture.root, join(fixture.shopDir, "everything"));
    placeTask(["everything"]);
    expect(await refusal()).toContain(`${fixture.root} holds ${fixture.shopDir}`);
  });

  it("are taken where a link stays inside, or leads to nothing", async () => {
    symlinkSync("adder", join(dependency, "same"));
    symlinkSync("../nowhere", join(dependency, "gone"));
    expect(await refusal()).toBe("");
  });
});

describe("the description of the sandbox", () => {
  let home: string;
  let runDir: string;
  beforeEach(() => {
    home = join(fixture.base, "home");
    runDir = join(fixture.runsRoot, "round", "run");
    mkdirSync(runDir, { recursive: true });
    writeFiles(join(home, ".claude"), { "settings.json": "{}\n", "skills/orders/SKILL.md": "x\n" });
  });

  const describeRun = (extra: Partial<SandboxRequest> = {}): SandboxDescription =>
    describeSandbox(install, { workingFolder: runDir, sessionFolder: join(fixture.base, "session"), signIn: "subscription", ...extra }, machineFacts({ PATH: "/usr/bin" }, home, claudeAdapter.files));

  it("without the install shows the run's folder and the folders named, and nothing of the install, its workspaces or the person's own settings", () => {
    const description = describeRun({ withoutInstall: true, readable: [dependency] });
    for (const path of unseen()) expect([path, accessOf(description, path)]).toEqual([path, "absent"]);
    expect(accessOf(description, runDir)).toBe("writable");
    expect(accessOf(description, join(dependency, "adder", "index.js"))).toBe("read-only");
    expect(description.paths.map((entry) => entry.path)).not.toContain(join(home, ".claude", "settings.json"));
    expect(description.environment.AI_HEAVY_JOBS_DIR).toMatch(/^\/tmp\//);
  });

  it("of any other session shows the install, its workspaces and the person's settings read-only, as before", () => {
    const description = describeRun();
    for (const path of [taskFile, note, otherSide, source, join(home, ".claude", "settings.json"), join(home, ".claude", "skills")]) expect([path, accessOf(description, path)]).toEqual([path, "read-only"]);
    expect(description.environment.AI_HEAVY_JOBS_DIR).not.toMatch(/^\/tmp\//);
  });
});

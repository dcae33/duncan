import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));
// In this process the machine's check answers that no sandbox can be built; the commands below get a path without bubblewrap, which is the same answer.
jest.mock("../sandbox/bubblewrap", () => ({
  ...jest.requireActual<typeof import("../sandbox/bubblewrap")>("../sandbox/bubblewrap"),
  checkSandbox: () => ({ available: false, reason: "bubblewrap is not installed: there is no bwrap on the path", installLine: "sudo apt install bubblewrap" }),
}));

import type { ServeHandle } from "../dashboard/server";
import { makeHostPass } from "../host/pass";
import { installStanding } from "../sandbox/setting";
import { startServer } from "./helpers/handed-in";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";

/** On a trial the workflow is whole: what follows starts no model session, and none of it is refused. */

const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let fixture: InstallFixture;
let trialPath: string;

beforeAll(async () => {
  fixture = await makeInstallFixture("trial-standing-");
  trialPath = join(fixture.base, "bin-without-bubblewrap");
  mkdirSync(trialPath);
  for (const program of ["node", "git", "sh", "bash", "env", "dirname"]) symlinkSync(execFileSync("which", [program], { encoding: "utf-8" }).trim(), join(trialPath, program));
});
afterAll(async () => {
  await fixture.cleanup();
});

/** A command of the install through the CLI, on a path where the machine's check finds no bubblewrap. */
function run(command: string, input: unknown = {}): any {
  const result = spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root, PATH: trialPath },
    timeout: 240_000,
  });
  expect({ command, status: result.status, stderr: result.status === 0 ? "" : result.stderr }).toEqual({ command, status: 0, stderr: "" });
  return JSON.parse(result.stdout);
}

describe("a trial keeps the workflow", () => {
  it("is a trial on the path the commands get", () => {
    expect(installStanding({ PATH: trialPath }, "linux")).toMatchObject({ kind: "trial", reason: "bubblewrap is not installed: there is no bwrap on the path" });
  });

  it("makes a spec and a plan, claims a task and closes it with its check", () => {
    run("init", { name: "garden", vision: "Grow things.", stack: "soil" });
    run("create-spec", {
      project: "garden",
      name: "beds",
      objective: "Grow things.",
      successCriteria: [{ id: "SC-001", outcome: "Beds are planted", observedBy: "the check" }],
      actors: [{ name: "Gardener", description: "Plants." }],
      requirements: [{ id: "FR-001", name: "Beds", description: "Raised beds exist.", acceptance: "the check" }],
      constraints: ["None."],
      interfaces: { provides: "beds", consumes: "soil" },
    });
    run("create-plan", {
      project: "garden",
      name: "spring",
      specRef: "beds",
      overview: "Plant the beds.",
      doneWhen: [{ outcome: "the check passes", meets: ["SC-001"], command: "npm test" }],
      phases: [{ name: "Plant", tasks: [{ task: "P1.1", name: "Dig", files: ["a"], owner: "lead", implements: ["FR-001"], action: "Dig.", verify: "node -e \"process.exit(0)\"", done: "Dug." }] }],
    });
    expect(run("claim-task", { project: "garden", milestone: "spring", taskId: "P1.1" })).toMatchObject({ status: "in_progress" });
    const closed = run("update-status", { project: "garden", milestone: "spring", taskId: "P1.1", status: "done" });
    expect(closed).toMatchObject({ status: "done" });
    expect(closed.checks.passed.map((check: { check: string }) => check.check)).toEqual(["verify"]);
  }, 600_000);

  it("runs a heavy job", () => {
    expect(spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "heavy-run", JSON.stringify({ command: ["node", "-e", "process.exit(0)"], cwd: fixture.root })], {
      cwd: tmpdir(),
      encoding: "utf-8",
      // Its own registry and no headroom: the machine's would have it wait behind the suite that runs this test.
      env: { ...fixture.environment(), DUNCAN_ROOT: fixture.root, PATH: trialPath, AI_HEAVY_JOBS_DIR: join(fixture.base, "heavy-jobs"), AI_HEAVY_HEADROOM_MB: "0" },
      timeout: 120_000,
    }).status).toBe(0);
  }, 120_000);

  it("plans the night's job that starts no model", () => {
    mkdirSync(join(fixture.root, "assistant", "night-shift"), { recursive: true });
    writeFileSync(join(fixture.root, "assistant", "night-shift", "standing.yaml"), "jobs:\n  - id: tidy\n    command: [node, -e, \"process.exit(0)\"]\n    cwd: .\n");
    const night = run("night-shift-run", { dryRun: true });
    expect(night.jobs.find((job: { jobId: string }) => job.jobId === "free-tidy")).toMatchObject({ decision: "would-run" });
  }, 120_000);
});

describe("the console's pages on a trial", () => {
  let handle: ServeHandle;
  beforeAll(async () => {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "trial-standing-pages-"));
    const dir = join(TEST_ROOT, "domains", "it", "projects", "alpha");
    mkdirSync(join(dir, "state", "milestones"), { recursive: true });
    writeFileSync(join(dir, "project.md"), "# alpha\n\nThe alpha project.\n");
    writeFileSync(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n");
    handle = await startServer(0, { pass: makeHostPass(), vendorFolder: join(TEST_ROOT, "vendor") });
  });
  afterAll(async () => {
    await handle.close();
    await rm(TEST_ROOT, { recursive: true, force: true });
  });

  it.each(["/", "/alpha.html", "/benchmarks"])("reads %s", async (path) => {
    const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
    expect(answer.status).toBe(200);
  });
});

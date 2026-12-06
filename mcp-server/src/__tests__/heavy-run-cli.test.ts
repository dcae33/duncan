import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listLiveJobs, registerJob } from "../heavy/registry";

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;

let registryDir: string;

beforeEach(async () => {
  registryDir = await mkdtemp(join(tmpdir(), "heavy-run-cli-"));
});

afterEach(async () => {
  await rm(registryDir, { recursive: true, force: true });
});

function heavyRun(input: unknown) {
  return spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "heavy-run", JSON.stringify(input)], {
    cwd: tmpdir(),
    encoding: "utf-8",
    env: { ...process.env, AI_HEAVY_JOBS_DIR: registryDir, AI_HEAVY_HEADROOM_MB: "0", NODE_OPTIONS: "" },
    timeout: 60_000,
  });
}

const node = (script: string): string[] => [process.execPath, "-e", script];

describe("heavy-run input", () => {
  it.each([
    [{}, "command"],
    [{ command: [] }, "command"],
    [{ command: ["npx", "jest"], kind: "huge" }, "kind"],
    [{ command: ["npx", "jest"], format: "yaml" }, "format"],
    [{ command: ["npx", "jest"], timeoutMinutes: 0 }, "timeoutMinutes"],
    [{ command: ["npx", "jest"], workers: 4 }, "workers"],
  ])("refuses %j naming %s", (input, field) => {
    const result = heavyRun(input);
    expect(result.status).toBe(1);
    const error = JSON.parse(result.stderr) as { error: string };
    expect(error.error).toContain("Invalid heavy-run input");
    expect(error.error).toContain(field);
  });
});

describe("running through the CLI", () => {
  it("runs a job whole, passes its output through and exits zero", () => {
    const result = heavyRun({ command: node("console.log('job says hi')"), kind: "build" });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("job says hi");
    expect(result.stdout).toContain("heavy-run: build job run whole");
    expect(result.stdout).toContain("heavy-run summary: build ran, exit 0");
    expect(listLiveJobs(registryDir)).toEqual([]);
  });

  it("exits with the job's own code", () => {
    const result = heavyRun({ command: node("process.exit(3)"), kind: "lint" });
    expect(result.status).toBe(3);
    expect(result.stdout).toContain("exit 3");
  });

  it("prints only the summary on stdout in json format", () => {
    const result = heavyRun({ command: node("console.log('to stderr')"), kind: "typecheck", format: "json" });
    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout) as { kind: string; exitCode: number; shards: unknown[]; capacity: { source: string } };
    expect(summary).toMatchObject({ kind: "typecheck", exitCode: 0 });
    expect(summary.shards).toHaveLength(1);
    expect(result.stderr).toContain("to stderr");
  });

  it("exits 75 when the wait times out, naming what it waited for", () => {
    registerJob(registryDir, { argv: ["ng", "build"], cwd: "/web", kind: "build", estimatedPeakMb: 1, shard: null });
    const result = heavyRun({ command: node("console.log('never')"), kind: "build", timeoutMinutes: 0.001 });
    expect(result.status).toBe(75);
    expect(result.stdout).not.toContain("never\n");
    expect(result.stdout).toContain('"ng build" in /web');
    expect(result.stdout).toContain("gave up after 0.001 min");
  });
});

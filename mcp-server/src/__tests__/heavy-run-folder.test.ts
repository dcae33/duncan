import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { listLiveJobs, registerJob, removeJob } from "../heavy/registry";

/** A folder to run in that is missing, is a file or goes while the job waits is named as that, not as a missing program. */

const mcpRoot = join(__dirname, "..", "..");
const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
const ARGUMENTS = (input: unknown): string[] => ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), "heavy-run", JSON.stringify(input)];

let base = "";
let registryDir = "";

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), "heavy-run-folder-"));
  registryDir = join(base, "jobs");
});
afterEach(() => rm(base, { recursive: true, force: true }));

const environment = (): NodeJS.ProcessEnv => ({ ...process.env, AI_HEAVY_JOBS_DIR: registryDir, AI_HEAVY_HEADROOM_MB: "0", NODE_OPTIONS: "" });
const heavyRun = (input: unknown) => spawnSync("node", ARGUMENTS(input), { cwd: base, encoding: "utf-8", env: environment(), timeout: 60_000 });
const job = [process.execPath, "-e", "console.log('ran')"];
const blocker = () => registerJob(registryDir, { argv: ["ng", "build"], cwd: "/web", kind: "build", estimatedPeakMb: 1, shard: null });

describe.each(["text", "json"])("heavy-run and a wrong folder, in %s", (format) => {
  it.each([
    ["no/such/folder", "does not exist"],
    ["a-file", "is a file"],
  ])("refuses %s before it waits or is entered", async (cwd, fault) => {
    await writeFile(join(base, "a-file"), "");
    const held = blocker();
    const result = heavyRun({ command: job, cwd, format, timeoutMinutes: 0.001 });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr).error).toContain(fault);
    expect(JSON.parse(result.stderr).error).toContain(join(base, cwd));
    expect(result.stdout).toBe("");
    expect(listLiveJobs(registryDir).map((entry) => entry.id)).toEqual([held.id]);
  });

  it.each([
    ["goes", "does not exist", async (_folder: string) => undefined],
    ["becomes a file", "is a file", (folder: string) => writeFile(folder, "")],
  ])("says the same when the folder %s while the job waits", async (_name, fault, instead) => {
    const folder = join(base, "work");
    await mkdir(folder);
    const held = blocker();
    const child = spawn("node", ARGUMENTS({ command: job, cwd: folder, kind: "build", format }), { cwd: base, env: environment() });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const ended = new Promise<number | null>((done) => child.on("close", done));
    while (!`${stdout}${stderr}`.includes("waiting (")) await new Promise((wake) => setTimeout(wake, 50));
    await rm(folder, { recursive: true });
    await instead(folder);
    removeJob(registryDir, held.id);
    expect(await ended).toBe(1);
    expect(stderr).toContain(fault);
    expect(stderr).toContain(folder);
    expect(`${stdout}${stderr}`).not.toMatch(/could not start|ENOENT/);
    expect(listLiveJobs(registryDir)).toEqual([]);
  }, 40_000);
});

describe("heavy-run and a missing program", () => {
  it("names it as before, with 127", () => {
    const result = heavyRun({ command: ["no-such-program"], cwd: base });
    expect(result.status).toBe(127);
    expect(result.stderr).toContain("could not start no-such-program");
    expect(listLiveJobs(registryDir)).toEqual([]);
  });
});

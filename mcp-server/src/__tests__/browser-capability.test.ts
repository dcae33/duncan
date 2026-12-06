import { mkdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace } from "../workspaces/init";
import { loadInstance } from "../workspaces/instance";
import { UnknownWorkspaceError } from "../workspaces/resolve";
import { BrowserCapabilityError, applyBrowserInstall, checkBrowser, parseBuilds, planBrowserInstall } from "../workspaces/browser-capability";

let root: string;
let cache: string;
let workspaceDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "browser-capability-"));
  cache = join(root, "cache");
  await initWorkspace(root, { name: "main", sphere: "work", boundary: "never-leaves" });
  workspaceDir = join(root, "workspaces", "main");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const instance = () => loadInstance(root, "it");
const buildFolders = { chromium: () => join(cache, "chromium-1000"), ffmpeg: () => join(cache, "ffmpeg-2000") };

// The stand-in prints a dry run in the real format, with a repeated build as the real one does, and
// reads what to do from files beside it: builds.json (folders), fail (a failing install), calls.log.
const STAND_IN = `
const fs = require("fs");
const path = require("path");
const here = __dirname;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(here, "calls.log"), args.join(" ") + "\\n");
const config = JSON.parse(fs.readFileSync(path.join(here, "builds.json"), "utf-8"));
if (args[0] !== "install") process.exit(2);
if (args.includes("--dry-run")) {
  const blocks = config.builds.map((build) => build.title + "\\n  Install location:    " + build.folder + "\\n  Download url:        https://example.invalid/" + path.basename(build.folder) + ".zip");
  process.stdout.write(blocks.concat(config.repeat ? [blocks[blocks.length - 1]] : []).join("\\n\\n") + "\\n");
  process.exit(0);
}
if (fs.existsSync(path.join(here, "fail"))) {
  process.stderr.write("Error: download failed: network unreachable\\n");
  process.exit(1);
}
for (const build of config.builds) fs.mkdirSync(build.folder, { recursive: true });
process.stdout.write("installed\\n");
`;

async function placeDriver(options: { builds?: { title: string; folder: string }[]; present?: string[]; version?: string; repeat?: boolean } = {}) {
  const dir = join(workspaceDir, "node_modules", "playwright-core");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "playwright-core", version: options.version ?? "9.9.9", bin: { "playwright-core": "cli.js" } }));
  await writeFile(join(dir, "cli.js"), STAND_IN);
  const builds = options.builds ?? [
    { title: "Chrome for Testing 1.0.0 (stand-in chromium v1000)", folder: buildFolders.chromium() },
    { title: "FFmpeg (stand-in ffmpeg v2000)", folder: buildFolders.ffmpeg() },
  ];
  await writeFile(join(dir, "builds.json"), JSON.stringify({ builds, repeat: options.repeat ?? false }));
  for (const folder of options.present ?? []) mkdirSync(folder, { recursive: true });
  return dir;
}

const calls = (dir: string) => {
  try {
    return readFileSync(join(dir, "calls.log"), "utf-8").trim().split("\n");
  } catch {
    return [];
  }
};

describe("checkBrowser", () => {
  it("says not installed and gives the tools-install line when there is no driver, and writes nothing", async () => {
    const before = await readdir(workspaceDir);
    const answer = checkBrowser(instance(), { workspace: "main" });
    expect(answer).toEqual({
      workspace: "main",
      driver: { name: "playwright-core", installed: false },
      builds: [],
      ready: false,
      next: [`./duncan tools-install '{"workspace":"main","add":["playwright-core"],"dryRun":false}'`],
    });
    expect(await readdir(workspaceDir)).toEqual(before);
  });

  it("says ready with the version and each build's folder when every build is present, and starts only the dry run", async () => {
    const dir = await placeDriver({ present: [buildFolders.chromium(), buildFolders.ffmpeg()], repeat: true });
    const answer = checkBrowser(instance(), { workspace: "main" });
    expect(answer).toEqual({
      workspace: "main",
      driver: { name: "playwright-core", installed: true, version: "9.9.9" },
      builds: [
        { name: "Chrome for Testing 1.0.0 (stand-in chromium v1000)", location: buildFolders.chromium(), present: true },
        { name: "FFmpeg (stand-in ffmpeg v2000)", location: buildFolders.ffmpeg(), present: true },
      ],
      ready: true,
      next: [],
    });
    expect(calls(dir)).toEqual(["install --dry-run chromium"]);
  });

  it("says not ready, names the missing build and gives the browser-install line when a build is missing", async () => {
    const dir = await placeDriver({ present: [buildFolders.chromium()] });
    const answer = checkBrowser(instance(), { workspace: "main" });
    expect(answer.ready).toBe(false);
    expect(answer.builds.map((build) => [build.name, build.present])).toEqual([
      ["Chrome for Testing 1.0.0 (stand-in chromium v1000)", true],
      ["FFmpeg (stand-in ffmpeg v2000)", false],
    ]);
    expect(answer.next).toEqual([`./duncan browser-install '{"workspace":"main","dryRun":false}'`]);
    expect(calls(dir)).toEqual(["install --dry-run chromium"]);
    expect(await readdir(cache).catch(() => [])).toEqual(["chromium-1000"]);
  });

  it("reports a dry run with no build as not ready, never as ready", async () => {
    await placeDriver({ builds: [] });
    const answer = checkBrowser(instance(), { workspace: "main" });
    expect(answer).toMatchObject({ driver: { installed: true, version: "9.9.9" }, builds: [], ready: false });
    expect(answer.next).toHaveLength(1);
  });

  it("reports a dry run that fails as not ready", async () => {
    const dir = await placeDriver();
    await writeFile(join(dir, "builds.json"), "not json");
    expect(checkBrowser(instance(), { workspace: "main" })).toMatchObject({ builds: [], ready: false });
  });

  it("uses the default workspace when none is named and refuses an unknown one", () => {
    expect(checkBrowser(instance(), {}).workspace).toBe("main");
    expect(() => checkBrowser(instance(), { workspace: "nowhere" })).toThrow(UnknownWorkspaceError);
  });

  it("reads the build names and folders of a dry run in the driver's own format", () => {
    const output = [
      "Chrome for Testing 147.0.7727.15 (playwright chromium v1217)",
      "  Install location:    /cache/chromium-1217",
      "  Download url:        https://example.invalid/a.zip",
      "",
      "FFmpeg (playwright ffmpeg v1011)",
      "  Install location:    /cache/ffmpeg-1011",
      "  Download url:        https://example.invalid/b.zip",
      "  Download fallback 1: https://example.invalid/c.zip",
      "",
      "FFmpeg (playwright ffmpeg v1011)",
      "  Install location:    /cache/ffmpeg-1011",
      "",
    ].join("\n");
    expect(parseBuilds(output)).toEqual([
      { name: "Chrome for Testing 147.0.7727.15 (playwright chromium v1217)", location: "/cache/chromium-1217", present: false },
      { name: "FFmpeg (playwright ffmpeg v1011)", location: "/cache/ffmpeg-1011", present: false },
    ]);
  });
});

describe("planBrowserInstall", () => {
  it("lists the driver, the builds and the installer's command line, and starts no install", async () => {
    const dir = await placeDriver({ present: [buildFolders.chromium()] });
    const plan = planBrowserInstall(instance(), { workspace: "main" });
    expect(plan).toEqual({
      status: "dry-run",
      workspace: "main",
      driver: { name: "playwright-core", installed: true, version: "9.9.9" },
      builds: [
        { name: "Chrome for Testing 1.0.0 (stand-in chromium v1000)", location: buildFolders.chromium(), present: true },
        { name: "FFmpeg (stand-in ffmpeg v2000)", location: buildFolders.ffmpeg(), present: false },
      ],
      command: ["node", join(dir, "cli.js"), "install", "chromium"],
      cwd: workspaceDir,
    });
    expect(calls(dir)).toEqual(["install --dry-run chromium"]);
    expect(await readdir(cache)).toEqual(["chromium-1000"]);
  });

  it("refuses a workspace without the driver and gives the tools-install line", () => {
    expect(() => planBrowserInstall(instance(), { workspace: "main" })).toThrow(BrowserCapabilityError);
    expect(() => planBrowserInstall(instance(), { workspace: "main" })).toThrow(/tools-install '\{"workspace":"main","add":\["playwright-core"\],"dryRun":false\}'/);
  });
});

describe("applyBrowserInstall", () => {
  it("starts the driver's installer once from the workspace's copy and ends ready", async () => {
    const dir = await placeDriver();
    const answer = applyBrowserInstall(instance(), { workspace: "main" });
    expect(answer).toMatchObject({ status: "installed", workspace: "main", driver: { installed: true, version: "9.9.9" }, ready: true, next: [] });
    expect(answer.builds.every((build) => build.present)).toBe(true);
    expect(calls(dir).filter((line) => line === "install chromium")).toHaveLength(1);
    expect(await readdir(cache)).toEqual(["chromium-1000", "ffmpeg-2000"]);
  });

  it("fails with the installer's own words when it fails", async () => {
    const dir = await placeDriver();
    await writeFile(join(dir, "fail"), "");
    expect(() => applyBrowserInstall(instance(), { workspace: "main" })).toThrow(/failed.*network unreachable/s);
    expect(calls(dir).filter((line) => line === "install chromium")).toHaveLength(1);
  });

  it("refuses a workspace without the driver and starts nothing", () => {
    expect(() => applyBrowserInstall(instance(), { workspace: "main" })).toThrow(/is not installed in workspace "main".*tools-install/s);
  });

  it("refuses an unknown workspace", () => {
    expect(() => applyBrowserInstall(instance(), { workspace: "nowhere" })).toThrow(UnknownWorkspaceError);
  });
});

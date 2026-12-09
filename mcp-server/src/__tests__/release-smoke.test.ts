import { existsSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runProgram, type Runner } from "../release/archive";
import { SmokeError, smokeArchive } from "../release/smoke";
import { builtCommand } from "./helpers/built-command";
import { stageCheckout, type CheckoutArchive } from "./helpers/archive-fixture";

/** The smoke step on archives made of this checkout, which has to be built. */

let checkout: CheckoutArchive;

/** The entries the release build and its smoke test name in the system's temporary folder. */
const ownEntries = () => readdirSync(tmpdir()).filter((name) => /^duncan-(release|smoke)-/.test(name)).length;
let entriesAtStart: number;

beforeAll(async () => {
  entriesAtStart = ownEntries();
  builtCommand();
  checkout = await stageCheckout("release-smoke-");
}, 180_000);
afterAll(async () => {
  await checkout.cleanup();
  expect(ownEntries()).toBe(entriesAtStart);
});

/** A stage of its own, so a test can change the content before packing it. */
async function withFreshStage(body: (stage: CheckoutArchive) => Promise<void>): Promise<void> {
  const stage = await stageCheckout("release-smoke-stage-");
  try {
    await body(stage);
  } finally {
    await stage.cleanup();
  }
}

async function failure(promise: Promise<unknown>): Promise<SmokeError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SmokeError);
    return error as SmokeError;
  }
  throw new Error("the smoke step did not fail");
}

describe("the smoke step", () => {
  it("passes on an archive that runs by itself, and says whether the network was off", async () => {
    const archivePath = await checkout.pack("passing");
    const calls: string[] = [];
    const recording: Runner = (command, args, options) => {
      calls.push([command, ...args].join(" "));
      return runProgram(command, args, options);
    };
    const report = await smokeArchive({ archivePath, version: checkout.version, run: recording });
    expect(report.commands).toEqual(["install-init", "workspaces", "setup complete", "init", "gen-init-files", "sync-wrappers", "launcher workspaces", "night-shift-run dry run", "engine-verify"]);
    const canSwitchOff = runProgram("unshare", ["--user", "--map-root-user", "--net", "true"]).status === 0;
    expect(report.network).toBe(canSwitchOff ? "off" : "on");
    expect(report.networkNote === undefined).toBe(canSwitchOff);
    // No root override and no checkout: the command is the one inside the unpacked engine folder.
    expect(calls.some((call) => call.includes(`engine/${checkout.version}/mcp-server/dist/cli.js install-init`))).toBe(true);
  }, 240_000);

  it("removes its temporary install after a failure and keeps the failure's own message", async () => {
    await withFreshStage(async (stage) => {
      const folders: string[] = [];
      const noting: Runner = (command, args, options) => {
        if (options?.cwd !== undefined) folders.push(options.cwd);
        return runProgram(command, args, options);
      };
      await rm(join(stage.stageDir, "mcp-server", "node_modules", "yaml"), { recursive: true });
      const error = await failure(smokeArchive({ archivePath: await stage.pack(), version: stage.version, run: noting }));
      expect(error.message).toContain("install-init failed");
      expect(error.message).not.toContain("was kept");
      expect(folders.length).toBeGreaterThan(0);
      for (const folder of new Set(folders)) expect(existsSync(folder)).toBe(false);
    });
  }, 240_000);

  it("fails and names the command when a package is missing from the unpacked archive", async () => {
    await withFreshStage(async (stage) => {
      await rm(join(stage.stageDir, "mcp-server", "node_modules", "yaml"), { recursive: true });
      const error = await failure(smokeArchive({ archivePath: await stage.pack(), version: stage.version }));
      expect(error.command).toBe("install-init");
      expect(error.message).toContain("install-init failed");
      expect(error.message).toMatch(/yaml/);
    });
  }, 240_000);

  it("fails at engine-verify when a command wrote into the engine folder", async () => {
    await withFreshStage(async (stage) => {
      const writing: Runner = (command, args, options) => {
        const result = runProgram(command, args, options);
        const cli = args.find((argument) => argument.endsWith(join("dist", "cli.js")));
        if (cli !== undefined && args.includes("night-shift-run")) runProgram("sh", ["-c", 'echo stray > "$1"', "sh", join(cli, "..", "..", "..", "stray.txt")]);
        return result;
      };
      const error = await failure(smokeArchive({ archivePath: await stage.pack(), version: stage.version, run: writing }));
      expect(error.command).toBe("engine-verify");
      expect(error.message).toContain("stray.txt");
    });
  }, 240_000);
});

import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_ACTION_LENGTH, nightShiftInstall } from "../night/install";
import { NightError } from "../night/paths";
import { makeInstallFixture } from "./helpers/install-fixture";

const repoRoot = join(__dirname, "..", "..", "..");

const context = (overrides: Partial<Parameters<typeof nightShiftInstall>[0]> = {}) => ({
  rootDir: "/home/op/duncan",
  environment: { WSL_DISTRO_NAME: "Ubuntu" },
  ...overrides,
});

describe("night-shift-install", () => {
  it("prints the create command: a daily task at 00:55 whose action is the launcher alone", () => {
    const { create, action } = nightShiftInstall(context());
    expect(action).toBe("wsl.exe -d Ubuntu -- bash -l '/home/op/duncan/scripts/night-shift.sh'");
    expect(create).toBe(`schtasks /Create /TN "duncan night shift" /SC DAILY /ST 00:55 /F /TR "${action}"`);
  });

  it("prints the night script of the engine folder, by its absolute path, where the engine is the root", () => {
    expect(nightShiftInstall(context({ engineDir: "/home/op/duncan" })).action).toBe(nightShiftInstall(context()).action);
  });

  it("prints the launcher at the root with the word night when the engine sits in a folder of its own", () => {
    const { action } = nightShiftInstall(context({ engineDir: "/home/op/duncan/engine/1.3.0" }));
    expect(action).toBe("wsl.exe -d Ubuntu -- bash -l '/home/op/duncan/duncan' night");
    expect(action.length).toBeLessThanOrEqual(MAX_ACTION_LENGTH);
  });

  it("checks the scheduler's limit on the launcher's action", () => {
    const fixed = nightShiftInstall(context({ rootDir: "/r", engineDir: "/r/engine/1.3.0" })).action.length;
    const refusal = (): unknown => nightShiftInstall(context({ rootDir: `/r${"a".repeat(262 - fixed)}`, engineDir: `/r${"a".repeat(262 - fixed)}/engine/1.3.0` }));
    expect(refusal).toThrow(/caps a task's command at 261 characters and this one is 262/);
  });

  it("prints the matching delete command", () => {
    expect(nightShiftInstall(context()).delete).toBe('schtasks /Delete /TN "duncan night shift" /F');
  });

  it("keeps the action under the scheduler's 261 characters, run from this repository", () => {
    const { action } = nightShiftInstall(context({ rootDir: repoRoot }));
    expect(MAX_ACTION_LENGTH).toBe(261);
    expect(action.length).toBeLessThanOrEqual(261);
    expect(action).toContain(join(repoRoot, "scripts", "night-shift.sh"));
  });

  it("accepts an action of exactly 261 characters and refuses 262, naming the limit and the length", () => {
    const fixed = nightShiftInstall(context({ rootDir: "/r" })).action.length;
    const exact = nightShiftInstall(context({ rootDir: `/r${"a".repeat(261 - fixed)}` }));
    expect(exact.action.length).toBe(261);
    const refusal = (): unknown => nightShiftInstall(context({ rootDir: `/r${"a".repeat(262 - fixed)}` }));
    expect(refusal).toThrow(NightError);
    expect(refusal).toThrow(/caps a task's command at 261 characters and this one is 262/);
  });

  it("quotes a path with spaces and a distribution name with spaces so they survive", () => {
    const { action } = nightShiftInstall(context({ rootDir: "/home/op/my projects/ai", environment: { WSL_DISTRO_NAME: "Ubuntu 22.04" } }));
    expect(action).toBe("wsl.exe -d \\\"Ubuntu 22.04\\\" -- bash -l '/home/op/my projects/ai/scripts/night-shift.sh'");
  });

  it("escapes a single quote in a path for bash", () => {
    expect(nightShiftInstall(context({ rootDir: "/home/o'neil/ai" })).action).toContain("'/home/o'\\''neil/ai/scripts/night-shift.sh'");
  });

  it("refuses without WSL_DISTRO_NAME, and with a path the command cannot carry", () => {
    expect(() => nightShiftInstall(context({ environment: {} }))).toThrow(/WSL_DISTRO_NAME is not set/);
    expect(() => nightShiftInstall(context({ environment: { WSL_DISTRO_NAME: "  " } }))).toThrow(NightError);
    expect(() => nightShiftInstall(context({ rootDir: '/home/"quoted"/ai' }))).toThrow(/double quote/);
  });

  it("says it ran nothing, to use cmd and not PowerShell, that it needs a logged-on user and a PC that is awake", () => {
    const { note } = nightShiftInstall(context());
    expect(note).toContain("Nothing was run");
    expect(note).toContain("cmd prompt, not PowerShell");
    expect(note).toContain("only while you are logged on");
    expect(note).toContain("must not be asleep at 00:55");
  });
});

describe("the launcher", () => {
  const path = join(repoRoot, "scripts", "night-shift.sh");
  const script = readFileSync(path, "utf-8");

  it("exists and is executable", () => {
    expect(() => accessSync(path, constants.X_OK)).not.toThrow();
    expect(statSync(path).isFile()).toBe(true);
    expect(script.startsWith("#!/usr/bin/env bash")).toBe(true);
  });

  it("finds its root from its own path, makes nights/, clears NODE_OPTIONS and logs the launch", () => {
    for (const phrase of ['BASH_SOURCE[0]', 'mkdir -p "$nights"', "NODE_OPTIONS=", "mcp-server/dist/cli.js night-shift-run '{}'", "runner-launch.log", "2>&1"]) {
      expect(script).toContain(phrase);
    }
  });

  it("never names the benchmark runner", () => {
    expect(script).not.toContain("benchmark-run");
  });
});

/**
 * The launcher run for real in a scratch root, whose dist/cli.js is a stub that prints what it was asked
 * to run: the launch log lands in nights/ under whichever records root the configuration names.
 */
describe("the launcher's records root", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "night-launcher-"));
    mkdirSync(join(root, "scripts"));
    copyFileSync(join(repoRoot, "scripts", "night-shift.sh"), join(root, "scripts", "night-shift.sh"));
    mkdirSync(join(root, "mcp-server", "dist"), { recursive: true });
    writeFileSync(join(root, "mcp-server", "dist", "cli.js"), 'console.log("stub " + process.argv.slice(2).join(" "));\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function configure(values: Record<string, unknown>): void {
    writeFileSync(join(root, "mcp-server", "config.json"), JSON.stringify({ domain: "it", rootDir: null, ...values }));
  }

  /** Runs the launcher and returns its exit status. */
  function launch(env: Record<string, string | undefined> = {}): number | null {
    const base = { ...process.env };
    delete base.AI_NIGHT_SHIFT_DIR;
    // A night exports its root to the suite it runs, which would send this launcher to the real records.
    delete base.DUNCAN_ROOT;
    return spawnSync("bash", [join(root, "scripts", "night-shift.sh")], { cwd: tmpdir(), env: { ...base, ...env }, encoding: "utf-8" }).status;
  }

  const log = (records: string): string => readFileSync(join(records, "nights", "runner-launch.log"), "utf-8");

  it("writes under nightShiftDir when only config.json sets it", () => {
    const records = join(root, "elsewhere", "records");
    configure({ nightShiftDir: records });
    expect(launch()).toBe(0);
    expect(log(records)).toBe("stub night-shift-run {}\n");
    expect(existsSync(join(root, "assistant", "night-shift", "nights"))).toBe(false);
  });

  it("reads a relative nightShiftDir from the root, as the runner does", () => {
    configure({ nightShiftDir: "records" });
    launch();
    expect(log(join(root, "records"))).toContain("stub night-shift-run");
  });

  it("lets AI_NIGHT_SHIFT_DIR win over config.json", () => {
    configure({ nightShiftDir: join(root, "from-config") });
    launch({ AI_NIGHT_SHIFT_DIR: join(root, "from-env") });
    expect(log(join(root, "from-env"))).toContain("stub night-shift-run");
    expect(existsSync(join(root, "from-config"))).toBe(false);
  });

  it("uses assistant/night-shift when neither is set, with or without config.json", () => {
    launch();
    expect(log(join(root, "assistant", "night-shift"))).toContain("stub night-shift-run");
    configure({});
    launch();
    expect(log(join(root, "assistant", "night-shift")).match(/stub night-shift-run/g)).toHaveLength(2);
  });

  it("falls back to the environment variable or the default when node is missing", () => {
    configure({ nightShiftDir: join(root, "from-config") });
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const tool of ["bash", "dirname", "mkdir"]) symlinkSync(execFileSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf-8" }).trim(), join(bin, tool));
    // The runner cannot start without node either, so the launcher fails, with the reason in the log.
    expect(launch({ PATH: bin })).not.toBe(0);
    expect(log(join(root, "assistant", "night-shift"))).toContain("node");
    launch({ PATH: bin, AI_NIGHT_SHIFT_DIR: join(root, "from-env") });
    expect(existsSync(join(root, "from-env", "nights", "runner-launch.log"))).toBe(true);
    expect(existsSync(join(root, "from-config"))).toBe(false);
  });
});

/** The launcher run from an install's engine folder: the root is the folder above engine/{version}/, and the engine is not written. */
describe("the launcher of an install", () => {
  let root: string;
  let engine: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "night-launcher-install-"));
    engine = join(root, "engine", "1.0.0");
    writeFileSync(join(root, "instance.yaml"), "version: 1\n");
    mkdirSync(join(engine, "scripts"), { recursive: true });
    copyFileSync(join(repoRoot, "scripts", "night-shift.sh"), join(engine, "scripts", "night-shift.sh"));
    mkdirSync(join(engine, "mcp-server", "dist"), { recursive: true });
    writeFileSync(join(engine, "mcp-server", "dist", "cli.js"), 'console.log("stub " + process.argv.slice(2).join(" ") + " root=" + process.env.DUNCAN_ROOT + " cwd=" + process.cwd());\n');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function launch(env: Record<string, string | undefined> = {}): number | null {
    const base = { ...process.env };
    delete base.AI_NIGHT_SHIFT_DIR;
    delete base.DUNCAN_ROOT;
    return spawnSync("bash", [join(engine, "scripts", "night-shift.sh")], { cwd: tmpdir(), env: { ...base, ...env }, encoding: "utf-8" }).status;
  }

  const logOf = (records: string): string => readFileSync(join(records, "nights", "runner-launch.log"), "utf-8");
  const engineFiles = (): string[] => execFileSync("find", [engine, "-type", "f"], { encoding: "utf-8" }).trim().split("\n").sort();

  it("runs the engine's command on the root and writes the launch log under the root's night records, not the engine's", () => {
    const before = engineFiles();
    expect(launch()).toBe(0);
    expect(logOf(join(root, "assistant", "night-shift"))).toBe(`stub night-shift-run {} root=${root} cwd=${root}\n`);
    expect(existsSync(join(engine, "assistant"))).toBe(false);
    expect(engineFiles()).toEqual(before);
  });

  it("reads nightShiftDir from the root's config.json and ignores the engine's own file", () => {
    writeFileSync(join(engine, "mcp-server", "config.json"), JSON.stringify({ nightShiftDir: join(root, "from-engine") }));
    writeFileSync(join(root, "config.json"), JSON.stringify({ nightShiftDir: "records" }));
    launch();
    expect(logOf(join(root, "records"))).toContain("stub night-shift-run");
    expect(existsSync(join(root, "from-engine"))).toBe(false);
  });

  it("lets DUNCAN_ROOT name the root", async () => {
    const other = await mkdtemp(join(tmpdir(), "night-launcher-other-"));
    launch({ DUNCAN_ROOT: other });
    expect(logOf(join(other, "assistant", "night-shift"))).toContain(`root=${other} cwd=${other}`);
    expect(existsSync(join(root, "assistant"))).toBe(false);
    await rm(other, { recursive: true, force: true });
  });
});

describe("night-shift-install in an install", () => {
  it("prints an action that names the launcher at the root, run through the command inside the engine folder", async () => {
    const fixture = await makeInstallFixture("night-install-");
    await fixture.addBuiltCommand();
    try {
      const result = spawnSync("node", [join(fixture.engineDir, "mcp-server", "dist", "cli.js"), "night-shift-install", "{}"], {
        cwd: tmpdir(),
        encoding: "utf-8",
        env: { ...fixture.environment(), WSL_DISTRO_NAME: "Ubuntu" },
      });
      expect(result.status).toBe(0);
      const { action } = JSON.parse(result.stdout);
      expect(action).toBe(`wsl.exe -d Ubuntu -- bash -l '${join(fixture.root, "duncan")}' night`);
      expect(action.length).toBeLessThanOrEqual(MAX_ACTION_LENGTH);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);
});

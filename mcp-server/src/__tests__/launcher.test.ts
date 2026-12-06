import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runNight } from "../night/runner";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { makeNightFixture } from "./helpers/night-fixture";

/** The launcher at an install's root, written by gen-init-files and run as a person or a standing job would. */

let fixture: InstallFixture;
let launcher: string;

function launch(args: string[], root = fixture.root) {
  return spawnSync(join(root, "duncan"), args, { cwd: tmpdir(), encoding: "utf-8", env: fixture.environment(), timeout: 90_000 });
}

beforeAll(async () => {
  fixture = await makeInstallFixture("launcher-");
  await fixture.addBuiltCommand();
  fixture.run("gen-init-files");
  launcher = join(fixture.root, "duncan");
}, 120_000);
afterAll(() => fixture.cleanup());

describe("the launcher", () => {
  it("is written by gen-init-files, executable, and left alone when its content is already right", async () => {
    expect(statSync(launcher).mode & 0o111).not.toBe(0);
    const before = statSync(launcher).mtimeMs;
    fixture.run("gen-init-files");
    expect(statSync(launcher).mtimeMs).toBe(before);
    expect(await readFile(launcher, "utf-8")).toContain("GENERATED");
  }, 120_000);

  it("gives the same workspaces output as the engine's own command", () => {
    const engine = spawnSync("node", [join(fixture.engineDir, "mcp-server", "dist", "cli.js"), "workspaces", "{}"], { cwd: tmpdir(), encoding: "utf-8", env: fixture.environment() });
    const result = launch(["workspaces", "{}"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(engine.stdout);
    expect(JSON.parse(result.stdout).engine.dir).toBe(fixture.engineDir);
  }, 120_000);

  describe("with a stand-in command for the engine version", () => {
    let root: string;

    beforeAll(async () => {
      root = await mkdtemp(join(tmpdir(), "launcher-standin-"));
      await mkdir(join(root, "engine", "7.7.7", "mcp-server", "dist"), { recursive: true });
      await writeFile(
        join(root, "engine", "7.7.7", "mcp-server", "dist", "cli.js"),
        'console.log(JSON.stringify(process.argv.slice(2)));\nprocess.exit(Number(process.env.STAND_IN_EXIT ?? 0));\n',
        "utf-8",
      );
      await mkdir(join(root, "engine", "7.7.7", "scripts"), { recursive: true });
      await writeFile(join(root, "engine", "7.7.7", "mcp-server", "dist", "index.js"), 'console.log("server entry of 7.7.7 with " + process.argv.slice(2).length + " arguments");\n', "utf-8");
      await writeFile(join(root, "engine", "7.7.7", "scripts", "night-shift.sh"), 'echo "night script of 7.7.7 with $# arguments"\n', "utf-8");
      await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 7.7.7\n  migrations: []\n", "utf-8");
      await writeFile(join(root, "duncan"), await readFile(launcher, "utf-8"), { mode: 0o755 });
    });
    afterAll(() => rm(root, { recursive: true, force: true }));

    it("passes arguments with spaces and quotes on unchanged", () => {
      const args = ["a b", `it's "quoted"`, "", "{\"x\": 1}"];
      const result = launch(args, root);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(args);
    });

    it("hands the word night over to the night script of the recorded version", () => {
      const result = launch(["night"], root);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("night script of 7.7.7 with 0 arguments\n");
    });

    it("hands the word mcp alone over to the server entry of the recorded version and writes nothing of its own", () => {
      const result = launch(["mcp"], root);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("server entry of 7.7.7 with 0 arguments\n");
      expect(result.stderr).toBe("");
    });

    it("passes the word mcp with a further argument to the command", () => {
      const result = launch(["mcp", "extra"], root);
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(["mcp", "extra"]);
    });

    it("starts the server entry of another version once instance.yaml records it", async () => {
      await mkdir(join(root, "engine", "8.0.0", "mcp-server", "dist"), { recursive: true });
      await writeFile(join(root, "engine", "8.0.0", "mcp-server", "dist", "index.js"), 'console.log("server entry of 8.0.0");\n', "utf-8");
      const instance = await readFile(join(root, "instance.yaml"), "utf-8");
      try {
        await writeFile(join(root, "instance.yaml"), instance.replace("7.7.7", "8.0.0"), "utf-8");
        expect(launch(["mcp"], root).stdout).toBe("server entry of 8.0.0\n");
      } finally {
        await writeFile(join(root, "instance.yaml"), instance, "utf-8");
      }
      expect(launch(["mcp"], root).stdout).toBe("server entry of 7.7.7 with 0 arguments\n");
    });

    it("passes the exit code of a failing command through", () => {
      const result = spawnSync(join(root, "duncan"), ["x"], { cwd: tmpdir(), encoding: "utf-8", env: { ...fixture.environment(), STAND_IN_EXIT: "3" } });
      expect(result.status).toBe(3);
    });

    it("says so and exits 1 when the recorded version has no folder", async () => {
      await writeFile(join(root, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\nengine:\n  version: 8.8.8\n", "utf-8");
      const result = launch(["x"], root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("8.8.8");
      expect(result.stderr).toContain(join(root, "engine", "8.8.8"));
    });
  });

  it("is not written where the engine is the root", async () => {
    const root = await mkdtemp(join(tmpdir(), "launcher-root-"));
    try {
      const { generateLauncher } = await import("../self-improving/launcher");
      expect(await generateLauncher(root, root)).toBeNull();
      expect(existsSync(join(root, "duncan"))).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("is a command a standing job can use: a night dry run lists the job as one it would run", async () => {
    const night = await makeNightFixture();
    try {
      await night.writeStanding([{ id: "via-launcher", command: ["./duncan", "workspaces", "{}"], cwd: "." }]);
      const result = await runNight({ dryRun: true }, night.context("01:00:00"));
      expect(result.plan.jobs).toMatchObject([{ jobId: "free-via-launcher", decision: "would-run" }]);
    } finally {
      await night.cleanup();
    }
  });
});

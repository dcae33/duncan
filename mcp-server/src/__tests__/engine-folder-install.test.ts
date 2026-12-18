import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasBuiltCommand } from "./helpers/built-command";
import { fingerprint, makeInstallFixture, version, type InstallFixture } from "./helpers/install-fixture";

/**
 * An install with the engine in a folder of its own (helpers/install-fixture.ts): the commands run
 * against that root through the real CLI, and the engine folder must hold the same files with the
 * same content afterwards.
 */

let fixture: InstallFixture;
let root: string;
let engineDir: string;
let before: string[];

const environment = () => fixture.environment();
const run = (command: string, input: unknown = {}) => fixture.run(command, input);

/** Every engine path a generated file names, as written there. */
function enginePathsIn(text: string): string[] {
  return [...text.matchAll(new RegExp(`engine/${version.replaceAll(".", "\\.")}/[^\\s\`*'"),]+`, "g"))].map((match) => match[0].replace(/[.:;]$/, ""));
}

beforeAll(async () => {
  fixture = await makeInstallFixture("engine-folder-install-");
  ({ root, engineDir } = fixture);
  // A checkout with no build has no built command to carry; a stale one is named by the way in.
  if (hasBuiltCommand()) await fixture.addBuiltCommand();
  await writeFile(join(root, "workspaces", "main", "memory", "MEMORY.md"), "- [Short answers](feedback_short_answers.md)\n", "utf-8");
  await writeFile(
    join(root, "workspaces", "main", "memory", "feedback_short_answers.md"),
    "---\nname: Short answers\ndescription: keep answers short\n---\n\nKeep answers short.\n",
    "utf-8",
  );
  before = fingerprint(engineDir);
});
afterAll(async () => {
  await fixture.cleanup();
});

describe("an install with the engine in a folder of its own", () => {
  it("holds nothing of the engine at the root", () => {
    for (const path of ["mcp-server", "domains/it/playbooks", "domains/it/init-source.md", "scripts"]) {
      expect(existsSync(join(root, path))).toBe(false);
    }
  });

  it("reports the version's folder as the engine in use", () => {
    const report = run("workspaces");
    expect(report.engine).toEqual({ dir: engineDir, version, layout: "own-folder" });
    expect(report.workspaces.map((workspace: { name: string }) => workspace.name)).toEqual(["main"]);
  }, 90_000);

  it("creates a project, a spec and a plan under the root", () => {
    expect(run("init", { name: "garden", vision: "Grow things.", stack: "soil" })).toMatchObject({ workspace: "main" });
    const spec = run("create-spec", {
      project: "garden",
      name: "beds",
      objective: "Grow things.",
      successCriteria: [{ id: "SC-001", outcome: "Beds are planted", observedBy: "npm test" }],
      actors: [{ name: "Gardener", description: "Plants." }],
      requirements: [{ id: "FR-001", name: "Beds", description: "Raised beds exist.", acceptance: "npm test" }],
      constraints: ["None."],
      interfaces: { provides: "beds", consumes: "soil" },
    });
    expect(spec.path).toBe(join(root, "workspaces", "main", "projects", "garden", "specs", "beds.md"));
    const plan = run("create-plan", {
      project: "garden",
      name: "spring",
      specRef: "beds",
      overview: "Plant the beds.",
      doneWhen: [{ outcome: "npm test passes", meets: ["SC-001"], command: "npm test" }],
      phases: [{ name: "Plant", tasks: [{ task: "P1.1", name: "Dig", files: ["a"], owner: "lead", implements: ["FR-001"], action: "Dig.", verify: "npm test", done: "Dug." }] }],
    });
    expect(plan.path.startsWith(join(root, "workspaces", "main", "projects", "garden", "plans"))).toBe(true);
  }, 240_000);

  it("generates the wrappers under the root, each naming an existing playbook in the engine", async () => {
    const result = run("sync-wrappers");
    expect(result.byTool.claude).toBeGreaterThan(0);
    expect(result.written.every((path: string) => path.startsWith(root) && !path.startsWith(engineDir))).toBe(true);
    for (const path of result.written as string[]) {
      const named = enginePathsIn(await readFile(path, "utf-8"));
      expect(named.length).toBeGreaterThan(0);
      for (const enginePath of named) expect(existsSync(join(root, enginePath))).toBe(true);
    }
    const digest = await readFile(join(root, ".claude", "skills", "digest", "SKILL.md"), "utf-8");
    expect(digest).toContain(`source: engine/${version}/domains/it/playbooks/digest/SKILL.md\n`);
  }, 90_000);

  it("generates the init files under the root, every engine path in them resolving from the root", async () => {
    const result = run("gen-init-files");
    expect(result.files).toBe(5);
    for (const path of result.written as string[]) {
      expect(path.startsWith(root) && !path.startsWith(engineDir)).toBe(true);
      const text = await readFile(path, "utf-8");
      for (const enginePath of enginePathsIn(text)) {
        expect({ enginePath, exists: existsSync(join(root, enginePath.replace("{name}", "digest"))) }).toEqual({ enginePath, exists: true });
      }
    }
    // CLAUDE.md loads AGENTS.md, which holds the shared text, so a Claude session reads both.
    const claude = (await readFile(join(root, "CLAUDE.md"), "utf-8")) + (await readFile(join(root, "AGENTS.md"), "utf-8"));
    expect(claude).toContain(`engine/${version}/mcp-server/TOOLS.md`);
    expect(claude).toContain(`engine/${version}/domains/it/agent-rules.md`);
    expect(claude).not.toMatch(/(^|[\s`'"(])mcp-server\/TOOLS\.md/m);
  }, 90_000);

  it("holds no init file and no command wrapper in the engine folder, and the root holds its own", () => {
    for (const path of ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", join(".github", "copilot-instructions.md"), join(".claude", "skills"), join(".cursor", "commands"), join(".gemini", "commands")]) {
      expect({ path, inEngine: existsSync(join(engineDir, path)) }).toEqual({ path, inEngine: false });
      expect({ path, atRoot: existsSync(join(root, path)) }).toEqual({ path, atRoot: true });
    }
  });

  it("scans the workspace's memory", () => {
    const scan = run("memory-scan");
    expect(scan.workspaces).toHaveLength(1);
  }, 90_000);

  it("plans a night with a heavy job wrapped in the engine's built command", async () => {
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "jest" } }), "utf-8");
    await mkdir(join(root, "assistant", "night-shift"), { recursive: true });
    await writeFile(join(root, "assistant", "night-shift", "standing.yaml"), "jobs:\n  - id: tests\n    command: [npm, test]\n    cwd: .\n", "utf-8");
    const night = run("night-shift-run", { dryRun: true });
    expect(night.dryRun).toBe(true);
    const tests = night.jobs.find((job: { jobId: string }) => job.jobId === "free-tests");
    expect(tests.detail).toContain(`node ${join(engineDir, "mcp-server", "dist", "cli.js")} heavy-run`);
  }, 90_000);

  it("finds the install as its root when the engine's own built command runs it", () => {
    if (!hasBuiltCommand()) {
      // A fresh checkout has no build; the step needs the engine's built command and is skipped.
      console.warn("skipped: no build in the tree under test, so the engine folder carries no built command");
      return;
    }
    const result = spawnSync("node", [join(engineDir, "mcp-server", "dist", "cli.js"), "where", JSON.stringify({ project: "garden" })], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: environment(),
      timeout: 90_000,
    });
    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
    expect(JSON.parse(result.stdout).dir).toBe(join(root, "workspaces", "main", "projects", "garden"));
  }, 90_000);

  it("leaves the engine folder with the same files and content", () => {
    expect(fingerprint(engineDir)).toEqual(before);
  });
});

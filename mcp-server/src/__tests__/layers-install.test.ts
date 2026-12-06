import { appendFileSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { git } from "./helpers/benchmark-fixture";
import { FULL, writeSpec } from "./helpers/benchmark-records";
import { hasBuiltCommand } from "./helpers/built-command";
import { fingerprint, makeInstallFixture, mcpRoot, treeRoot, type InstallFixture } from "./helpers/install-fixture";

/**
 * An install whose engine folder is read only learns and changes its skills and conventions in its
 * workspaces (specs/instance-layers.md SC-001), and a single-root instance keeps reading what it
 * learned before (SC-002). Each step runs through the command's own CLI entry, and the engine folder
 * holds the same files with the same content at the end.
 *
 * The remaining kinds (personas, design systems, eval rows, benchmark data, the launch registry) and
 * the layers listing join it as steps of the same install.
 */

let fixture: InstallFixture;
let root: string;
let engineDir: string;
let before: string[];

const run = (command: string, input: unknown = {}) => fixture.run(command, input);
const enginePlaybook = (name: string) => join("domains", "it", "playbooks", name, "SKILL.md");
const proposal = (fields: Record<string, unknown>) => ({
  evidence: [{ kind: "operator-correction", ref: "session:layers#1" }],
  confidence: 0.9,
  layer: "product",
  ...fields,
});

beforeAll(async () => {
  fixture = await makeInstallFixture("layers-install-", [{ name: "work" }, { name: "life", boundary: "may-sync" }]);
  ({ root, engineDir } = fixture);
  // A checkout with no build has no built command to carry; a stale one is named by the way in.
  if (hasBuiltCommand()) await fixture.addBuiltCommand();
  before = fingerprint(engineDir);
});
afterAll(async () => {
  await fixture.cleanup();
});

describe("an install with its engine in a folder of its own and two workspaces", () => {
  it("approves a convention into the project's workspace, and the gate reads it", async () => {
    run("init", { name: "garden", vision: "Grow things.", stack: "soil", workspace: "life" });
    const applied = run("apply-proposal", {
      proposal: proposal({ type: "convention-rule", target: "domains/it/conventions.md", change: "Never name a flag `v2_onboarding`.", dedupKey: "conv:no-v2" }),
      approved: true,
      date: "2026-11-16",
      project: "garden",
    });
    expect(applied).toEqual({ written: [join(root, "workspaces", "life", "conventions.md")], workspace: "life", reason: "project" });

    await writeFile(join(root, "flags.ts"), "export const v2_onboarding = true;\n", "utf-8");
    const gate = run("quality-gate", { project: "garden", files: ["flags.ts"] });
    expect(gate.findings.map((finding: { token: string }) => finding.token)).toContain("v2_onboarding");
  }, 240_000);

  it("creates a skill in the default workspace", () => {
    const created = run("apply-proposal", {
      proposal: proposal({
        type: "skill-create",
        target: enginePlaybook("garden-plan"),
        change: "# Garden plan\n\nPlan the beds.\n",
        description: "Plan the garden beds for spring",
        dedupKey: "skill:garden-plan",
      }),
      approved: true,
      date: "2026-11-16",
    });
    expect(created).toMatchObject({ workspace: "work", reason: "default-unscoped" });
    expect(created.written[0]).toBe(join(root, "workspaces", "work", "skills", "garden-plan", "SKILL.md"));
  }, 90_000);

  it("patches an engine skill through a workspace copy", async () => {
    const patched = run("apply-proposal", {
      proposal: proposal({ type: "skill-patch", target: enginePlaybook("digest"), change: "Name the install's own projects first.", dedupKey: "skill:digest" }),
      approved: true,
      date: "2026-11-16",
    });
    const copy = join(root, "workspaces", "work", "skills", "digest", "SKILL.md");
    expect(patched.written[0]).toBe(copy);
    const text = await readFile(copy, "utf-8");
    expect(text).toContain("Name the install's own projects first.");
    expect(text).toMatch(/\nengine-fingerprint: [0-9a-f]{12}\n/);
  }, 90_000);

  it("retires another engine skill with a marker in a workspace", () => {
    const retired = run("retire", { target: enginePlaybook("catchup"), date: "2026-11-16", approved: true, reason: "replaced by the digest" });
    expect(retired).toEqual({ marker: join(root, "workspaces", "work", "skills", "catchup", "RETIRED.yaml"), workspace: "work" });
  }, 90_000);

  it("changes a tier on a workspace copy behind a green delta", async () => {
    const rows = readdirSync(join(engineDir, "domains", "it", "evals", "rows")).map((file) => file.replace(/\.yaml$/, ""));
    await writeFile(join(root, "delta.json"), JSON.stringify({ regressions: [], rowsRun: rows, baselineId: "b1" }), "utf-8");
    const changed = run("set-model-tier", { skill: "standup", tier: "standard", delta: "delta.json", approved: true });
    expect(changed).toMatchObject({ from: "light", to: "standard", playbook: join(root, "workspaces", "work", "skills", "standup", "SKILL.md") });
  }, 90_000);

  it("rebuilds the instance's map and regenerates the wrappers, each skill found where it now lives", async () => {
    const map = run("skills-map");
    expect(map.map).toBe(join(root, "assistant", "skills-map.md"));
    const byName = new Map(map.entries.map((entry: { name: string }) => [entry.name, entry]));
    expect(byName.get("garden-plan")).toMatchObject({ layer: "work" });
    expect(byName.get("digest")).toMatchObject({ layer: "work", replaces: ["engine"] });
    expect(byName.get("standup")).toMatchObject({ layer: "work", modelTier: "standard", tierDeclared: true });
    expect(byName.has("catchup")).toBe(false);
    expect(await readFile(map.map, "utf-8")).toContain("- **catchup** retired by work on 2026-11-16: replaced by the digest");

    const wrappers = run("sync-wrappers");
    expect(wrappers.clashes).toBeUndefined();
    const source = async (name: string) => (await readFile(join(root, ".claude", "skills", name, "SKILL.md"), "utf-8")).match(/^source: (.*)$/m)?.[1];
    expect(await source("garden-plan")).toBe("workspaces/work/skills/garden-plan/SKILL.md");
    expect(await source("digest")).toBe("workspaces/work/skills/digest/SKILL.md");
    expect(await source("standup")).toBe("workspaces/work/skills/standup/SKILL.md");
    expect(await source("validate")).toMatch(/^engine\/[^/]+\/domains\/it\/playbooks\/validate\/SKILL\.md$/);
    for (const name of ["garden-plan", "digest", "standup", "validate"]) {
      expect(existsSync(join(root, (await source(name)) as string))).toBe(true);
    }
    expect(existsSync(join(root, ".claude", "skills", "catchup"))).toBe(false);
    expect(existsSync(join(root, ".gemini", "commands", "catchup.toml"))).toBe(false);
  }, 180_000);

  it("reports a skill of the same name made by hand in the second workspace as a clash", async () => {
    await mkdir(join(root, "workspaces", "life", "skills", "garden-plan"), { recursive: true });
    await writeFile(join(root, "workspaces", "life", "skills", "garden-plan", "SKILL.md"), "---\nname: garden-plan\ndescription: By hand\n---\n# By hand\n", "utf-8");
    const wrappers = run("sync-wrappers");
    expect(wrappers.clashes).toEqual([{ name: "garden-plan", workspaces: ["work", "life"], winner: "life" }]);

    const refused = fixture.runRaw("apply-proposal", {
      proposal: proposal({ type: "skill-create", target: enginePlaybook("garden-plan"), change: "# Again\n", description: "Again", dedupKey: "skill:garden-plan-2" }),
      approved: true,
      date: "2026-11-16",
      workspace: "life",
    });
    expect(refused.status).toBe(1);
    expect(JSON.parse(refused.stderr).error).toContain("replace:true");
  }, 180_000);

  it("settles the clash with the command, and the wrapper sync then reports it as settled with its winner", async () => {
    const refusedWithoutApproval = fixture.runRaw("settle-clash", { kind: "skills", name: "garden-plan", winner: "work" });
    expect(refusedWithoutApproval.status).toBe(1);
    const settled = run("settle-clash", { kind: "skills", name: "garden-plan", winner: "work", approved: true });
    expect(settled.clash).toEqual({ name: "garden-plan", workspaces: ["work", "life"], winner: "work", settled: true });
    expect(JSON.parse(readFileSync(join(root, "config.json"), "utf-8")).settledClashes).toEqual([{ kind: "skills", name: "garden-plan", winner: "work" }]);
    expect(run("sync-wrappers").clashes).toEqual([{ name: "garden-plan", workspaces: ["work", "life"], winner: "work", settled: true }]);
  }, 180_000);

  it("applies a setting of the root's file, with the engine folder holding no settings file of the install", async () => {
    await writeFile(join(root, "config.json"), `${JSON.stringify({ settledClashes: JSON.parse(readFileSync(join(root, "config.json"), "utf-8")).settledClashes, nightShiftDir: "records" })}\n`, "utf-8");
    expect(existsSync(join(engineDir, "mcp-server", "config.json"))).toBe(false);
    expect(existsSync(join(engineDir, "config.json"))).toBe(false);
  });

  it("generates host settings naming hook commands that exist inside the engine folder, and regenerating leaves the local settings alone", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    const local = '{"permissions":{"allow":["Read(/mine/**)"]}}\n';
    await writeFile(join(root, ".claude", "settings.local.json"), local, "utf-8");
    const generated = run("gen-init-files");
    expect(generated.hostSettings).toEqual({ file: join(root, ".claude", "settings.json"), written: true });
    const settings = JSON.parse(readFileSync(join(root, ".claude", "settings.json"), "utf-8"));
    const commands: string[] = [settings.statusLine.command, ...Object.values<{ hooks: { command: string }[] }[]>(settings.hooks).flatMap((groups) => groups.flatMap((group) => group.hooks.map((hook) => hook.command)))];
    expect(commands.length).toBeGreaterThan(8);
    for (const command of commands) {
      const script = /"\$\{CLAUDE_PROJECT_DIR:-\.\}\/([^"]+)"/.exec(command)?.[1] as string;
      expect(script).toMatch(/^engine\/[^/]+\/\.claude\/hooks\/[a-z-]+\.sh$/);
      expect(existsSync(join(root, script))).toBe(true);
    }
    const again = run("gen-init-files");
    expect(again.hostSettings).toEqual({ file: join(root, ".claude", "settings.json"), written: false });
    expect(readFileSync(join(root, ".claude", "settings.local.json"), "utf-8")).toBe(local);
  }, 90_000);

  it("prints the root's memory titles from the session start hook run from the engine folder", async () => {
    await writeFile(join(root, "workspaces", "work", "memory", "MEMORY.md"), "# Memory index\n\n- [Short answers](feedback_short_answers.md) - keep replies short\n", "utf-8");
    const output = spawnSync("bash", [join(engineDir, ".claude", "hooks", "load-memory.sh")], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...fixture.environment(), CLAUDE_PROJECT_DIR: root },
      timeout: 90_000,
    });
    expect(output.status).toBe(0);
    expect(output.stdout).toContain("workspace work");
    expect(output.stdout).toContain("Short answers");
  }, 90_000);

  (hasBuiltCommand() ? it : it.skip)("writes a night started through the launcher under the root, not the engine", () => {
    const launched = spawnSync("bash", [join(engineDir, "scripts", "night-shift.sh")], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...fixture.environment(), AI_NIGHT_CLOCK: "2026-11-17T01:00:00" },
      timeout: 120_000,
    });
    expect(launched.status).toBe(0);
    expect(readFileSync(join(root, "records", "nights", "runner-launch.log"), "utf-8")).toContain("2026-11-17");
    expect(readdirSync(join(root, "records", "nights"))).toContain("2026-11-17");
  }, 150_000);

  it("finds a design system placed in a workspace through the adherence check of a project that declares it", async () => {
    appendFileSync(join(root, "workspaces", "life", "projects", "garden", "project.md"), "\nDesign system: acme\n");
    const dir = join(root, "workspaces", "life", "design-systems", "acme");
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, "tokens.json"),
      JSON.stringify({
        source: { path: "x.css", hash: "aaaaaaaaaaaa", takenOn: "2026-11-17" },
        designSystem: { name: "acme", version: "0.1.0" },
        tokens: [{ name: "--primary-50", raw: "#123456", resolved: "#123456", scope: "root" }],
      }),
      "utf-8",
    );
    await writeFile(join(root, "card.css"), ".card { color: #123456; }\n", "utf-8");
    const gate = run("quality-gate", { project: "garden", files: ["card.css"] });
    expect(gate.designSystem).toBe("acme");
    expect(gate.findings.some((finding: { file: string }) => finding.file === "card.css")).toBe(true);
  }, 90_000);

  it("runs a row written into the workspace's evals folder beside the engine's rows, and eval-mine names that folder", async () => {
    const rows = join(root, "workspaces", "work", "evals", "rows");
    await mkdir(rows, { recursive: true });
    await writeFile(
      join(rows, "own-row.yaml"),
      "id: own-row\nsurface: cli-command\ndescription: A row of the install.\ninput:\n  command: activity\n  project: garden\nproperties:\n  - kind: contains\n    text: basis\n",
      "utf-8",
    );
    const all = run("eval-run", {});
    expect(all.rows.map((row: { rowId: string }) => row.rowId)).toContain("own-row");
    expect(all.totals.rows).toBe(readdirSync(join(engineDir, "domains", "it", "evals", "rows")).length + 1);
    expect(all.invalidRows).toEqual([]);
    expect(run("eval-mine", {}).adoption).toContain("workspaces/work/evals/rows");

    await writeFile(join(rows, "reused-id.yaml"), readFileSync(join(rows, "own-row.yaml"), "utf-8").replace("own-row", "digest-activity-basis"), "utf-8");
    expect(run("eval-run", {}).invalidRows.join(" ")).toContain("already used by");
    await rm(join(rows, "reused-id.yaml"));
  }, 120_000);

  it("plans a round from a task in a workspace into that workspace, with no model call", async () => {
    git(root, ["init", "-q", "-b", "main"]);
    git(root, ["commit", "-q", "--allow-empty", "-m", "base"]);
    const tasks = join(root, "workspaces", "life", "benchmarks", "tasks");
    await mkdir(tasks, { recursive: true });
    await writeFile(
      join(tasks, "demo-task.yaml"),
      "id: demo-task\nkind: question\ndescription: Finds a thing\ninstruction: Where is it?\nsources:\n  - { repo: harness, commit: head, at: . }\ntags: [smoke]\ngrader:\n  properties:\n    - { kind: contains, text: thing }\n",
      "utf-8",
    );
    const planned = run("benchmark-run", { tasks: ["demo-task"], configs: ["full"], repeats: 1 });
    expect(existsSync(join(root, "workspaces", "life", "benchmarks", "plans", `${planned.plan.planId}.json`))).toBe(true);
    expect(existsSync(join(root, "workspaces", "work", "benchmarks"))).toBe(false);
    expect(planned.note).toContain("No agent was started");
    expect(existsSync(join(root, "assistant", "benchmarks", "runs"))).toBe(false);
  }, 120_000);

  it("lists every kind with the workspace items replacing or adding to the engine's", async () => {
    await mkdir(join(root, "workspaces", "work", "personas"), { recursive: true });
    await writeFile(join(root, "workspaces", "work", "personas", "architect.md"), "# Architect of the install\n", "utf-8");
    await mkdir(join(root, "workspaces", "life", "personas"), { recursive: true });
    await writeFile(join(root, "workspaces", "life", "personas", "gardener.md"), "# Gardener\n", "utf-8");
    const report = run("layers", {});
    const of = (kind: string) => report.layered.find((entry: { kind: string }) => entry.kind === kind);
    expect(of("skills").replaced).toEqual(expect.arrayContaining([{ name: "digest", layer: "work", replaces: ["engine"] }]));
    expect(of("personas").replaced).toEqual([{ name: "architect", layer: "work", replaces: ["engine"] }]);
    expect(of("personas").layers.map((layer: { name: string; count: number }) => layer.name)).toEqual(["engine", "work", "life"]);
    expect(of("eval-rows").layers.find((layer: { name: string }) => layer.name === "work").count).toBe(1);
    expect(of("design-systems").layers.find((layer: { name: string }) => layer.name === "life").count).toBe(1);
    expect(of("conventions").layers.find((layer: { name: string }) => layer.name === "life").count).toBe(1);
    expect(of("skills").writeTarget).toEqual({ path: "workspaces/work/skills", workspace: "work", reason: "default-unscoped" });
    const dataKinds = report.data.map((entry: { kind: string }) => entry.kind);
    expect(dataKinds).toEqual(expect.arrayContaining(["benchmark-tasks", "benchmark-plans", "benchmark-configs", "run-records", "task-checks", "launch-registry", "settings", "host-settings"]));
    expect(report.data.find((entry: { kind: string }) => entry.kind === "benchmark-tasks").places.find((place: { workspace?: string }) => place.workspace === "life").count).toBe(1);
  }, 90_000);

  it("leaves the engine folder with the same files and content", () => {
    expect(fingerprint(engineDir)).toEqual(before);
  });
});

describe("a single-root instance with conventions learned into the root's file", () => {
  const tsxLoader = pathToFileURL(join(mcpRoot, "node_modules", "tsx", "dist", "loader.mjs")).href;
  let single: string;

  const runSingle = (command: string, input: unknown) => {
    const result = spawnSync("node", ["--import", tsxLoader, join(mcpRoot, "src", "cli.ts"), command, JSON.stringify(input)], {
      cwd: tmpdir(),
      encoding: "utf-8",
      env: { ...fixture.environment(), DUNCAN_ROOT: single },
      timeout: 90_000,
    });
    expect({ command, status: result.status, stderr: result.stderr }).toEqual({ command, status: 0, stderr: "" });
    return JSON.parse(result.stdout);
  };

  beforeAll(async () => {
    single = await mkdtemp(join(tmpdir(), "layers-single-root-"));
    // The engine at the root, as in today's layout: the root holds mcp-server and the learned sections.
    await mkdir(join(single, "mcp-server"), { recursive: true });
    await mkdir(join(single, "domains", "it"), { recursive: true });
    await writeFile(
      join(single, "domains", "it", "conventions.md"),
      "# Conventions\n\n## Learned Conventions\n\n- Never call `legacy_fetch` directly. <!-- source: self-improving-loop; added: 2026-01-10; dedup-key: conv:no-legacy-fetch -->\n",
      "utf-8",
    );
    await mkdir(join(single, "workspaces", "main", "projects", "shop"), { recursive: true });
    await writeFile(join(single, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n", "utf-8");
    await writeFile(join(single, "workspaces", "main", "projects", "shop", "project.md"), "# shop\n", "utf-8");
    await writeFile(join(single, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n", "utf-8");
    await writeFile(join(single, "fetch.ts"), "legacy_fetch();\n", "utf-8");
  });
  afterAll(async () => {
    await rm(single, { recursive: true, force: true });
  });

  it("still reads the learned sections as part of the base, in the gate and the stale scan", () => {
    const gate = runSingle("quality-gate", { project: "shop", files: ["fetch.ts"] });
    expect(gate.findings.map((finding: { token: string }) => finding.token)).toContain("legacy_fetch");
    const stale = runSingle("scan-stale", { date: "2026-11-16" });
    expect(stale.candidates.map((candidate: { path: string }) => candidate.path)).toEqual(["domains/it/conventions.md#conv:no-legacy-fetch"]);
  }, 180_000);

  describe("with data in the old locations", () => {
    it("still reads a design system, benchmark tasks, a plan, run records and a launch registry, and lists each as waiting", async () => {
      await cp(join(treeRoot, "engine-manifest.yaml"), join(single, "engine-manifest.yaml"));
      await cp(join(treeRoot, "domains", "it", "benchmarks", "pillars.yaml"), join(single, "domains", "it", "benchmarks", "pillars.yaml"));
      await cp(join(treeRoot, "domains", "it", "benchmarks", "configs"), join(single, "domains", "it", "benchmarks", "configs"), { recursive: true });
      const benchmarks = join(single, "domains", "it", "benchmarks");
      await mkdir(join(benchmarks, "tasks"), { recursive: true });
      await writeFile(
        join(benchmarks, "tasks", "old-task.yaml"),
        "id: old-task\nkind: question\ndescription: Finds a thing\ninstruction: Where is it?\nsources:\n  - { repo: harness, commit: head, at: . }\ntags: [smoke]\ngrader:\n  properties:\n    - { kind: contains, text: thing }\n",
        "utf-8",
      );
      git(single, ["init", "-q", "-b", "main"]);
      git(single, ["commit", "-q", "--allow-empty", "-m", "base"]);

      // The design system, declared by the project and found in the old folder.
      const system = join(single, "domains", "it", "design-systems", "acme");
      await mkdir(system, { recursive: true });
      await writeFile(
        join(system, "tokens.json"),
        JSON.stringify({ source: { path: "x.css", hash: "aaaaaaaaaaaa", takenOn: "2026-11-17" }, designSystem: { name: "acme" }, tokens: [{ name: "--primary-50", raw: "#123456", resolved: "#123456", scope: "root" }] }),
        "utf-8",
      );
      appendFileSync(join(single, "workspaces", "main", "projects", "shop", "project.md"), "\nDesign system: acme\n");
      await writeFile(join(single, "card.css"), ".card { color: #123456; }\n", "utf-8");
      expect(runSingle("quality-gate", { project: "shop", files: ["card.css"] }).designSystem).toBe("acme");

      // The task, planned into the default workspace; the plan and the records in the old folder are reported.
      const planned = runSingle("benchmark-run", { tasks: ["old-task"], configs: ["full"], repeats: 1 });
      expect(existsSync(join(single, "workspaces", "main", "benchmarks", "plans", `${planned.plan.planId}.json`))).toBe(true);
      await mkdir(join(benchmarks, "plans"), { recursive: true });
      await writeFile(join(benchmarks, "plans", "round-20261001T090000-aaaaaa.json"), JSON.stringify({ createdAt: "2026-10-01T09:00:00.000Z" }), "utf-8");
      await writeSpec(benchmarks, { roundId: "round-20261001T090000-aaaaaa", configuration: FULL, task: "old-task", repeat: 1, pass: true, tokens: 100 });
      const report = runSingle("benchmark-report", { format: "json", round: "round-20261001T090000-aaaaaa" });
      expect(report.configurations[0].runs).toBe(1);

      // The launch registry in the old file.
      await mkdir(join(single, "domains", "it", ".personal"), { recursive: true });
      await writeFile(join(single, "domains", "it", ".personal", "launch-registry.yaml"), "shop:\n  command: npm start\n  cwd: codebases/shop\n  port: 4200\n", "utf-8");
      expect(runSingle("launch-ui", { alias: "shop" }).alias).toBe("shop");

      const listed = runSingle("layers", {});
      const waiting = (kind: string): string[] => [...listed.layered, ...listed.data].find((entry: { kind: string }) => entry.kind === kind).waiting.items;
      expect(waiting("design-systems")).toEqual(["domains/it/design-systems/acme"]);
      expect(waiting("benchmark-tasks")).toEqual(["domains/it/benchmarks/tasks/old-task.yaml"]);
      expect(waiting("benchmark-plans")).toEqual(["domains/it/benchmarks/plans/round-20261001T090000-aaaaaa.json"]);
      expect(waiting("run-records")).toEqual(["domains/it/benchmarks/runs/round-20261001T090000-aaaaaa"]);
      expect(waiting("launch-registry")).toEqual(["domains/it/.personal/launch-registry.yaml"]);
    }, 240_000);
  });
});

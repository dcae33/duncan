import { existsSync, readFileSync, readdirSync, symlinkSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildRunDirectory, ensureHarnessBuild } from "../benchmark/run-dir";
import { parsePillars, type PillarId } from "../benchmark/pillars";
import type { TaskSource } from "../benchmark/schema";
import { FIXTURE_PILLARS, configurationOf, git, makeBenchmarkFixture, type BenchmarkFixture } from "./helpers/benchmark-fixture";
import { stringify } from "yaml";

let fx: BenchmarkFixture;
let counter = 0;

beforeEach(async () => {
  fx = await makeBenchmarkFixture();
});
afterEach(async () => {
  await fx.cleanup();
});

const sources = (): TaskSource[] => [
  { repo: "harness", commit: fx.harnessCommit, at: "." },
  { repo: "shop", commit: fx.shopCommit, at: "codebases/shop" },
];

async function build(off: PillarId[], withBuild: boolean) {
  counter += 1;
  return buildRunDirectory({
    runsRoot: fx.runsRoot,
    roundId: "round-1",
    runId: `run-${counter}`,
    sources: sources(),
    repositoryFor: fx.repositoryFor,
    configuration: configurationOf("cfg", off),
    pillars: FIXTURE_PILLARS,
    ...(withBuild ? { harnessDist: { [fx.harnessCommit]: await ensureHarnessBuild(fx.harnessDir, fx.harnessCommit, fx.runsRoot) } } : {}),
  });
}

function files(dir: string, base = ""): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((entry) => {
    const relative = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.name === ".git") return [];
    return entry.isDirectory() ? files(dir, relative) : [relative];
  });
}

const commitHarness = (): void => {
  git(fx.harnessDir, ["add", "-A", "-f", "."]);
  git(fx.harnessDir, ["commit", "-q", "-m", "changed"]);
  fx.harnessCommit = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
};

const read = (runDir: string, path: string): string => readFileSync(join(runDir, path), "utf-8");

describe("stripLines", () => {
  it("removes the model-tier line only when model-routing is off, and changes no other file", async () => {
    const full = await build([], false);
    const routed = await build(["model-routing"], false);

    expect(read(full.runDir, "domains/it/playbooks/report/SKILL.md")).toContain("model-tier: light");
    expect(read(routed.runDir, "domains/it/playbooks/report/SKILL.md")).toBe("---\nname: report\n---\nreport\n");
    expect(read(routed.runDir, "domains/it/playbooks/steward/SKILL.md")).not.toContain("model-tier");

    // settings.json names the run directory in its permission rules, so it differs by construction.
    const edited = ["domains/it/playbooks/report/SKILL.md", "domains/it/playbooks/steward/SKILL.md", ".claude/settings.json"];
    expect(files(routed.runDir)).toEqual(files(full.runDir));
    for (const path of files(full.runDir).filter((entry) => !edited.includes(entry))) {
      expect(read(routed.runDir, path)).toBe(read(full.runDir, path));
    }
  });

  it("removes the line from the plain copy of a linked .claude as well", async () => {
    await rename(join(fx.harnessDir, ".claude"), join(fx.harnessDir, "shared"));
    symlinkSync("shared", join(fx.harnessDir, ".claude"));
    await rm(join(fx.harnessDir, "shared", "skills"), { recursive: true, force: true });
    symlinkSync("../domains/it/playbooks", join(fx.harnessDir, "shared", "skills"));
    commitHarness();
    const routed = await build(["model-routing"], false);
    expect(read(routed.runDir, ".claude/skills/report/SKILL.md")).toBe("---\nname: report\n---\nreport\n");
  });

  it("matches whole lines only", async () => {
    await writeFile(join(fx.harnessDir, "domains/it/playbooks/report/SKILL.md"), "---\nmodel-tier: light\n---\nprose about model-tier: light\n");
    git(fx.harnessDir, ["add", "-A"]);
    git(fx.harnessDir, ["commit", "-q", "-m", "prose"]);
    fx.harnessCommit = git(fx.harnessDir, ["rev-parse", "HEAD"]).trim();
    const routed = await build(["model-routing"], false);
    expect(read(routed.runDir, "domains/it/playbooks/report/SKILL.md")).toBe("---\n---\nprose about model-tier: light\n");
  });

  it("is refused in pillars.yaml for a pattern that is not a regular expression", () => {
    const text = (pattern: string): string =>
      stringify({
        pillars: Object.fromEntries(
          Object.entries(FIXTURE_PILLARS).map(([id, pillar]) => [id, id === "model-routing" ? { ...pillar, stripLines: [{ paths: ["a"], pattern }] } : pillar]),
        ),
      });
    expect(parsePillars(text("model-tier:.*"), "pillars.yaml").problems).toEqual([]);
    expect(parsePillars(text("("), "pillars.yaml").problems[0]).toContain("must be a valid regular expression");
  });
});

describe("the regenerated skills map", () => {
  it("is rebuilt in the run directory with the run's CLI when model-routing is off, and says frontier", async () => {
    const routed = await build(["model-routing"], true);
    expect(read(routed.runDir, "domains/it/playbooks/SKILLS.md")).toBe("report: frontier (default)\nsteward: frontier (default)\n");
    expect(git(routed.runDir, ["status", "--porcelain"]).trim()).toBe("");
  });

  it("is rebuilt without the benchmark playbook in every configuration, so configurations stay comparable", async () => {
    const full = await build([], true);
    expect(read(full.runDir, "domains/it/playbooks/SKILLS.md")).toBe("report: light\nsteward: standard\n");
  });

  it("is rebuilt where the source's own map still names the benchmark playbook", async () => {
    await writeFile(join(fx.harnessDir, "domains/it/playbooks/SKILLS.md"), "benchmark: light\nreport: light\nsteward: standard\n");
    commitHarness();
    const full = await build([], true);
    expect(read(full.runDir, "domains/it/playbooks/SKILLS.md")).toBe("report: light\nsteward: standard\n");
  });

  it("is not rebuilt when the playbooks pillar removed the playbooks", async () => {
    const bare = await build(["playbooks"], true);
    expect(existsSync(join(bare.runDir, "domains/it/playbooks"))).toBe(false);
  });
});

describe("the linked harness dependencies", () => {
  it("resolves the run's node_modules to the source repository's and keeps the link out of the baseline", async () => {
    await mkdir(join(fx.harnessDir, "mcp-server", "node_modules", "dependency"), { recursive: true });
    await writeFile(join(fx.harnessDir, "mcp-server", "node_modules", "dependency", "index.js"), "module.exports = 1;\n");
    const run = await build([], true);
    expect(read(run.runDir, "mcp-server/node_modules/dependency/index.js")).toBe("module.exports = 1;\n");
    expect(git(run.runDir, ["ls-files", "mcp-server/node_modules"]).trim()).toBe("");
    expect(git(run.runDir, ["status", "--porcelain"]).trim()).toBe("");
  });
});

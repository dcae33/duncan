import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { readRecords } from "../../benchmark/records";
import { runRound, type RoundPlan } from "../../benchmark/runner";
import { benchmarkPlaces } from "../../workspaces/benchmark-places";
import { loadInstance } from "../../workspaces/instance";
import { makeArchiveInstall, type ArchiveInstall } from "./archive-fixture";
import { treeRoot } from "./install-fixture";
import { conversingAgent, makeCodebase, notedSessions, writeFiles } from "./comparison-fixture";
import { OUTSIDE_SANDBOX } from "./open-sessions";
import { itInSandbox, sandboxTestRoot } from "./sandbox-fixture";

/**
 * The readme's own way to a comparison, step by step, with its files and commands as they are printed
 * there. The archive is made of this checkout, the agent is a stand-in, and every example is invented.
 */

const readme = readFileSync(join(treeRoot, "domains", "it", "benchmarks", "README.md"), "utf-8");
const page = readme.slice(readme.indexOf("## A comparison from the start"), readme.indexOf("\n## Pillars"));

/** The files the page shows, by the path in front of each. */
export const shownFiles = Object.fromEntries([...page.matchAll(/^`([\w/.-]+\.yaml)`[^\n]*\n\n```yaml\n([\s\S]*?)```/gm)].map(([, path, text]) => [path, text]));
export const shownCommands = [...page.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap(([, text]) => text.trim().split("\n"));

export let install: ArchiveInstall;
export let sides: string;
let programs: string;
export let commits: { baseCommit: string; shippedCommit: string };
export let runsRoot: string;

/** A command as the page prints it, in a folder, with the example's places and version made this test's. */
export function follow(command: string, folder: string, values: Record<string, string> = {}): string {
  const told = Object.entries({ "/home/me/comparison": sides, "1.0.0": install.version, ...values }).reduce((text, [name, value]) => text.replaceAll(name, value), command);
  const ran = spawnSync("bash", ["-c", told], { cwd: folder, encoding: "utf-8", env: { ...install.environment(), AI_BENCHMARK_RUNS_DIR: runsRoot }, timeout: 90_000 });
  expect({ told, status: ran.status, stderr: ran.stderr }).toEqual({ told, status: 0, stderr: "" });
  return ran.stdout;
}

export const commandWith = (words: string): string => {
  const found = shownCommands.filter((command) => command.includes(words));
  expect([words, found.length > 0]).toEqual([words, true]);
  return found[0];
};

/** Sets the two sides up as the page says, under roots of the name given. */
export function setUpComparison(name: string): void {
  beforeAll(async () => {
  install = await makeArchiveInstall(`${name}-`);
  const base = sandboxTestRoot(name);
  sides = join(base, "comparison");
  programs = join(base, "programs");
  runsRoot = join(base, "runs");
  const { root, engineDir, version } = install;

  // The side with Duncan: the archive is already unpacked beside, so its folder is copied in the place of the tar line.
  const withDuncan = join(sides, "with-duncan", "common");
  follow(commandWith("with-duncan/common/engine"), tmpdir());
  cpSync(engineDir, join(withDuncan, "engine", version), { recursive: true, verbatimSymlinks: true });
  follow(commandWith("install-init"), withDuncan);
  follow(commandWith("setup"), withDuncan);
  writeFiles(join(withDuncan, "workspaces", "main", "memory"), { "orders.md": "Orders close at 18:00.\n", "MEMORY.md": "- [Orders](orders.md): when orders close\n" });

  follow(commandWith("plain/common"), tmpdir());
  writeFiles(join(sides, "plain", "common"), { "notes.md": "Orders close at 18:00.\n" });

  // The install the comparison is run from, which is no repository.
  install.run("install-init", { name: "main", boundary: "never-leaves" });
  commits = makeCodebase(join(root, "codebases", "shop"));
  const agents: Record<string, string[]> = {
    "with-duncan": conversingAgent(programs, "--asks-duncan=yes"),
    plain: conversingAgent(programs, "--right-after=1"),
  };
  for (const [path, text] of Object.entries(shownFiles)) {
    const value = parse(text.replaceAll("/home/me/comparison", sides).replaceAll("5d6e7f8", commits.baseCommit).replaceAll("9a8b7c6", commits.shippedCommit)) as Record<string, unknown>;
    writeFiles(root, { [path]: stringify(typeof value.name === "string" ? { ...value, agentCommand: agents[value.name] } : value) });
  }
}, 240_000);
  afterAll(() => install.cleanup());
}

export const placesOfInstall = () => benchmarkPlaces(loadInstance(install.root, "it"), install.engineDir);

/** Plan by the page's command, then run the plan with the starter the sandbox's presence allows. */
export async function planAndRun(open: boolean): Promise<string> {
  const { plan } = JSON.parse(follow(commandWith('"compare"'), install.root)) as { plan: RoundPlan };
  const { root, version } = install;
  const home = mkdtempSync(join(sides, "..", "home-"));
  const instance = loadInstance(root, "it");
  await runRound(plan.planId, {
    benchmarksDir: placesOfInstall(),
    harnessDir: root,
    engineVersion: version,
    codebasesDir: join(root, "codebases"),
    runsRoot,
    transcriptRoot: join(home, ".claude", "projects"),
    agentEnvironment: { HOME: home },
    install: { rootDir: root, workspaces: instance.workspaces, ...(open ? OUTSIDE_SANDBOX : {}) },
  });
  return plan.planId;
}

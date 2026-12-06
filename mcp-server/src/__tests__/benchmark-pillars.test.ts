import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BENCHMARKS_HOME, PILLAR_IDS, loadPillars } from "../benchmark/pillars";
import { loadConfigurations } from "../benchmark/schema";
import { globToRegExp } from "../benchmark/run-dir";

const repoRoot = join(__dirname, "..", "..", "..");
const benchmarksDir = join(repoRoot, BENCHMARKS_HOME);

/** Personal or derived locations that exist in an operator's checkout but are not shipped with the product. */
const PERSONAL_PREFIXES = ["domains/it/projects/", "assistant/memory/", "assistant/graph/"];

function listRelative(dir: string, base = ""): string[] {
  return readdirSync(join(dir, base), { withFileTypes: true }).flatMap((entry) => {
    const relative = base === "" ? entry.name : `${base}/${entry.name}`;
    if (entry.name === "node_modules" || entry.name === ".git") return [];
    return entry.isDirectory() ? [`${relative}/`, ...listRelative(dir, relative)] : [relative];
  });
}

describe("the shipped pillars", () => {
  it("defines all six pillars and loads clean", async () => {
    const load = await loadPillars(benchmarksDir);
    expect(load.problems).toEqual([]);
    expect(Object.keys(load.pillars ?? {}).sort()).toEqual([...PILLAR_IDS].sort());
  });

  it("names only hooks that exist in .claude/hooks/", async () => {
    const { pillars } = await loadPillars(benchmarksDir);
    for (const pillar of Object.values(pillars!)) {
      for (const hook of pillar.hooks) expect(existsSync(join(repoRoot, ".claude", "hooks", hook))).toBe(true);
    }
  });

  it("points every shipped path at something in the repository", async () => {
    const { pillars } = await loadPillars(benchmarksDir);
    const entries = listRelative(repoRoot);
    for (const [id, pillar] of Object.entries(pillars!)) {
      for (const path of pillar.paths) {
        if (PERSONAL_PREFIXES.some((prefix) => path.startsWith(prefix))) continue;
        const matcher = globToRegExp(path);
        expect({ id, path, matched: entries.some((entry) => matcher.test(entry)) }).toEqual({ id, path, matched: true });
      }
    }
  });

  it("ships a full configuration that switches nothing off", async () => {
    const load = await loadConfigurations(benchmarksDir);
    expect(load.problems).toEqual([]);
    expect(load.items.map((item) => [item.name, item.off])).toContainEqual(["full", []]);
  });
});

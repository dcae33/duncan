import { readFile, writeFile, rename, readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * doc-stats-generator — derive the repo's inventory numbers from source of truth
 * and inject them into the feature map, so the headline counts can never silently
 * drift from reality (the failure that left repo-mental-map.md claiming 7 CLI
 * commands / 11 skills when the truth was far higher).
 *
 * The counters are pure (a number from a source string or a directory listing) so
 * a change in source shape is caught by a failing unit test. The IO layer takes an
 * explicit rootDir — this module never imports config, keeping it import.meta-free
 * and unit-testable without mocks.
 */

export interface RepoStats {
  version: string;
  cliCommands: number;
  mcpTools: number;
  skills: number;
  personas: number;
  tests: number;
}

/** CLI commands = keys in the cli.ts handlers dispatch map ("name": cmdX). */
export function countCliCommands(cliSource: string): number {
  return (cliSource.match(/^\s*"[a-z][\w-]*":\s*cmd\w+/gm) ?? []).length;
}

/** MCP tools = register*Tool call sites in index.ts (calls start the line; imports don't). */
export function countMcpTools(indexSource: string): number {
  return (indexSource.match(/^register\w+Tool\s*\(/gm) ?? []).length;
}

/** Skills = playbook subdirectories (entries without a file extension; the SKILLS.md index is excluded). */
export function countSkills(playbookEntries: string[]): number {
  return playbookEntries.filter((entry) => !entry.includes(".")).length;
}

/** Personas = persona markdown files, excluding the README. */
export function countPersonas(personaEntries: string[]): number {
  return personaEntries.filter((entry) => entry.endsWith(".md") && entry !== "README.md").length;
}

/** Tests = it()/test() call sites (incl. .each/.only/.skip) across the test files. */
export function countTestCases(testFileContents: string[]): number {
  return testFileContents.reduce(
    (total, content) => total + (content.match(/^\s*(it|test)(\.\w+)?\s*\(/gm) ?? []).length,
    0,
  );
}

export interface StatsInputs {
  cliSource: string;
  indexSource: string;
  playbookEntries: string[];
  personaEntries: string[];
  testFileContents: string[];
  version: string;
}

/** Assemble the stats object from already-loaded inputs (pure). */
export function computeStats(inputs: StatsInputs): RepoStats {
  return {
    version: inputs.version,
    cliCommands: countCliCommands(inputs.cliSource),
    mcpTools: countMcpTools(inputs.indexSource),
    skills: countSkills(inputs.playbookEntries),
    personas: countPersonas(inputs.personaEntries),
    tests: countTestCases(inputs.testFileContents),
  };
}

const STATS_BLOCK =
  /(<script id="stats-data" type="application\/json">)[\s\S]*?(<\/script>)/;

/**
 * Replace only the contents of the feature map's marked inline stats block with
 * the given stats as JSON, leaving the surrounding markup untouched. Pure and
 * idempotent: identical stats produce identical output. Returns the html
 * unchanged when the block is absent.
 */
export function injectStatsIntoHtml(html: string, stats: RepoStats): string {
  if (!STATS_BLOCK.test(html)) return html;
  const json = JSON.stringify(stats, null, 2);
  return html.replace(STATS_BLOCK, `$1\n${json}\n$2`);
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, content, "utf-8");
  await rename(tmpPath, filePath);
}

/** Read the canonical sources under rootDir and compute the stats. */
export async function readRepoStats(rootDir: string): Promise<RepoStats> {
  const cliSource = await readFile(join(rootDir, "mcp-server", "src", "cli.ts"), "utf-8");
  const indexSource = await readFile(join(rootDir, "mcp-server", "src", "index.ts"), "utf-8");
  const version = (
    JSON.parse(await readFile(join(rootDir, "mcp-server", "package.json"), "utf-8")) as { version: string }
  ).version;

  const playbookEntries = await readdir(join(rootDir, "domains", "it", "playbooks"));
  const personaEntries = await readdir(join(rootDir, "domains", "it", "personas"));

  const testsDir = join(rootDir, "mcp-server", "src", "__tests__");
  const testFiles = (await readdir(testsDir)).filter((name) => name.endsWith(".test.ts"));
  const testFileContents = await Promise.all(testFiles.map((name) => readFile(join(testsDir, name), "utf-8")));

  return computeStats({ cliSource, indexSource, playbookEntries, personaEntries, testFileContents, version });
}

export interface GenerateResult {
  stats: RepoStats;
  statsPath: string;
  htmlPath: string;
  htmlUpdated: boolean;
}

/**
 * End-to-end: read sources, write docs/feature-map/stats.json, and inject the
 * counts into the feature map's inline block. Deterministic and idempotent.
 */
export async function generateStats(rootDir: string): Promise<GenerateResult> {
  const stats = await readRepoStats(rootDir);

  const statsPath = join(rootDir, "docs", "feature-map", "stats.json");
  await atomicWrite(statsPath, `${JSON.stringify(stats, null, 2)}\n`);

  const htmlPath = join(rootDir, "docs", "feature-map", "duncan.html");
  let htmlUpdated = false;
  try {
    const html = await readFile(htmlPath, "utf-8");
    const injected = injectStatsIntoHtml(html, stats);
    if (injected !== html) {
      await atomicWrite(htmlPath, injected);
      htmlUpdated = true;
    }
  } catch {
    // feature-map HTML absent (e.g. fresh clone) — stats.json is still written
  }

  return { stats, statsPath, htmlPath, htmlUpdated };
}

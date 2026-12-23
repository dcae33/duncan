import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { treeRoot } from "./helpers/install-fixture";

/** What a newcomer is told: the commands exist, the links lead somewhere, and the checks run what the guide says. */

const read = (path: string): string => readFileSync(join(treeRoot, path), "utf-8");
const linksOf = (path: string): string[] => [...read(path).matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map(([, link]) => link);

it.each(["CONTRIBUTING.md", "docs/quick-reference.md"])("every link of %s leads to a file", (path) => {
  const links = linksOf(path);
  expect(links.length).toBeGreaterThan(1);
  expect(links.filter((link) => !existsSync(join(treeRoot, dirname(path), link)))).toEqual([]);
});

it("the quick reference names commands the command line has", () => {
  const commands = new Set([...read("mcp-server/src/cli.ts").matchAll(/^ {4}"([a-z][a-z-]+)": cmd/gm)].map(([, name]) => name));
  const cells = read("docs/quick-reference.md").split("\n").filter((line) => line.startsWith("|")).map((line) => line.split("|"));
  const named = cells.flatMap((row) => [...row[2].matchAll(/`([a-z][a-z-]+)`/g)].map(([, name]) => name));
  const fields = new Set(["project", "run", "all", "command", "cwd"]);
  expect(named.length).toBeGreaterThan(20);
  expect(named.filter((name) => !commands.has(name) && !fields.has(name))).toEqual([]);
});

it("the checks of a pull request run what the guide tells a contributor to run", () => {
  const { jobs } = parse(read(".github/workflows/checks.yml")) as { jobs: { test: { strategy: { matrix: { node: number[] } }; steps: { run?: string; uses?: string }[] } } };
  const runs = jobs.test.steps.map(({ run }) => run ?? "");
  const guide = read("CONTRIBUTING.md");
  for (const command of ["npm ci", "npm run build", "npm test"]) {
    expect(guide).toContain(`\n${command}\n`);
    expect(runs.some((run) => run.startsWith(command))).toBe(true);
  }
  const lowest = (JSON.parse(read("mcp-server/package.json")) as { engines: { node: string } }).engines.node;
  expect(lowest).toBe(`>=${Math.min(...jobs.test.strategy.matrix.node)}`);
  expect(jobs.test.steps.flatMap(({ uses }) => uses ?? []).filter((uses) => !/@[0-9a-f]{40}$/.test(uses))).toEqual([]);
});

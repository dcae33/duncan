import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseStanding } from "../night/schema";

const nightShift = join(__dirname, "..", "..", "..", "assistant", "night-shift");
const readme = (): string => readFileSync(join(nightShift, "README.md"), "utf-8");

/** Everything an operator's own night adds beside what the product ships. */
const PERSONAL = new Set(["queue", "standing.yaml", "skip", "overrides", "nights"]);

describe("the shipped night-shift files", () => {
  it("ships the README and the example standing file, and nothing else the operator did not make", () => {
    const names = readdirSync(nightShift);
    expect(names).toEqual(expect.arrayContaining(["README.md", "standing.example.yaml"]));
    expect(names.filter((name) => !PERSONAL.has(name)).sort()).toEqual(["README.md", "standing.example.yaml"]);
  });

  it("has the README's sections", () => {
    for (const heading of ["## Files", "## A queue entry", "## Standing jobs", "## The gate", "## Installing the night", "## The morning report", "## Skipping, overriding, stopping"]) {
      expect(readme()).toContain(heading);
    }
  });

  it("names every file the night keeps", () => {
    for (const path of ["queue/<id>.yaml", "standing.yaml", "skip/<date>.yaml", "overrides/weekly-<resetsAt>.yaml", "nights/<date>/", "plan.json", "snapshot-before.json", "report.md", "report.json", "runner.log", "runner.pid"]) {
      expect(readme()).toContain(path);
    }
  });

  it("states each gate rule and the install and stop steps", () => {
    for (const phrase of ["`api-key`", "`cutoff`", "`limit-status`", "`near-limit`", "`morning-free`", "`weekly`", "night-shift-install", "schtasks /Create", "night-stop", "night-status", "standing.example.yaml"]) {
      expect(readme()).toContain(phrase);
    }
  });

  it("says the personal files live in the parent repository", () => {
    expect(readme()).toContain("operator's parent repository");
  });

  it("ships an example that validates against the standing-jobs schema, with the test suite through heavy-run, validate and usage-report", () => {
    const parsed = parseStanding(readFileSync(join(nightShift, "standing.example.yaml"), "utf-8"), "standing.example.yaml");
    expect(parsed.problems).toEqual([]);
    const jobs = parsed.item?.jobs ?? [];
    expect(jobs.map((job) => job.id)).toEqual(["tests", "validate", "usage-report"]);
    expect(jobs[0].command.slice(0, 3)).toEqual(["node", "mcp-server/dist/cli.js", "heavy-run"]);
    expect(JSON.parse(jobs[0].command[3])).toEqual({ command: ["npm", "test"], cwd: "mcp-server" });
    expect(jobs[1].command).toContain("validate");
    expect(jobs[2].command).toContain("usage-report");
  });

});

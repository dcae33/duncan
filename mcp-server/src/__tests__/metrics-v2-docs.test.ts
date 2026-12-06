import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The milestone's additions are documented where an agent looks them up: TOOLS.md documents the
 * snapshot usage block, the context and review sections and the review-data-point command, and the
 * reflect playbook offers due data points through the review section and records the answers.
 */

const repo = join(__dirname, "..", "..", "..");
const tools = readFileSync(join(repo, "mcp-server", "TOOLS.md"), "utf-8");
const cli = readFileSync(join(repo, "mcp-server", "src", "cli.ts"), "utf-8");
const reflect = readFileSync(join(repo, "domains", "it", "playbooks", "reflect", "SKILL.md"), "utf-8");

const sectionOf = (text: string, heading: string): string => {
  const start = text.indexOf(heading);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = text.indexOf("\n## ", start + heading.length);
  return text.slice(start, next === -1 ? undefined : next);
};

describe("TOOLS.md", () => {
  it("documents the usage block beside snapshot-metrics", () => {
    const section = sectionOf(tools, "## snapshot-metrics");
    expect(section).toContain("**The usage block**");
    for (const field of ["window", "figures", "totals", "import", "eventsWritten", "durationMs", "missing"]) {
      expect(section).toContain(field);
    }
  });

  it("documents the context and review sections beside usage-report", () => {
    const section = sectionOf(tools, "## usage-report");
    expect(section).toContain("**context**");
    expect(section).toContain("**hours**");
    expect(section).toContain("**review**");
    expect(section).toContain("`context`, `hours`, `review`");
  });

  it("documents review-data-point, registered in help and dispatch", () => {
    const section = sectionOf(tools, "## review-data-point");
    for (const word of ["`name`", "`decision`", "`reason`", "`date`", "keep", "drop", "data-point-reviews.jsonl"]) {
      expect(section).toContain(word);
    }
    expect(cli).toMatch(/^ {2}review-data-point .*requires: name, decision keep\|drop/m);
    expect(cli).toContain('"review-data-point": cmdReviewDataPoint,');
  });
});

describe("the reflect playbook", () => {
  it("offers due data points after the decay scan, through the review section and review-data-point", () => {
    const decay = reflect.indexOf("### 2. Scan for decay");
    const step = reflect.indexOf("### 3. Review data points due");
    expect(decay).toBeGreaterThanOrEqual(0);
    expect(step).toBeGreaterThan(decay);
    const body = reflect.slice(step, reflect.indexOf("### 4.", step));
    expect(body).toContain('"section": "review"');
    expect(body).toContain("review-data-point");
    expect(body).toContain("When nothing is due, say so in one line");
  });
});

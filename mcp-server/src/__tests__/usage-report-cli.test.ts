import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPORT_SECTIONS, parseUsageReportRequest } from "../metrics/report/index";

/**
 * The command's surface: registered in help and dispatch, loaded lazily, every option checked with
 * an error naming it, and documented as on demand and capped. The report itself is covered by the
 * usage-report-* tests.
 */

const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
const handler = cli.slice(
  cli.indexOf("async function cmdUsageReport"),
  cli.indexOf("\n}\n", cli.indexOf("async function cmdUsageReport")),
);

describe("usage-report in the CLI", () => {
  it("appears in help and in dispatch", () => {
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}usage-report .*project, milestone, task, since, until, section, limit.*format json\|text, noImport/m);
    expect(cli).toContain('"usage-report": cmdUsageReport,');
    expect(usage).toMatch(/^ {2}usage-report .*hours \(agent and attended hours per project/m);
  });

  it("accepts the hours section", () => {
    expect(parseUsageReportRequest({ section: "hours" })).toEqual({
      request: { filters: {}, sections: ["hours"], format: "json", noImport: false },
    });
  });

  it("loads its modules lazily and fails naming the option it refuses", () => {
    const head = cli.slice(0, cli.indexOf("function parseArgs"));
    expect(head).not.toMatch(/metrics\/report/);
    expect(handler).toContain('await import("./metrics/report/index.js")');
    expect(handler).toContain("fail(`${parsed.field} ${parsed.reason}`, { field: parsed.field })");
  });

  it("is documented as run on demand, read by an agent only when asked, and capped", () => {
    const tools = readFileSync(join(__dirname, "..", "..", "TOOLS.md"), "utf-8");
    const section = tools.slice(tools.indexOf("## usage-report"), tools.indexOf("# Part 1b"));
    expect(section).toContain("Run on demand by the operator");
    expect(section).toContain("An agent reads a report only when the operator asks for one");
    expect(section).toContain("bounded number of tokens");
    for (const name of REPORT_SECTIONS) expect(section).toContain(`**${name}**`);
  });
});

describe("parseUsageReportRequest", () => {
  it("accepts every option and defaults to json, all sections, with the import", () => {
    expect(parseUsageReportRequest({})).toEqual({ request: { filters: {}, format: "json", noImport: false } });
    expect(
      parseUsageReportRequest({
        project: "p",
        milestone: "m",
        task: "P1.1",
        since: "2026-09-01",
        until: "2026-10-01T00:00:00Z",
        section: "cost",
        limit: 5,
        format: "text",
        noImport: true,
      }),
    ).toEqual({
      request: {
        filters: { project: "p", milestone: "m", task: "P1.1", since: "2026-09-01", until: "2026-10-01T00:00:00Z" },
        sections: ["cost"],
        limit: 5,
        format: "text",
        noImport: true,
      },
    });
  });

  it("reads sinceDays as a window counted back from now, so a standing job's window keeps rolling", () => {
    const parsed = parseUsageReportRequest({ sinceDays: 7 }, new Date("2026-11-09T00:55:00.000Z"));
    expect("request" in parsed && parsed.request.filters).toEqual({ since: "2026-11-02T00:55:00.000Z" });
  });

  it.each([
    ["project", { project: "" }],
    ["milestone", { milestone: 3 }],
    ["since", { since: "last week" }],
    ["sinceDays", { sinceDays: 0 }],
    ["sinceDays", { sinceDays: "7" }],
    ["sinceDays", { sinceDays: 7, since: "2026-10-01" }],
    ["until", { until: 20261001 }],
    ["section", { section: "everything" }],
    ["limit", { limit: 0 }],
    ["limit", { limit: 2.5 }],
    ["format", { format: "csv" }],
    ["noImport", { noImport: "yes" }],
    ["sections", { sections: "cost" }],
  ])("refuses a bad %s, naming it", (field, data) => {
    const parsed = parseUsageReportRequest(data);
    expect("field" in parsed && parsed.field).toBe(field);
  });
});

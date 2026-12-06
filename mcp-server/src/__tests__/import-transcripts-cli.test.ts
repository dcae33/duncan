import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The command's surface, read from the CLI source: registered in help and dispatch, its module
 * loaded lazily so no other command pays for it, and timed. The import itself is covered by
 * agent-event-import.test.ts.
 */

const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
const handler = cli.slice(
  cli.indexOf("async function cmdImportTranscripts"),
  cli.indexOf("\n}\n", cli.indexOf("async function cmdImportTranscripts")),
);

describe("import-transcripts in the CLI", () => {
  it("appears in help and in dispatch", () => {
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}import-transcripts .*dryRun.*since/m);
    expect(cli).toContain('"import-transcripts": cmdImportTranscripts,');
  });

  it("loads its modules lazily, like the other metrics commands", () => {
    const head = cli.slice(0, cli.indexOf("function parseArgs"));
    expect(head).not.toMatch(/metrics\/(import|hosts)/);
    expect(handler).toContain('await import("./metrics/import.js")');
    expect(handler).toContain('await import("./metrics/hosts/claude-transcripts.js")');
  });

  it("passes the contract's options and reports its own duration", () => {
    expect(handler).toMatch(/const \{ dir, dryRun, since \} = data/);
    expect(handler).toContain("durationMs: Date.now() - started");
  });

  it("is documented as on demand, hook-free and bounded by host retention", () => {
    const tools = readFileSync(join(__dirname, "..", "..", "TOOLS.md"), "utf-8");
    const section = tools.slice(tools.indexOf("## import-transcripts"));
    expect(section).toContain("On demand only");
    expect(section).toContain("No hook runs it");
    expect(section).toContain("cleanupPeriodDays");
  });
});

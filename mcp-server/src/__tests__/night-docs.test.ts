import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const COMMANDS = [
  "night-queue",
  "night-skip",
  "night-weekly-override",
  "night-shift-run",
  "night-status",
  "night-stop",
  "night-report",
  "night-shift-install",
];

describe("the night commands' documentation", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };

  it.each(COMMANDS)("%s is in the CLI help, in the handler table and in TOOLS.md", (command) => {
    expect(cli).toMatch(new RegExp(`^ {2}${command} `, "m"));
    expect(cli).toContain(`"${command}": `);
    expect(section(command).length).toBeGreaterThan(0);
  });

  it("documents the queue's kinds, the done rule and that nothing starts", () => {
    const queue = section("night-queue");
    for (const phrase of ["`action`", "`planId`", "`benchmark`", "codebase grant", "done when a job record", "pending otherwise", "Starts nothing"]) expect(queue).toContain(phrase);
    expect(cli.match(/^ {2}night-queue .*$/m)?.[0]).toContain("starts nothing");
  });

  it("documents the skip file, its undo and tonight's date", () => {
    const skip = section("night-skip");
    for (const phrase of ["`undo`", "skip/<date>.yaml", "alreadySkipped", "00:50"]) expect(skip).toContain(phrase);
  });

  it("documents the weekly override's reading requirement and its end with the window", () => {
    const override = section("night-weekly-override");
    for (const phrase of ["`ceiling`", "usage reading on file", "overrides/weekly-<resetsAt>.yaml", "ends with its window"]) expect(override).toContain(phrase);
  });

  it("documents the runner's window, refusals, order, gate rules and files, with CLI help agreeing", () => {
    const run = section("night-shift-run");
    for (const phrase of ["00:50 to 07:30", "ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_VERTEX", "`dryRun`", "`api-key`", "`cutoff`", "`limit-status`", "`near-limit`", "`morning-free`", "`weekly`", "20 points", "07:55", "snapshot-before.json", "runner.pid", "AI_NIGHT_WORK_DIR", "AI_NIGHT_CLOCK", "`dontAsk`"]) {
      expect(run).toContain(phrase);
    }
    const help = cli.match(/^ {2}night-shift-run .*$/m)?.[0] ?? "";
    for (const phrase of ["00:50 to 07:30", "ANTHROPIC_API_KEY", "dryRun", "spends model tokens"]) expect(help).toContain(phrase);
  });

  it("documents status and stop by process group and working directory", () => {
    expect(section("night-status")).toContain("runner.pid");
    expect(section("night-stop")).toContain("`interrupted`");
    expect(section("night-stop")).toContain("never touched");
  });

  it("documents the report's order and that costs are notional", () => {
    const report = section("night-report");
    for (const phrase of ["`date`", "`format`", "change outside the night's own files", "the queue left", "notional", "report.md"]) expect(report).toContain(phrase);
  });

  it("documents the install commands as printed, never run", () => {
    const install = section("night-shift-install");
    for (const phrase of ["schtasks /Create", "schtasks /Delete", "duncan night shift", "00:55", "WSL_DISTRO_NAME", "runs nothing", "scripts/night-shift.sh", "261 characters", "cmd prompt, not PowerShell", "logged on", "asleep at 00:55"]) expect(install).toContain(phrase);
  });

  it("notes the benchmark runner's stream output and the usage on records", () => {
    const run = section("benchmark-run");
    expect(run).toContain("--output-format stream-json --verbose");
    expect(run).toContain("`usage`");
    expect(run).toContain("never zero");
  });
});

describe("agent-rules", () => {
  it("states that model work runs on the operator's request or in the night shift inside its budget", () => {
    const rules = read("domains", "it", "agent-rules.md");
    expect(rules).toContain("Model work runs only on the operator's request, or in the night shift inside its budget");
    expect(rules).toContain("starts only on the operator's explicit request, never from a hook, schedule, loop, other skill or agent");
    expect(rules).toContain("never extra cost");
  });
});

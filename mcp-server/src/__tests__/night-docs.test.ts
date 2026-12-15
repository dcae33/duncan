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

describe("the night's documents under each sign-in", () => {
  const readme = read("assistant", "night-shift", "README.md");
  const playbook = read("domains", "it", "playbooks", "night", "SKILL.md");
  const gate = readme.slice(readme.indexOf("## The gate"), readme.indexOf("## Installing the night"));

  it("names every rule of the gate and of a refused session in the table", () => {
    const gateSource = read("mcp-server", "src", "night", "gate.ts");
    const rules = [...(gateSource.match(/export type GateRule = ([^;]*);/)?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map((match) => match[1]);
    expect(rules).toContain("gateway-budget");
    for (const rule of [...rules, "money-refused", "sign-in", "model-sandbox"]) expect(gate).toContain(`| \`${rule}\` |`);
  });

  it("says the subscription's rules decide nothing on a key or a gateway, and that the probe is the subscription's", () => {
    expect(gate).toContain("are the subscription's, and they decide nothing on a key or a gateway");
    expect(gate).toContain("Subscription only.");
    expect(gate).toContain("A key or a gateway has no probe and no usage reading");
    expect(playbook).toContain("The probe runs only on the subscription");
  });

  it("gives the key, the gateway and the refused session their own rules", () => {
    expect(gate).toMatch(/\| `spending-limit` \| Key and gateway\./);
    expect(gate).toMatch(/\| `gateway-budget` \| Gateway\./);
    expect(gate).toMatch(/\| `no-budget` \| Gateway\./);
    expect(gate).toContain("no other model session starts that night");
    expect(playbook).toContain("The spending limit decides on a key.");
    expect(playbook).toContain("On a gateway the key's budget decides where it can be read, and the amounts where they are set.");
    expect(playbook).toContain("With neither, the night does no model work");
  });

  it("no longer says without a condition that a night costs nothing or that a key refuses it", () => {
    expect(readme).toContain("so a night on the subscription cannot cost money");
    expect(readme).not.toContain("so a night cannot cost money");
    expect(playbook).toContain("Never extra cost. On the subscription the runner refuses to start with an API key");
    expect(playbook).not.toContain("Never extra cost. The runner refuses");
  });

  it("keeps the subscription's rules as they were", () => {
    for (const phrase of ["At least 30% of the five-hour usage is free at 8am", "at most 50% of the weekly limit", "stops model work the moment the subscription shows it is using overage"]) expect(playbook).toContain(phrase);
    for (const phrase of ["20 points", "`near-limit` | A model job, when five-hour utilization is over 85%"]) expect(readme).toContain(phrase);
  });

  it("keeps the limit the operator's alone and says what the report holds per sign-in", () => {
    expect(playbook).toContain("Only the operator sets or raises the limit");
    expect(playbook).toContain("never run it");
    expect(readme).toContain("On the subscription costs are notional");
    expect(readme).toContain("the cost is counted money there");
    expect(playbook).toContain("there the cost is money counted, not notional");
  });
});

describe("the night's documents on the sandbox", () => {
  const readme = read("assistant", "night-shift", "README.md");
  const playbook = read("domains", "it", "playbooks", "night", "SKILL.md");
  const sandbox = readme.slice(readme.indexOf("## The sandbox"), readme.indexOf("## Installing the night"));

  it("says the night's model jobs run in the sandbox and what a trial does", () => {
    for (const phrase of ["The probe, each queued benchmark run and each memory compaction start their session in the sandbox, and no setting runs them outside it", "the install is a trial and does no model work", "`model-sandbox` and the trial's sentence", "`This install is a trial of Duncan, since this machine cannot build the sandbox`", "`model work was stopped earlier tonight by model-sandbox`", "and the free jobs run as on any night", "Install bubblewrap with: sudo apt install bubblewrap"]) {
      expect(sandbox).toContain(phrase);
    }
    expect(readme).toMatch(/\| `model-sandbox` \| Every sign-in\. The install is a trial/);
    expect(readme).not.toMatch(/session-sandbox|sessions: open/);
  });

  it("explains each word of the morning report about the sandbox, as the report prints them", () => {
    for (const phrase of [
      "a column `ran` after `outcome`",
      "`inside the sandbox`",
      "`open, outside the sandbox`",
      "`some inside, some open`",
      "`This night's sessions ran open, so no model job of tonight was sandboxed.`",
      "`Some of this night's sessions ran open and some inside the sandbox.`",
      "the door of the sandbox refused this host, which a session asked for: <host>.",
    ]) {
      expect(readme).toContain(phrase);
    }
  });

  it("tells the playbook's reader the same: on a trial the model jobs are refused with the trial's sentence, the free jobs run, and there is no way round", () => {
    for (const phrase of [
      "Model jobs run in the sandbox of every session Duncan starts, and no setting runs them outside it",
      "the install is a trial: the night does no model work and the free jobs run",
      "The first model job is refused with the trial's sentence",
      "say that the install is a trial and what makes it full, and look for no way round",
      "`inside the sandbox`",
      "`open, outside the sandbox`",
      "`some inside, some open`",
    ]) {
      expect(playbook).toContain(phrase);
    }
    expect(playbook).not.toMatch(/session-sandbox|sessions to run open|The setting is the operator's alone/);
  });

  it("is plain", () => {
    for (const text of [sandbox, playbook]) {
      expect(text).not.toContain("\u2014");
      expect(text).not.toMatch(/\bP\d\.\d\b|\bFR-\d|\bSC-\d/);
    }
  });
});

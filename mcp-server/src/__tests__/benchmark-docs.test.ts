import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

describe("benchmark-run documentation", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const section = tools.slice(tools.indexOf("## benchmark-run"), tools.indexOf("## gen-dashboard"));

  it("is in the CLI help and in TOOLS.md", () => {
    expect(read("mcp-server", "src", "cli.ts")).toMatch(/^ {2}benchmark-run {3}Plan, then run/m);
    expect(section.length).toBeGreaterThan(0);
  });

  it("documents the inputs, plan-then-confirm, record location and when tokens are spent", () => {
    for (const field of ["`tasks`", "`configs`", "`repeats`", "`planId`"]) expect(section).toContain(field);
    expect(section).toContain("Spends model tokens only when given a `planId`");
    expect(section).toContain("starts no agent and spends no tokens");
    expect(section).toContain("domains/it/benchmarks/runs/<planId>/<runId>.json");
  });

  it("has CLI help and TOOLS.md agreeing on the spend and the operator-only rule", () => {
    const help = read("mcp-server", "src", "cli.ts").match(/^ {2}benchmark-run .*$/m)?.[0] ?? "";
    expect(help).toContain("starts no agent");
    expect(help).toContain("spending model tokens");
    expect(help).toContain("operator's explicit request");
  });
});

describe("the pillar-round commands", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}`);
    return tools.slice(start, tools.indexOf("\n## ", start + 1));
  };

  it.each(["benchmark-task-scaffold", "benchmark-task-check", "benchmark-report"])("%s is in the CLI help and in TOOLS.md", (command) => {
    expect(cli).toMatch(new RegExp(`^ {2}${command} `, "m"));
    expect(section(command).length).toBeGreaterThan(0);
  });

  it("documents the scaffold's inputs and refusals", () => {
    for (const field of ["`project`", "`plan`", "`task`", "`shippedCommit`", "`base`", "`repo`"]) expect(section("benchmark-task-scaffold")).toContain(field);
    expect(section("benchmark-task-scaffold")).toContain("refuses to overwrite");
    expect(cli.match(/^ {2}benchmark-task-scaffold .*$/m)?.[0]).toContain("refuses to overwrite");
  });

  it("documents the check's verdict, record and that it starts no agent", () => {
    const check = section("benchmark-task-check");
    expect(check).toContain("assistant/benchmarks/checks/<task>.json");
    expect(check).toContain("domains/it/benchmarks/checks/<task>.json");
    expect(check).toContain("red");
    expect(check).toContain("`measures`");
    expect(check).toContain("Starts no agent");
    expect(cli.match(/^ {2}benchmark-task-check .*$/m)?.[0]).toContain("starts no agent");
  });

  it("documents the report's figures, spread, budget key and its environment override", () => {
    const report = section("benchmark-report");
    for (const phrase of ["min, median and max", "not separable", "`benchmarkRoundBudgetTokens`", "AI_BENCHMARK_ROUND_BUDGET_TOKENS", "no budget set", "notional"]) {
      expect(report).toContain(phrase);
    }
    const help = cli.match(/^ {2}benchmark-report .*$/m)?.[0] ?? "";
    for (const phrase of ["benchmarkRoundBudgetTokens", "AI_BENCHMARK_ROUND_BUDGET_TOKENS", "no budget set", "not-separable"]) expect(help).toContain(phrase);
  });

  it("documents benchmark-status and benchmark-stop, the pid file and the interrupted outcome", () => {
    expect(cli).toMatch(/^ {2}benchmark-status /m);
    expect(cli).toMatch(/^ {2}benchmark-stop /m);
    expect(section("benchmark-status")).toContain("agent.pid");
    expect(section("benchmark-stop")).toContain("process group");
    expect(section("benchmark-stop")).toContain("`interrupted`");
    expect(read("domains", "it", "benchmarks", "README.md")).toContain("## Stopping a round");
  });

  it("documents the benchmark-run additions: pillars, force, head and the reuse rule", () => {
    const run = section("benchmark-run");
    for (const phrase of ["`pillars`", "`force`", "`off-<pillar>`", "`commit: head`", "reused from <round>", "`.claude/hooks/`"]) expect(run).toContain(phrase);
    expect(run).not.toContain("milestone 2");
  });
});

describe("the benchmarks README", () => {
  const readme = read("domains", "it", "benchmarks", "README.md");

  it("covers the layout, the task and configuration shapes, pillars and run directories", () => {
    for (const heading of ["## Layout", "## A task", "## A configuration", "## Pillars", "## Run directories"]) {
      expect(readme).toContain(heading);
    }
    expect(readme).toContain("outside every repository");
  });

  it("says tasks and records are personal and live in the parent repository", () => {
    expect(readme).toContain("Tasks and records are personal");
    expect(readme).toContain("operator's parent repository");
  });
});

describe("agent-rules", () => {
  it("carries the operator-only rule line", () => {
    const rules = read("domains", "it", "agent-rules.md");
    expect(rules).toContain(
      "starts only on the operator's explicit request, never from a hook, schedule, loop, other skill or agent",
    );
  });
});

describe("the documentation of a comparison", () => {
  const readme = read("domains", "it", "benchmarks", "README.md");
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const playbook = read("domains", "it", "playbooks", "benchmark", "SKILL.md");
  const sectionOf = (name: string): string => tools.slice(tools.indexOf(`## ${name}`), tools.indexOf("\n## ", tools.indexOf(`## ${name}`) + 1));

  it("names every new field in the readme and in the reference", () => {
    for (const text of [readme, sectionOf("benchmark-run")]) {
      for (const field of ["`start`", "`then`", "`corrections`", "`noCommits", "`also`", "`compare`"]) expect([field, text.includes(field)]).toEqual([field, true]);
    }
    expect(readme).toContain("{conversation}");
    for (const text of [readme, sectionOf("benchmark-report")]) expect(text).toContain("`figuresOnly`");
  });

  it("is in the commands' help and in the playbook", () => {
    expect(cli.match(/^ {2}benchmark-run .*$/m)?.[0]).toContain("compare {side, against, margin}");
    expect(cli.match(/^ {2}benchmark-report .*$/m)?.[0]).toContain("figuresOnly");
    for (const words of ['"compare":{', '"figuresOnly":true', "A comparison from the start"]) expect(playbook).toContain(words);
  });

  it("says that the hidden tests are written into a copy", () => {
    expect(readme).toContain("The work is graded in a copy of the run directory");
    expect(sectionOf("benchmark-run")).toContain("in a copy of the run directory write the hidden tests");
  });
});

describe("the documentation of where grading runs", () => {
  const readme = read("domains", "it", "benchmarks", "README.md");
  const tools = read("mcp-server", "TOOLS.md");
  const sectionOf = (name: string): string => tools.slice(tools.indexOf(`## ${name}`), tools.indexOf("\n## ", tools.indexOf(`## ${name}`) + 1));
  const part = readme.slice(readme.indexOf("## Where a task is graded"), readme.indexOf("## A configuration"));

  it("says before a task is written what its tests may use", () => {
    for (const phrase of ["The grader's command and the check run in the sandbox", "read only", "no network", "not your home", "no variable of your shell", "reads as empty", "is refused by its check"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
  });

  it("says that an earlier check is made again, with the command, and what a grade without the mark means", () => {
    for (const phrase of ["benchmark-task-check '{\"task\":", "starts no model", "made by an earlier version", "A grade that does not say", "was made outside", "compare"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
  });

  it("says how the change is read and when it is not kept", () => {
    for (const phrase of ["`agent.diff`", "`changeNotKept`", "16 MB", "120 seconds", "your own git settings play no part", "`unmeasured`"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
  });

  it("says the bounds of the copy and what a run past one, or on a full disk, is recorded as", () => {
    for (const phrase of ["2 GB", "take or claim", "200,000 files and folders", "120 seconds", "full disk", "`interrupted` without a grade", "`failure`", "the round goes on", "nested deeper than a path can name", "`changeNotKept`"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
  });

  it("says what is laid anew, where a whole link leads, and what notes and unread hold", () => {
    for (const phrase of ["laid anew before each of its sessions", "what the runner kept", "laid anew before each command", "built output of the harness is not", "link by a whole path into the run folder leads into the copy", "`notes`", "cannot foresee a name the run chose", "`unread`", "a link, no plain file or too large"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
  });

  it("says which programs are not there, and that git has no name", () => {
    for (const phrase of ["lies in your home folder", "pyenv", "rustup", "SDKMAN", "Maven", "outside the home", "node with `npm` and `npx`", "git has no name or address"]) expect([phrase, part.includes(phrase)]).toEqual([phrase, true]);
  });

  it("has a line in the reference for each changed answer", () => {
    for (const phrase of ["`changeNotKept`", "`grade.sandbox`", "does not say it ran inside", "`model-sandbox`", "2 GB", "200,000", "full disk", "`failure`", "`notes`", "`unread`", "laid anew"]) expect([phrase, sectionOf("benchmark-run").includes(phrase)]).toEqual([phrase, true]);
    for (const phrase of ["in the sandbox", "`sandbox`", "trial", "`notes`"]) expect([phrase, sectionOf("benchmark-task-check").includes(phrase)]).toEqual([phrase, true]);
    expect(sectionOf("night-shift-run")).toContain("is not a plain file of the job's folder");
  });
});

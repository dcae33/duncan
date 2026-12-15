import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...parts: string[]): string => readFileSync(join(repoRoot, ...parts), "utf-8");

describe("the rule agents follow about models and money", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const section = rules.slice(rules.indexOf("## Where Models Come From and What Is Left to Spend"), rules.indexOf("## Effort, Timeline, and Corrections"));

  it("sends an agent to models-status and gives the operator the line of models-setup or models-limit", () => {
    expect(section.length).toBeGreaterThan(0);
    expect(section).toContain("models-status '{}'");
    expect(section).toContain("`models-setup`");
    expect(section).toContain("`models-limit`");
  });

  it("keeps the limit, its file and the key out of an agent's hands", () => {
    expect(section).toContain("never runs `models-limit`");
    expect(section).toContain("never edits `spending-limit.yaml`");
    expect(section).toContain("assistant/models/");
    expect(section).toContain("never asks for a key");
  });

  it("sits beside the model routing section", () => {
    expect(rules.indexOf("## Model Routing")).toBeLessThan(rules.indexOf("## Where Models Come From and What Is Left to Spend"));
  });
});

describe("the benchmark playbook on money", () => {
  const playbook = read("domains", "it", "playbooks", "benchmark", "SKILL.md");

  it("says a round costs money on a key or a gateway and that the limit may stop it", () => {
    expect(playbook).toContain("On a key or a gateway it also spends money");
    expect(playbook).toContain("the spending limit may stop it");
    expect(playbook).toContain("Only the operator raises the limit");
  });
});

describe("the guide to the model setting", () => {
  const guide = read("docs", "guides", "model-setting.md");

  it("names the three sign-ins and how to set up each", () => {
    for (const phrase of ["`subscription`", "`key`", "`gateway`", "models-setup '{\"signIn\":\"key\"", "models-setup '{\"signIn\":\"gateway\"", "`confirm`", "chmod 600", "outside this install and outside every workspace", "`modules.yaml`", "`budgetPath`", "models-status"]) {
      expect(guide).toContain(phrase);
    }
  });

  it("says what to do at the vendor for a key", () => {
    for (const phrase of ["workspace of its own", "monthly spending limit", "no payment method", "auto-reload off"]) expect(guide.toLowerCase()).toContain(phrase);
  });

  it("says how the limit is set and raised, and that only a person in a terminal does it", () => {
    for (const phrase of ["models-limit '{\"month\":", "`spending-limit.yaml`", "type `yes`", "no terminal", "assistant/models/", "`warnShare`"]) expect(guide).toContain(phrase);
  });

  it("says what the limit does not cover", () => {
    for (const phrase of ["Sessions you open yourself", "A determined agent running as the same user", "The limit at the vendor", "the CLI's own reckoning", "the gateway's budget is the figure to trust"]) expect(guide).toContain(phrase);
  });

  it("says what the key keeper does and cannot do, and why Duncan's user should not act as root", () => {
    for (const phrase of ["worth nothing once the session has ended", "follows no redirect", "a session's commands run as your user", "change where the credential goes", "no right to act as root"]) expect(guide).toContain(phrase);
  });

  it("says the sandbox stops a command bent on the credential file for the sessions Duncan starts, and where the keeper listens for them", () => {
    const keeper = guide.slice(guide.indexOf("## The key keeper"), guide.indexOf("## A hold"));
    for (const phrase of ["the sandbox does", "the credential file is never visible inside", "a socket in a folder only your user can enter", "`http://127.0.0.1:4100`", "nothing listens on a port of the machine"]) expect(keeper).toContain(phrase);
  });

  it("speaks of no session run open, which no setting allows now", () => {
    expect(guide).not.toMatch(/sessions: open|run open/);
  });

  it("says what a hold is and how to clear it", () => {
    expect(guide).toContain("A hold is a stop put on every session");
    expect(guide).toContain("run `models-setup` again, which lifts it");
  });

  it("holds no em dash", () => {
    expect(guide).not.toContain("—");
  });

  it("is listed among the guides", () => {
    expect(read("docs", "README.md")).toContain("model-setting.md");
  });
});

describe("the reference of the model commands", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const cli = read("mcp-server", "src", "cli.ts");
  const section = (name: string): string => {
    const start = tools.indexOf(`## ${name}\n`);
    return start === -1 ? "" : tools.slice(start, tools.indexOf("\n## ", start + 1));
  };

  it.each(["models-setup", "models-limit", "models-status"])("%s is in the CLI help, in the handler table and in the reference", (command) => {
    expect(cli).toMatch(new RegExp(`^ {2}${command} `, "m"));
    expect(cli).toContain(`"${command}": `);
    expect(section(command).length).toBeGreaterThan(0);
  });

  it("gives models-setup its fields, its refusals and what it writes", () => {
    const setup = section("models-setup");
    for (const field of ["`signIn`", "`credentialFile`", "`workspace`", "`address`", "`credentialKind`", "`names`", "`confirm`"]) expect(setup).toContain(field);
    for (const phrase of ["`modules.yaml`", "`budgetPath`", "`/key/info`", "outside the install and every workspace", "`chmod 600`", "nothing is sent and nothing written until it is confirmed", "lifts a hold", "the first session is the test"]) expect(setup).toContain(phrase);
  });

  it("gives models-status its field, its lines and that it sends nothing without check", () => {
    const status = section("models-status");
    for (const phrase of ["`check`", "**read-only**", "`spending`", "`setAside`", "`hold`", "`environment`", "no session will start", "never the values"]) expect(status).toContain(phrase);
  });

  it("gives models-limit its fields, its refusals and the files it reads and writes", () => {
    const limit = section("models-limit");
    for (const field of ["`month`", "`day`", "`session`", "`warnShare`"]) expect(limit).toContain(field);
    for (const phrase of ["`yes`", "`CLAUDE_CODE_CHILD_SESSION`", "not both a terminal", "`spending-limit.yaml`", "`assistant/models/`", "assistant/models/spending/<YYYY-MM>.jsonl", "a lock left behind", "the limit at the vendor is the wall"]) expect(limit).toContain(phrase);
  });

  it("gives the changed rules of the night, the benchmark round and the recall eval", () => {
    const night = section("night-shift-run");
    for (const phrase of ["`spending-limit`", "`gateway-budget`", "`no-budget`", "`money-refused`", "`sign-in`", "a key and a gateway run no probe", "`money.json`", "On the subscription a job's estimate"]) expect(night).toContain(phrase);
    expect(night).not.toContain("so a night can never turn into money.");
    expect(section("benchmark-run")).toContain("a session the limit refuses ends the round there");
    expect(section("memory-recall-eval")).toContain("counted against the spending limit");
    expect(section("night-report")).toContain("`signIn` in the JSON");
  });
});

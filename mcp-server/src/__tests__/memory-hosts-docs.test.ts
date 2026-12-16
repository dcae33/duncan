import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The per-host memory table in TOOLS.md lists the five hosts with their status, and every
 * generated init file tells a session without hooks where the core rules are and how heavy jobs run.
 */

const repo = join(__dirname, "..", "..", "..");
const tools = readFileSync(join(repo, "mcp-server", "TOOLS.md"), "utf-8");

const table = (() => {
  const start = tools.indexOf("### Memory by host");
  expect(start).toBeGreaterThanOrEqual(0);
  const next = tools.slice(start + 5).search(/\n#{2,3} /);
  return tools.slice(start, next === -1 ? undefined : start + 5 + next);
})();

const rowOf = (host: string): string => {
  const row = table.split("\n").find((line) => line.startsWith(`| ${host} |`));
  expect(row).toBeDefined();
  return row as string;
};

describe("TOOLS.md § Memory by host", () => {
  it("lists Claude Code as tested", () => {
    expect(rowOf("Claude Code")).toMatch(/\| tested \|$/);
  });

  it.each(["Gemini CLI", "Cursor", "Codex", "GitHub Copilot"])("lists %s as not tested, with no reminders", (host) => {
    const row = rowOf(host);
    expect(row).toMatch(/\| No \| not tested \|$/);
  });

  it("says reminders ship only after a real session on that host", () => {
    expect(table).toContain("only after a real session on that host has shown the injection reaching the model");
  });
});

describe("generated init files", () => {
  const INIT_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"];

  /** What a session of the host reads: CLAUDE.md loads AGENTS.md through the host's import line. */
  const readBySession = (file: string): string => {
    const text = readFileSync(join(repo, file), "utf-8");
    const loaded = text.split("\n").filter((line) => /^@\S+$/.test(line)).map((line) => readFileSync(join(repo, line.slice(1)), "utf-8"));
    return [text, ...loaded].join("\n");
  };

  it.each(INIT_FILES)("%s names the core rules file", (file) => {
    expect(readBySession(file)).toContain("memory/CORE.md");
  });

  it.each(INIT_FILES)("%s says heavy jobs run only through heavy-run, in one line", (file) => {
    const naming = readBySession(file).split("\n").filter((line) => line.includes("heavy-run"));
    expect(naming).toHaveLength(1);
    expect(naming[0]).toContain("run only through `node mcp-server/dist/cli.js heavy-run ");
    expect(naming[0]).toContain("never bare");
    expect(naming[0]).toContain("`tests-for`");
  });
});

describe("TOOLS.md § Rules", () => {
  const section = (() => {
    const start = tools.indexOf("## Rules\n");
    expect(start).toBeGreaterThanOrEqual(0);
    return tools.slice(start, tools.indexOf("\n## ", start + 5));
  })();
  const hostRow = (host: string): string => {
    const tableStart = section.indexOf("### Rules by host");
    const row = section.slice(tableStart).split("\n").find((line) => line.startsWith(`| ${host} |`));
    expect(row).toBeDefined();
    return row as string;
  };

  it("gives the form of a rule, each kind of check with an example, the two commands and the owner's file", () => {
    for (const field of ["`name`", "`rule`", "`level`", "`applies`", "`check`", "`acts`", "`instead`", "`lets-through`", "`given-by`"]) expect(section).toContain(`| ${field}`);
    for (const kind of ["command", "path", "step-before", "message", "text", "agent-order"]) expect(section).toMatch(new RegExp(`\\| \`${kind}\` \\|[^\\n]*\\| \`\\{ kind: ${kind}, `));
    expect(section).toContain("### rules-set");
    expect(section).toContain("### rules-status");
    expect(section).toContain("### The owner's file: rules-settings.yaml");
  });

  it("says what holds on each host and what was tested", () => {
    expect(hostRow("Claude Code")).toContain("tested with the installed command line against a stand-in");
    for (const host of ["Gemini CLI", "Cursor", "Codex", "GitHub Copilot"]) expect(hostRow(host)).toMatch(/^\| [^|]+ \| No: words in [^|]+ \| No \| No: `rules-status` \| not tested \|$/);
  });
});

describe("the guide to rules", () => {
  const guide = readFileSync(join(repo, "docs", "guides", "rules.md"), "utf-8");

  it.each([
    ["what a checked rule does", "## What a checked rule does"],
    ["what is asked and how it looks", "## What you are asked, and how it looks"],
    ["how to turn a rule off", "## Turning a rule off"],
    ["what the checks do not hold off", "## What the checks do not hold off"],
  ])("says %s", (_point, heading) => {
    expect(guide).toContain(heading);
  });

  it("names the limits: a command that hides what it does, a program outside the host, a host with no hooks", () => {
    for (const phrase of ["a command that hides what it does", "a program run outside the host", "a host that runs no hooks"]) expect(guide).toContain(phrase);
  });

  it("gives the commands and the form of a commit that reaches the person", () => {
    for (const phrase of ["./duncan rules-set '{\"action\":\"off\""]) expect(guide).toContain(phrase);
  });

  it("is written without em dashes", () => {
    expect(guide).not.toContain("—");
  });
});

describe("the sandbox's guide", () => {
  it("names the record of the rules guard as one more a session may write, and the owner's file as one it may not", () => {
    const sandbox = readFileSync(join(repo, "docs", "guides", "sandbox.md"), "utf-8");
    const records = sandbox.slice(sandbox.indexOf("## Duncan's records"), sandbox.indexOf("## A trial"));
    expect(records).toContain("`assistant/rules/events.jsonl`, the record of what the rules guard refused");
    expect(records).toContain("the rest of `assistant/rules/` stays read-only");
    expect(records).toContain("`rules-settings.yaml`");
  });
});

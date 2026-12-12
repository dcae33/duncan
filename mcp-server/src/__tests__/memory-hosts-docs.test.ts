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

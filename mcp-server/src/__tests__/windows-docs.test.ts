import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtCommand, hasBuiltCommand } from "./helpers/built-command";
import { treeRoot } from "./helpers/install-fixture";

/** What a person on Windows, or with an older Node, is told before and after they install. */

const read = (path: string): string => readFileSync(join(treeRoot, path), "utf-8");
const quickStart = read("README.md").split("\n## ").find((section) => section.startsWith("Quick start\n")) ?? "";
const beforeFirstCommand = quickStart.slice(0, quickStart.indexOf("```"));

describe("the Quick start, before its first command", () => {
  it("says what Windows needs, that such an install is a trial, what that lacks and what a full one needs", () => {
    for (const phrase of ["**On Windows**", "Git for Windows", "in Git Bash", "is a trial", "It lacks everything that starts a session of its own", "A full install needs Linux, or WSL", "bubblewrap 0.8.0"]) expect(beforeFirstCommand).toContain(phrase);
  });

  it("says which Node the commands need", () => {
    for (const phrase of ["Node 20 is enough for most", "The knowledge graph, and proposing, trying and keeping a rule", "need Node 22.13 or later"]) expect(beforeFirstCommand).toContain(phrase);
  });
});

describe("the guides", () => {
  it.each([
    ["docs/guides/installing.md", ["## On Windows", "CLAUDE_CODE_GIT_BASH_PATH", "is a trial", "22.13"]],
    ["docs/getting-started.md", ["Git for Windows", "22.13"]],
    ["docs/guides/setup.md", ["Git for Windows", "22.13"]],
    ["docs/guides/rules.md", ["PowerShell tool", "`git.exe`", "no session of its own yet", "Duncan ships no such entry"]],
    ["docs/guides/sandbox.md", ["one made inside WSL"]],
    ["docs/guides/secrets-and-checks.md", ["Bash and of PowerShell alike"]],
    ["CONTRIBUTING.md", ["22.13", "work in WSL"]],
  ])("%s says what of this concerns it", (path, phrases) => {
    for (const phrase of phrases) expect(read(path)).toContain(phrase);
  });

  it("name PowerShell in both tables of hosts", () => {
    expect(read("README.md").split("\n").find((line) => line.startsWith("| Rules held by code"))).toContain("PowerShell");
    expect(read("mcp-server/TOOLS.md").split("\n").find((line) => line.startsWith("| Claude Code | Held"))).toContain("PowerShell");
  });
});

(hasBuiltCommand() ? describe : describe.skip)("a command that needs the newer Node", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "windows-docs-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** The command without the module, as an older Node has it. */
  function withoutModule(command: string): { status: number | null; stderr: string } {
    const options = isBuiltin("node:sqlite") ? ["--no-experimental-sqlite"] : [];
    return spawnSync(process.execPath, [...options, builtCommand(), command, "{}"], { encoding: "utf-8", cwd: root, env: { ...process.env, DUNCAN_ROOT: root } });
  }

  it.each(["refresh-graph", "rules-propose", "proposal-save", "keep"])("%s says which one it needs and which one this is, in one sentence", (command) => {
    const { status, stderr } = withoutModule(command);
    expect(status).toBe(1);
    // Node warns of the option that takes the module away, on a line of its own.
    const answer = stderr.slice(stderr.indexOf("{"));
    expect((JSON.parse(answer.slice(0, answer.lastIndexOf("}") + 1)) as { error: string }).error).toBe(`This command needs Node 22.13 or later, and this is Node ${process.versions.node}.`);
  });
});

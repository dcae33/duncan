import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { builtCommand, hasBuiltCommand } from "./helpers/built-command";
import { installHooks } from "./helpers/hook-fixture";

/**
 * The SessionStart memory hook, run as the harness runs it against fixture roots: a legacy root (one
 * assistant/memory/MEMORY.md), and a workspace root (instance.yaml listing workspaces that each hold
 * a memory/MEMORY.md). Workspace mode must print every workspace's index under a heading naming the
 * workspace and its boundary, through recall when the built CLI is there and through the shell
 * fallback when it is not; legacy mode must print what it always printed.
 */

const repoRoot = join(__dirname, "..", "..", "..");
const hook = join(repoRoot, ".claude", "hooks", "load-memory.sh");
const withBuild = hasBuiltCommand() ? it : it.skip;

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "load-memory-hook-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function runHook(env: NodeJS.ProcessEnv = {}, input?: string): string {
  // The hook finds the engine from where it sits, so the fixture root carries its own copy.
  return execFileSync("bash", [join(installHooks(root), "load-memory.sh")], {
    encoding: "utf-8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
    ...(input === undefined ? {} : { input }),
  });
}

/** The input the host hands the hook at the start of a session, as its documentation gives it. */
const startInput = (source: string): string => JSON.stringify({ session_id: "abc123", transcript_path: "/home/someone/.claude/projects/x/abc123.jsonl", cwd: "/home/someone", hook_event_name: "SessionStart", source, model: "claude-opus-5" });

/** A CLI that hands every call to the built one, with the fixture as the root. */
async function delegatingCli(): Promise<void> {
  await mkdir(join(root, "mcp-server", "dist"), { recursive: true });
  await writeFile(join(root, "mcp-server", "dist", "cli.js"), `import(${JSON.stringify(pathToFileURL(builtCommand()).href)});\n`, "utf-8");
}

/** The settings of a root whose hook of the rules holds: the checkout's own, which finds its built engine. */
async function holdingSettings(): Promise<void> {
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(join(root, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Agent|Task", hooks: [{ type: "command", command: `bash "${join(repoRoot, ".claude", "hooks", "rules-guard.sh")}"`, timeout: 5 }] }] } }), "utf-8");
}

/** What the start says first when the engine's command cannot run at all. */
const nothingHolds = (why: string): string => `Nothing holds the rules in this session: ${why}, so no rule is checked or said and the rules are words only. Tell the person before any work.\n\n`;
const NOT_BUILT = nothingHolds("the engine's command mcp-server/dist/cli.js is not built");

async function brokenCli(): Promise<void> {
  await mkdir(join(root, "mcp-server", "dist"), { recursive: true });
  await writeFile(join(root, "mcp-server", "dist", "cli.js"), "process.stderr.write('boom'); process.exit(1);\n", "utf-8");
}

const WORK_INDEX = "# Memory index\n\n- [Short answers](feedback_short_answers.md) — keep replies short\n- [Portal copy](feedback_acme_portal_copy.md) — plain labels\n";
const LIFE_INDEX = "# Memory index\n\n- [Quiet hours](feedback_quiet_hours.md) — no calls after nine\n";
/** An index whose titles alone come to far more than a host shows in full. */
const BIG_INDEX = `# Memory index\n\n${Array.from({ length: 500 }, (_, n) => `- [A rule with a fairly long title, number ${n}](feedback_rule_${n}.md) — its detail\n`).join("")}`;

/** instance.yaml and the workspace folders; an index only for the names given. */
async function workspaceRoot(indexes: Record<string, string>, instanceText?: string): Promise<void> {
  for (const [name, boundary] of [["work", "never-leaves"], ["life", "may-sync"]] as const) {
    await mkdir(join(root, "workspaces", name, "projects"), { recursive: true });
    await mkdir(join(root, "workspaces", name, "memory"), { recursive: true });
    await writeFile(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: ${boundary}\n`, "utf-8");
    if (indexes[name] !== undefined) await writeFile(join(root, "workspaces", name, "memory", "MEMORY.md"), indexes[name], "utf-8");
  }
  await mkdir(join(root, "workspaces", "work", "projects", "acme-portal"), { recursive: true });
  await writeFile(
    join(root, "instance.yaml"),
    instanceText ?? "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n",
    "utf-8",
  );
}

describe("the hook script", () => {
  it("is valid bash", () => {
    execFileSync("bash", ["-n", hook]);
  });
});

describe("core rules", () => {
  const CORE_WORK = "Commits: one short line per repo.\nNever push the parent.\n";
  const CORE_LIFE = "Quiet hours after nine.\n";

  async function withCore(work: string, life: string): Promise<void> {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    await writeFile(join(root, "workspaces", "work", "memory", "CORE.md"), work, "utf-8");
    await writeFile(join(root, "workspaces", "life", "memory", "CORE.md"), life, "utf-8");
  }

  it("prints each workspace's core rules in full ahead of the titles, without a built CLI", async () => {
    await withCore(CORE_WORK, CORE_LIFE);
    const out = runHook();
    expect(out).toContain("## Core rules: workspace work");
    expect(out).toContain("Never push the parent.");
    expect(out).toContain("Quiet hours after nine.");
    expect(out.indexOf("Never push the parent.")).toBeLessThan(out.indexOf("## Memory index: workspace work"));
  });

  withBuild("prints them ahead of recall's titles through the built CLI", async () => {
    await withCore(CORE_WORK, CORE_LIFE);
    await delegatingCli();
    const out = runHook({ DUNCAN_ROOT: root });
    expect(out.indexOf("Never push the parent.")).toBeGreaterThanOrEqual(0);
    expect(out.indexOf("Never push the parent.")).toBeLessThan(out.indexOf("Short answers"));
  });

  it("prints nothing extra when no workspace has core rules", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    expect(runHook()).not.toContain("## Core rules");
  });

  it("cuts oversized core rules at a line end and says so", async () => {
    const long = Array.from({ length: 200 }, (_, n) => `Rule number ${n} says something worth keeping.`).join("\n");
    await withCore(long, CORE_LIFE);
    const out = runHook();
    expect(out).toMatch(/\(core rules cut here, over the limit: \d+ more lines in workspaces\/work\/memory\/CORE\.md\)/);
    expect(out).toContain("Rule number 0 says");
    expect(out).not.toContain("Rule number 199 says");
    expect(out).toMatch(/keeping\.\n\(core rules cut here/);
    expect(out).toContain("Quiet hours after nine.");
  });

  it("keeps core rules and titles together within the host's limit, on both paths", async () => {
    const full = Array.from({ length: 60 }, (_, n) => `Rule number ${n} says something worth keeping.`).join("\n");
    await workspaceRoot({ work: BIG_INDEX, life: LIFE_INDEX });
    await writeFile(join(root, "workspaces", "work", "memory", "CORE.md"), full, "utf-8");
    expect(runHook().length).toBeLessThan(10_000);
    if (hasBuiltCommand()) {
      await delegatingCli();
      const out = runHook({ DUNCAN_ROOT: root });
      expect(out).toContain("Rule number 59 says");
      expect(out.length).toBeLessThan(10_000);
    }
  });
});

describe("the core rules of several workspaces past their limit", () => {
  /** A text of exactly the given length, in lines of rules, with no line end at its close. */
  const sized = (length: number, label: string): string => {
    const lines = Array.from({ length: Math.ceil(length / 20) + 1 }, (_, number) => `${label} rule ${String(number).padStart(3, "0")} says what to do here.`);
    const text = lines.join("\n").slice(0, length);
    return text.endsWith("\n") ? `${text.slice(0, -1)}.` : text;
  };
  const lineCount = (text: string): number => text.split("\n").filter((line) => line !== "").length;
  /** What the hook keeps of a text for a share, cut at a line end, and how many lines it leaves out. */
  const keptOf = (text: string, share: number): { kept: string; missing: number } => {
    const cut = text.slice(0, share);
    const kept = cut.includes("\n") ? cut.slice(0, cut.lastIndexOf("\n")) : cut;
    return { kept, missing: lineCount(text) - lineCount(kept) };
  };

  it("leaves out only the excess, with two workspaces of 2,784 and 356 characters, and says how many lines and where", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    const work = sized(2784, "Work");
    const life = sized(356, "Life");
    expect([work.length, life.length]).toEqual([2784, 356]);
    await writeFile(join(root, "workspaces", "work", "memory", "CORE.md"), `${work}\n`, "utf-8");
    await writeFile(join(root, "workspaces", "life", "memory", "CORE.md"), `${life}\n`, "utf-8");
    const out = runHook();
    expect(out).toContain(`Act on these without being asked.\n\n${life}\n\n`);
    const { kept, missing } = keptOf(work, 3000 - 356);
    expect(kept.length).toBeGreaterThan(2784 - 140 - 45);
    expect(missing).toBeGreaterThan(0);
    expect(missing).toBeLessThanOrEqual(5);
    expect(out).toContain(`${kept}\n(core rules cut here, over the limit: ${missing} more ${missing === 1 ? "line" : "lines"} in workspaces/work/memory/CORE.md)`);
  });

  it("gives the smaller files whole and the one far over what is left, with three workspaces", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX }, "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n  - name: billing\n    path: workspaces/billing\n");
    await mkdir(join(root, "workspaces", "billing", "memory"), { recursive: true });
    const work = sized(8000, "Work");
    const life = sized(300, "Life");
    const billing = sized(500, "Billing");
    await writeFile(join(root, "workspaces", "work", "memory", "CORE.md"), work, "utf-8");
    await writeFile(join(root, "workspaces", "life", "memory", "CORE.md"), life, "utf-8");
    await writeFile(join(root, "workspaces", "billing", "memory", "CORE.md"), billing, "utf-8");
    const out = runHook();
    expect(out).toContain(`${life}\n\n`);
    expect(out).toContain(`${billing}\n\n`);
    const { kept, missing } = keptOf(work, 3000 - 300 - 500);
    expect(out).toContain(`${kept}\n(core rules cut here, over the limit: ${missing} more lines in workspaces/work/memory/CORE.md)`);
    expect(out).not.toContain("Billing rule 012 says what to do here.\n(core rules cut here");
  });
});

describe("the rules that are off or cannot be read, at the start", () => {
  const ruleText = (name: string, level = "level: always\n"): string => `---\nname: ${name}\nrule: The line of ${name}.\n${level}given-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;

  async function withRules(): Promise<void> {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    await writeFile(join(root, "workspaces", "work", "memory", "CORE.md"), "Commits: one short line per repo.\n", "utf-8");
    await mkdir(join(root, "workspaces", "work", "memory", "rules"), { recursive: true });
    await writeFile(join(root, "workspaces", "work", "memory", "rules", "short-answers.md"), ruleText("short-answers"), "utf-8");
  }

  /** A CLI that hands every call to the built one but rules-status, which it cannot answer. */
  async function cliWithoutStatus(): Promise<void> {
    await mkdir(join(root, "mcp-server", "dist"), { recursive: true });
    await writeFile(join(root, "mcp-server", "dist", "cli.js"), `if (process.argv[2] === "rules-status") process.exit(1);\nimport(${JSON.stringify(pathToFileURL(builtCommand()).href)});\n`, "utf-8");
  }

  withBuild("prints nothing of the rules with nothing to say, and says that nothing holds when the status cannot be asked", async () => {
    await withRules();
    await holdingSettings();
    await delegatingCli();
    const said = runHook({ DUNCAN_ROOT: root });
    expect(said.startsWith("## Core rules: workspace work\n")).toBe(true);
    await cliWithoutStatus();
    expect(runHook({ DUNCAN_ROOT: root })).toBe(`${nothingHolds("the engine's command failed")}${said}`);
  });

  withBuild("says that the checked rules hold nothing here and why, alone", async () => {
    await withRules();
    await delegatingCli();
    expect(runHook({ DUNCAN_ROOT: root }).startsWith("The checked rules hold nothing here: its settings, .claude/settings.json, could not be read, so no hook of the rules runs. Tell the person before any work; rules-status says more.\n\n## Core rules: workspace work\n")).toBe(true);
  });

  withBuild("says what changed in the sheet since the host read it, and makes it again; once", async () => {
    await withRules();
    await holdingSettings();
    await delegatingCli();
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md\n@.ai/rules.md\n", "utf-8");
    runHook({ DUNCAN_ROOT: root });
    await writeFile(join(root, "workspaces", "work", "memory", "rules", "plain-labels.md"), ruleText("plain-labels"), "utf-8");
    const out = runHook({ DUNCAN_ROOT: root });
    expect(out.startsWith(".ai/rules.md changed after this session read it, and is made again. Act on these as they are now:\n- added: ")).toBe(true);
    expect(out).toContain("The line of plain-labels.");
    expect(readFileSync(join(root, ".ai", "rules.md"), "utf-8")).toContain("The line of plain-labels.");
    expect(runHook({ DUNCAN_ROOT: root }).startsWith(".ai/rules.md")).toBe(false);
  });

  withBuild("says all of it together, in order", async () => {
    await withRules();
    await delegatingCli();
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md\n@.ai/rules.md\n", "utf-8");
    await writeFile(join(root, "rules-settings.yaml"), "off: [short-answers]\n", "utf-8");
    await writeFile(join(root, "workspaces", "work", "memory", "rules", "no-level.md"), ruleText("no-level", ""), "utf-8");
    const lines = runHook({ DUNCAN_ROOT: root }).split("\n\n")[0].split("\n");
    expect(lines.map((line) => line.split(":")[0])).toEqual([
      "The checked rules hold nothing here",
      "Rules off on this install, by the owner's rules-settings.yaml",
      "Rule files that could not be read, so what they say does not hold",
      ".ai/rules.md was missing, so this session was given none of the rules always present. It is made now",
    ]);
  });

  withBuild("leaves the core rules to the sheet where the root's init file loads it, and gives the titles the room", async () => {
    await withRules();
    await holdingSettings();
    await delegatingCli();
    expect(runHook({ DUNCAN_ROOT: root })).toContain("## Core rules: workspace work");
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md\r\n@.ai/rules.md\r\n", "utf-8");
    const out = runHook({ DUNCAN_ROOT: root });
    expect(out).not.toContain("Core rules");
    expect(out).toContain("Short answers");
  });

  withBuild("gives a rule for the main session alone whole, at a start and after the conversation was shortened, and the titles what is left", async () => {
    await withRules();
    await holdingSettings();
    await delegatingCli();
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md\n@.ai/rules.md\n", "utf-8");
    await writeFile(join(root, "workspaces", "work", "memory", "rules", "plain-letters.md"), ruleText("plain-letters", "level: always\nfor: main-session\n"), "utf-8");
    runHook({ DUNCAN_ROOT: root });
    for (const source of ["startup", "compact", "clear"]) {
      const out = runHook({ DUNCAN_ROOT: root }, startInput(source));
      expect(out.startsWith("Rules for the main session alone, 1 in all. Act on each line as it stands; no agent you start is given them, and .ai/rules.md does not hold them:\n- The line of plain-letters.\n\n")).toBe(true);
      expect(out).toContain("Short answers");
    }
    expect(readFileSync(join(root, ".ai", "rules.md"), "utf-8")).not.toContain("plain-letters");
    for (let index = 0; index < 40; index++) await writeFile(join(root, "workspaces", "work", "memory", "rules", `long-${index}.md`), ruleText(`long-${index}`, "level: always\nfor: main-session\n").replace(`The line of long-${index}.`, "x".repeat(190)), "utf-8");
    const full = runHook({ DUNCAN_ROOT: root });
    expect(full).toContain("did not fit here, so this session lacks them: ");
    expect(full.length).toBeLessThan(10_000);
  });

  it("names the files of the rules for the main session alone where the engine cannot give them", async () => {
    await withRules();
    await writeFile(join(root, "workspaces", "work", "memory", "rules", "plain-letters.md"), ruleText("plain-letters", "level: always\nfor: main-session\n"), "utf-8");
    expect(runHook()).toContain(`Tell the person before any work.\nThe rules for the main session alone could not be given here: read the rule line of each of these files before any work: ${join(root, "workspaces", "work", "memory", "rules", "plain-letters.md")}.\n\n`);
  });

  it("says that nothing holds without node, and without a build", async () => {
    await withRules();
    const bin = await mkdtemp(join(tmpdir(), "load-memory-no-node-"));
    for (const program of ["bash", "dirname", "sed", "head", "cat", "awk", "grep", "sort", "tr"]) {
      const found = execFileSync("bash", ["-c", `command -v ${program} || true`], { encoding: "utf-8" }).trim();
      if (found !== "") await symlink(found, join(bin, program));
    }
    expect(runHook({ PATH: bin }).startsWith(nothingHolds("node cannot be found"))).toBe(true);
    await rm(bin, { recursive: true, force: true });
    expect(runHook().startsWith(NOT_BUILT)).toBe(true);
  });

  withBuild("says a rule that is off first, ahead of the core rules", async () => {
    await withRules();
    await writeFile(join(root, "rules-settings.yaml"), "off: [short-answers]\n", "utf-8");
    await holdingSettings();
    await delegatingCli();
    const out = runHook({ DUNCAN_ROOT: root });
    expect(out.startsWith("Rules off on this install, by the owner's rules-settings.yaml: short-answers. They hold nothing here.\n\n## Core rules: workspace work\n")).toBe(true);
    expect(out).toContain("Short answers");
  });

  withBuild("says a rule file that cannot be read, with its fault", async () => {
    await withRules();
    await writeFile(join(root, "workspaces", "work", "memory", "rules", "no-level.md"), ruleText("no-level", ""), "utf-8");
    await delegatingCli();
    expect(runHook({ DUNCAN_ROOT: root })).toContain("Rule files that could not be read, so what they say does not hold: workspaces/work/memory/rules/no-level.md (level: is missing). rules-status says more.\n\n## Core rules");
  });
});

describe("workspace mode without a built CLI", () => {
  it("prints each workspace's index under a heading naming the workspace and its boundary", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    const out = runHook();
    expect(out).toContain("## Memory index: workspace work (boundary: never-leaves)");
    expect(out).toContain("find it in workspaces/work/memory/MEMORY.md and read its file.");
    expect(out).toContain("## Memory index: workspace life (boundary: may-sync)");
    expect(out).toContain("find it in workspaces/life/memory/MEMORY.md and read its file.");
    expect(out.indexOf("workspace work")).toBeLessThan(out.indexOf("workspace life"));
    expect(out).toContain("- Short answers\n");
    expect(out).toContain("- Portal copy\n");
    expect(out).toContain("- Quiet hours\n");
    // Each index sits under its own heading, as titles.
    expect(out.indexOf("- Quiet hours")).toBeGreaterThan(out.indexOf("workspace life"));
    expect(out.indexOf("- Short answers")).toBeLessThan(out.indexOf("workspace life"));
    expect(out).not.toContain("keep replies short");
  });

  it("stays within what a host shows in full, and an index that overflows cannot crowd out the next", async () => {
    await workspaceRoot({ work: BIG_INDEX, life: LIFE_INDEX });
    const out = runHook();
    expect(out.length).toBeLessThan(10000);
    expect(out).toContain("- Quiet hours\n");
    expect(out).toContain("(more in the index)\n");
    // Cut at a line end, never mid-title.
    const lastBeforeNote = out.split("\n(more in the index)")[0].split("\n").pop();
    expect(lastBeforeNote).toMatch(/^- A rule with a fairly long title, number \d+$/);
  });

  it("prints every title when they all fit, however unevenly the workspaces share them", async () => {
    const lopsided = `# Memory index\n\n${Array.from({ length: 150 }, (_, n) => `- [A rule with a fairly long title, number ${n}](feedback_rule_${n}.md) — its detail\n`).join("")}`;
    await workspaceRoot({ work: lopsided, life: LIFE_INDEX });
    const out = runHook();
    expect(out.length).toBeLessThan(10000);
    expect(out).toContain("number 149\n");
    expect(out).not.toContain("(more in the index)");
  });

  it("succeeds when only one workspace has an index, and prints that one", async () => {
    await workspaceRoot({ life: LIFE_INDEX });
    const out = runHook();
    expect(out).toContain("workspace life (boundary: may-sync)");
    expect(out).toContain("- Quiet hours\n");
    expect(out).not.toContain("workspace work");
  });

  it("prints nothing but that the rules hold nothing, and succeeds, when no workspace has an index", async () => {
    await workspaceRoot({});
    expect(runHook()).toBe(NOT_BUILT);
  });

  it("does not read the legacy assistant/memory once instance.yaml is mounted", async () => {
    await workspaceRoot({});
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), "- [Old](old.md) — not mounted\n", "utf-8");
    expect(runHook()).toBe(NOT_BUILT);
  });

  it("reads quoted values, comments and CRLF line endings in instance.yaml", async () => {
    await workspaceRoot(
      { work: WORK_INDEX, life: LIFE_INDEX },
      '# the instance\r\nversion: 1\r\ndefault: "work"\r\nworkspaces:\r\n  - name: "work"\r\n    path: \'workspaces/work\' # the first\r\n  - path: workspaces/life\r\n    name: life\r\nengine:\r\n  version: 1.0.0\r\n',
    );
    const out = runHook();
    expect(out).toContain("workspace work (boundary: never-leaves)");
    expect(out).toContain("workspace life (boundary: may-sync)");
  });

  it("never reads a path that leaves the root", async () => {
    await workspaceRoot(
      { work: WORK_INDEX },
      "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: out\n    path: ../elsewhere\n  - name: abs\n    path: /etc\n",
    );
    const out = runHook();
    expect(out).toContain("workspace work");
    expect(out).not.toContain("workspace out");
    expect(out).not.toContain("workspace abs");
  });

  it("stays fail-open when the built CLI is broken", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    await brokenCli();
    const out = runHook();
    expect(out).toContain("workspace work (boundary: never-leaves)");
    expect(out).toContain("workspace life (boundary: may-sync)");
  });
});

describe("workspace mode with the built CLI", () => {
  withBuild("prints recall's labelled output for every workspace, scoped to the global core", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    await delegatingCli();
    const out = runHook({ DUNCAN_ROOT: root });
    expect(out).toContain("## Memory index: workspace work (boundary: never-leaves)");
    expect(out).toContain("## Memory index: workspace life (boundary: may-sync)");
    expect(out).toContain("- Short answers\n");
    expect(out).toContain("- Quiet hours\n");
    // acme-portal is a project of the work workspace, so its memory is not part of the global core.
    expect(out).not.toContain("Portal copy");
    expect(out).toContain("_Project-scoped memories load on demand:_");
  });

  withBuild("stays within what a host shows in full, and counts what it left out", async () => {
    await workspaceRoot({ work: BIG_INDEX, life: LIFE_INDEX });
    await delegatingCli();
    const out = runHook({ DUNCAN_ROOT: root });
    expect(out.length).toBeLessThan(10000);
    expect(out).toContain("- Quiet hours\n");
    expect(out).toMatch(/\(\d+ more in the index\)/);
  });
});

describe("plans whose looks wait for the person", () => {
  /** A milestone of the work workspace's project, built at the day given; settled when a day of the yes is given. */
  async function builtPlan(name: string, day: string, settledOn?: string): Promise<void> {
    const folder = join(root, "workspaces", "work", "projects", "acme-portal", "state", "milestones");
    await mkdir(folder, { recursive: true });
    const looks = "    - outcome: the form reads well\n      open: docs/form.md\n      see: one field per line\n";
    await writeFile(join(folder, `${name}.yaml`), `milestone: ${name}\ntasks: {}\nbuilt:\n  at: ${day}T10:00:00.000Z\n  looks:\n${looks}${settledOn === undefined ? "" : `  settledOn: ${settledOn}\n`}`, "utf-8");
  }
  const waitingPart = (out: string): string => out.split("\n\n").find((part) => part.startsWith("Plans built whose looks wait")) ?? "";

  withBuild("names each in one line at the start, and not one the person said yes to", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    await builtPlan("signup-form", "2026-12-01");
    await builtPlan("price-list", "2026-12-02");
    await builtPlan("old-page", "2026-11-01", "2026-11-03");
    await delegatingCli();
    expect(waitingPart(runHook({ DUNCAN_ROOT: root }))).toBe(
      [
        "Plans built whose looks wait for the person: tell the person. complete on one shows its looks and the yes to give.",
        "- price-list (project acme-portal): 1 look, built 2026-12-02",
        "- signup-form (project acme-portal): 1 look, built 2026-12-01",
      ].join("\n"),
    );
  });

  withBuild("keeps its limit and the start's, and counts the plans that do not fit", async () => {
    await workspaceRoot({ work: BIG_INDEX, life: LIFE_INDEX });
    for (let number = 0; number < 80; number += 1) await builtPlan(`plan-${String(number).padStart(2, "0")}`, "2026-12-01");
    await delegatingCli();
    const out = runHook({ DUNCAN_ROOT: root });
    const part = waitingPart(out);
    expect(out.length).toBeLessThan(10000);
    expect(part.length).toBeLessThanOrEqual(1500);
    const named = part.split("\n").filter((line) => line.startsWith("- plan-")).length;
    expect(part.split("\n").pop()).toBe(`- and ${80 - named} more plans: ./duncan looks '{}' lists them all.`);
    expect(named).toBeGreaterThan(0);
  });
});

describe("an install with the engine in its own folder", () => {
  const engine = (): string => join(root, "engine", "1.0.0");

  async function installEngine(withCli: boolean): Promise<string> {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    const hooks = installHooks(engine());
    if (withCli) {
      await mkdir(join(engine(), "mcp-server", "dist"), { recursive: true });
      await writeFile(join(engine(), "mcp-server", "dist", "cli.js"), `import(${JSON.stringify(pathToFileURL(builtCommand()).href)});\n`, "utf-8");
    }
    return join(hooks, "load-memory.sh");
  }

  const runFromEngine = (script: string): string =>
    execFileSync("bash", [script], { encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });

  it("prints the titles of the root's workspaces from the hook inside the engine folder", async () => {
    const out = runFromEngine(await installEngine(false));
    expect(out).toContain("## Memory index: workspace work (boundary: never-leaves)");
    expect(out).toContain("- Short answers");
    expect(out).toContain("- Quiet hours");
  });

  withBuild("runs the engine's own command on the root and names it as read from the root", async () => {
    const out = runFromEngine(await installEngine(true));
    expect(out).toContain("Short answers");
    expect(out).toContain("`node engine/1.0.0/mcp-server/dist/cli.js recall ");
  });
});

describe("how the session started", () => {
  /** A CLI that notes each call beside it before handing it to the built one. */
  async function notingCli(): Promise<string> {
    const calls = join(root, "cli-calls.txt");
    await mkdir(join(root, "mcp-server", "dist"), { recursive: true });
    await writeFile(join(root, "mcp-server", "dist", "cli.js"), `require("node:fs").appendFileSync(${JSON.stringify(calls)}, process.argv[2] + "\\n"); import(${JSON.stringify(pathToFileURL(builtCommand()).href)});\n`, "utf-8");
    return calls;
  }

  it("prints nothing when the run continues a conversation, or copies one", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    expect(runHook()).toContain("## Memory index: workspace work");
    expect(runHook({}, startInput("resume"))).toBe("");
    expect(runHook({}, startInput("fork"))).toBe("");
    expect(runHook({}, JSON.stringify({ hook_event_name: "SessionStart", source: "resume" }, null, 2))).toBe("");
  });

  withBuild("does none of the work of a start when it continues one: the CLI is not called", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    const calls = await notingCli();
    expect(runHook({ DUNCAN_ROOT: root }, startInput("resume"))).toBe("");
    expect(existsSync(calls)).toBe(false);
    expect(runHook({ DUNCAN_ROOT: root }, startInput("startup"))).toContain("## Memory index: workspace work");
    expect(readFileSync(calls, "utf-8")).toContain("recall");
  });

  it("prints at a start, after a compaction, after a clear and on an input it cannot read exactly what it prints with no input", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    const today = runHook();
    expect(today).toContain("- Quiet hours");
    for (const input of [startInput("startup"), startInput("compact"), startInput("clear"), "not a hook's input", "", JSON.stringify({ hook_event_name: "SessionStart" }), JSON.stringify({ session_title: 'about "source": "resume"', source: "startup" })]) {
      expect([input, runHook({}, input)]).toEqual([input, today]);
    }
  });

  withBuild("prints the same through the built CLI at a start and after a compaction as with no input", async () => {
    await workspaceRoot({ work: WORK_INDEX, life: LIFE_INDEX });
    await delegatingCli();
    const today = runHook({ DUNCAN_ROOT: root });
    expect(today).toContain("_Project-scoped memories load on demand:_");
    expect(runHook({ DUNCAN_ROOT: root }, startInput("startup"))).toBe(today);
    expect(runHook({ DUNCAN_ROOT: root }, startInput("compact"))).toBe(today);
  });

  it("is silent on a continued conversation in legacy mode too, and prints as today at its start", async () => {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), LIFE_INDEX, "utf-8");
    expect(runHook({}, startInput("resume"))).toBe("");
    expect(runHook({}, startInput("startup"))).toBe(runHook());
  });
});

describe("legacy mode", () => {
  it("prints the one index under the old header when the CLI is not built", async () => {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), LIFE_INDEX, "utf-8");
    expect(runHook()).toBe(
      NOT_BUILT +
      [
        "## Operator memory index — assistant/memory/MEMORY.md",
        "Titles only. When one bears on the task, find it in assistant/memory/MEMORY.md and read its file.",
        "",
        "- Quiet hours",
        "",
      ].join("\n"),
    );
  });

  it("prints nothing but that the rules hold nothing, and succeeds, with no index", () => {
    expect(runHook()).toBe(NOT_BUILT);
  });

  withBuild("prints the titles of recall's global core through the built CLI", async () => {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await mkdir(join(root, "domains", "it", "projects", "acme-portal"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), WORK_INDEX, "utf-8");
    await holdingSettings();
    await delegatingCli();
    expect(runHook({ DUNCAN_ROOT: root })).toBe(
      [
        "## Operator memory index — assistant/memory/MEMORY.md",
        "Titles only. When one bears on the task, find it in assistant/memory/MEMORY.md and read its file.",
        "",
        "- Short answers",
        "",
        "_Project-scoped memories load on demand:_ `node mcp-server/dist/cli.js recall '{\"project\":\"<name>\"}'`",
        "",
      ].join("\n"),
    );
  });

  it("keeps its fallback text in the shipped script", () => {
    const source = readFileSync(hook, "utf-8");
    expect(source).toContain('echo "## Operator memory index — assistant/memory/MEMORY.md"');
  });
});

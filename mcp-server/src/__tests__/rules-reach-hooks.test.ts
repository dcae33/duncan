import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

// host-settings -> utils/files -> config (import.meta).
jest.mock("../config.js", () => ({ loadConfig: () => ({}) }));

import { claudeAdapter } from "../models/claude-adapter";
import { makeReviewerCopy } from "../review/copy";
import { readEvents } from "../rules/events";
import { layPointers } from "../rules/reach";
import { SHEET_FILE, writeSheet } from "../rules/sheet";
import { generateHostSettings } from "../self-improving/host-settings";
import { at, message, prompt, text, usage, writeLines } from "./helpers/claude-transcript";
import { hasBuild, installEngineFolder, installHooks } from "./helpers/hook-fixture";
import { treeRoot } from "./helpers/install-fixture";

/** The hooks of a codebase's own settings, each started as the host starts it there: by a shell, in the folder, told the folder as the project. */

const LOCAL_SETTINGS = join(".claude", "settings.local.json");
const SHARED_SETTINGS = join(".claude", "settings.json");
const SIGN = "—";
const SHIPPED_RULES = ["git-is-the-persons.md", "memory-needs-a-yes.md"];

let base: string;
let root: string;
let codebase: string;

type Groups = { matcher?: string; hooks: { command: string }[] }[];

const git = (folder: string, ...words: string[]): SpawnSyncReturns<string> => {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return spawnSync("git", ["-c", "user.name=A", "-c", "user.email=a@example.com", ...words], { cwd: folder, encoding: "utf-8", env: { ...own, HOME: base, GIT_CONFIG_NOSYSTEM: "1" } });
};
const seenByGit = (folder: string): string => git(folder, "status", "--short", "--untracked-files=all").stdout;
const put = (path: string, content: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const copyShippedRules = (folder: string): void => SHIPPED_RULES.forEach((name) => put(join(folder, "domains", "it", "rules", name), readFileSync(join(treeRoot, "domains", "it", "rules", name), "utf-8")));

function makeRepository(name: string, files: Record<string, string> = { "README.md": "Orders\n" }): string {
  const folder = join(root, "codebases", name);
  mkdirSync(folder, { recursive: true });
  git(folder, "init", "--initial-branch=trunk");
  for (const [file, content] of Object.entries(files)) put(join(folder, file), content);
  git(folder, "add", "--all", "--force");
  git(folder, "commit", "--message", "Start");
  return folder;
}

const putRule = (name: string, line: string, level: string): void =>
  put(join(root, "workspaces", "home", "memory", "rules", `${name}.md`), `---\nname: ${name}\nrule: ${line}\n${level}\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`);

interface Ran {
  stdout: string;
  status: number | null;
}

/** Every hook the folder's settings name for the event, in their order, each with what it printed. */
function hostRuns(folder: string, event: string, input: Record<string, unknown>, settings: string): Ran[] {
  const { hooks } = JSON.parse(readFileSync(join(folder, settings), "utf-8")) as { hooks: Record<string, Groups> };
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "CLAUDE_CONFIG_DIR" && name !== "DUNCAN_ROOT"));
  return (hooks[event] ?? [])
    .filter((group) => group.matcher === undefined || new RegExp(`^(?:${group.matcher})$`).test(String(input.tool_name)))
    .flatMap((group) => group.hooks)
    .map(({ command }) =>
      spawnSync("sh", ["-c", command], {
        cwd: folder,
        encoding: "utf-8",
        env: { ...inherited, HOME: base, TMPDIR: base, CLAUDE_PROJECT_DIR: folder },
        input: JSON.stringify({ session_id: "s1", cwd: folder, hook_event_name: event, ...input }),
      }),
    );
}
const said = (folder: string, event: string, input: Record<string, unknown>, settings = LOCAL_SETTINGS): string[] => hostRuns(folder, event, input, settings).map(({ stdout }) => stdout).filter((stdout) => stdout !== "");
const step = (folder: string, tool: string, input: Record<string, unknown>, settings = LOCAL_SETTINGS): string[] => said(folder, "PreToolUse", { tool_name: tool, tool_input: input, tool_use_id: "t1" }, settings);
const refusals = (answers: string[]): string[] =>
  answers
    .map((answer) => (JSON.parse(answer) as { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput)
    .filter((answer) => answer.permissionDecision === "deny")
    .map((answer) => answer.permissionDecisionReason ?? "");

const START = { source: "startup" };
const PUSH = { command: "git push origin trunk" };

(hasBuild ? describe : describe.skip)("a session started in a codebase", () => {
  beforeEach(async () => {
    base = mkdtempSync(join(tmpdir(), "rules-reach-hooks-"));
    root = join(base, "install");
    installEngineFolder(root);
    const engineDir = join(root, "engine", "1.0.0");
    copyShippedRules(engineDir);
    put(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\nengine:\n  version: 1.0.0\n");
    put(join(root, "CLAUDE.md"), `@AGENTS.md\n\n@${SHEET_FILE}\n`);
    put(join(root, "workspaces", "home", "memory", "MEMORY.md"), "- [Orders are counted once](orders.md)\n");
    putRule("short-answers", "Answers stay short.", "level: always");
    putRule("page-text", "A page's text is plain.", 'applies: when a page is written\nlevel: moment\nwhen: { changes: ["*.html"] }');
    putRule("no-dash", "No long dash.", `level: checked\ncheck: { kind: text, conversation: true, files: ["*.md"], signs: ["${SIGN}"] }\nacts: refuse\ninstead: Use a comma.`);
    writeSheet({ rootDir: root, engineDir });
    await generateHostSettings(root, engineDir);
    codebase = makeRepository("orders");
    layPointers(codebase, root);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it("is told first that it belongs at the root, then the sheet, then what a start at the root says", () => {
    const [below, ...rest] = said(codebase, "SessionStart", START);
    expect(below).toBe(
      `This session was started in ${codebase} and not at Duncan's root, ${root}, where a session of Duncan belongs. Tell the person so before any work. Every path and every command that Duncan names is read from the root.\n\n${readFileSync(join(root, SHEET_FILE), "utf-8").trimEnd()}\n`,
    );
    expect(below).toContain("- Answers stay short.");
    expect(rest).toEqual(said(root, "SessionStart", START, SHARED_SETTINGS));
    expect(rest.join("")).toContain("Orders are counted once");
    expect(said(codebase, "SessionStart", { source: "resume" })).toEqual([]);
  });

  it("is given a long sheet as far as a hook's text goes, with how many lines are left and where", () => {
    for (let index = 0; index < 120; index++) putRule(`long-${index}`, `Rule ${index} of many, ${"word ".repeat(20).trim()}.`, "level: always");
    writeSheet({ rootDir: root, engineDir: join(root, "engine", "1.0.0") });
    const [below] = said(codebase, "SessionStart", START);
    expect(below.length).toBeLessThan(10_000);
    const sheet = readFileSync(join(root, SHEET_FILE), "utf-8").split("\n").filter((line) => line !== "");
    const given = below.split("\n").filter((line) => sheet.includes(line));
    expect(below).toContain(`\n(${sheet.length - given.length} more lines of these rules do not fit here: read ${join(root, SHEET_FILE)} before any work)\n`);
    expect(given.length).toBeGreaterThan(50);
  });

  it("is not given the sheet a second time where the person let the host load the root's files there", () => {
    const answered = (isAllowed: boolean): void => put(join(base, ".claude.json"), JSON.stringify({ projects: { [codebase]: { hasClaudeMdExternalIncludesApproved: isAllowed } } }));
    answered(true);
    const [below] = said(codebase, "SessionStart", START);
    expect(below).toContain("where a session of Duncan belongs");
    expect(below).not.toContain("Answers stay short.");
    answered(false);
    expect(said(codebase, "SessionStart", START)[0]).toContain("Answers stay short.");
  });

  describe("further down, in a worktree or in a repository inside it", () => {
    const hostFile = (): string => join(base, ".claude.json");
    const allowedUnder = (folder: string): void => put(hostFile(), JSON.stringify({ projects: { [folder]: { hasClaudeMdExternalIncludesApproved: true } } }));
    /** What the first run of the start's hook prints in a folder, by the settings of the codebase or worktree it belongs to. */
    const startIn = (folder: string, top = folder): string => said(folder, "SessionStart", START, join(relative(folder, top), LOCAL_SETTINGS))[0];
    const SHEET_LINE = "Answers stay short.";
    let below: string;
    let worktree: string;
    beforeEach(() => {
      below = join(codebase, "src", "orders");
      mkdirSync(below, { recursive: true });
      worktree = join(root, "codebases", ".worktrees", "orders");
      git(codebase, "worktree", "add", worktree);
      mkdirSync(join(worktree, "src"));
      layPointers(worktree, root);
    });

    it("is not given the sheet a second time once the host keeps the yes under the repository's top", () => {
      const places = (): string[] => [startIn(below, codebase), startIn(worktree), startIn(join(worktree, "src"), worktree)];
      for (const given of places()) expect(given).toContain(SHEET_LINE);
      allowedUnder(codebase);
      for (const given of places()) {
        expect(given).toContain("where a session of Duncan belongs");
        expect(given).not.toContain(SHEET_LINE);
      }
    });

    it.each<[string, () => void]>([
      ["the yes lies under the folder itself, where the host does not look", () => allowedUnder(below)],
      ["the yes lies under another folder", () => allowedUnder(root)],
      ["the host's file knows no folder", () => put(hostFile(), "{}")],
      ["the host's file is not valid", () => put(hostFile(), "{ no JSON")],
      ["the host's file is missing", () => undefined],
      ["the repository cannot be told", () => {
        allowedUnder(codebase);
        rmSync(join(codebase, ".git", "HEAD"));
      }],
    ])("is given the sheet when %s", (_name, make) => {
      make();
      expect(startIn(below, codebase)).toContain(SHEET_LINE);
    });

    it("is given the sheet in a repository inside a codebase whose yes is the outer one's", () => {
      const inside = join(codebase, "vendor", "parts");
      mkdirSync(inside, { recursive: true });
      git(inside, "init");
      layPointers(inside, root);
      allowedUnder(codebase);
      expect(startIn(inside)).toContain(SHEET_LINE);
      allowedUnder(inside);
      expect(startIn(inside)).not.toContain(SHEET_LINE);
    });
  });

  it("is refused a push and a write to a workspace's memory, and told a rule at its step", () => {
    expect(refusals(step(codebase, "Bash", PUSH))).toEqual([expect.stringContaining('"git-is-the-persons"')]);
    expect(refusals(step(codebase, "Write", { file_path: "../../workspaces/home/memory/fact.md", content: "A fact" }))).toEqual([expect.stringContaining('"memory-needs-a-yes"')]);
    expect(step(codebase, "Write", { file_path: "index.html", content: "<p>Orders</p>" }).join("")).toContain("A page's text is plain.");
    expect(step(codebase, "Read", { file_path: "README.md" })).toEqual([]);
    expect(readEvents(root).events.map(({ kind, rule }) => `${kind} ${rule}`)).toEqual(["refused git-is-the-persons", "refused memory-needs-a-yes", "said page-text"]);
  });

  it("is told of a breach a shell step wrote", () => {
    const shell = { tool_name: "Bash", tool_input: { command: "cp draft.txt notes.md" }, tool_use_id: "t2" };
    said(codebase, "PreToolUse", shell);
    writeFileSync(join(codebase, "notes.md"), `Orders ${SIGN} all`);
    expect(said(codebase, "PostToolUse", { ...shell, tool_response: {} }).join("")).toContain("no-dash");
  });

  it("is told of a slip in its message at the next prompt, and every record is at the root", async () => {
    const before = seenByGit(codebase);
    const transcript = join(base, "records", "s1.jsonl");
    const session = { sessionId: "s1" };
    await writeLines(transcript, [prompt(session, at(0)), ...message(session, at(1), "m1", usage(1, 0, 0, 1), [text(`It works ${SIGN} mostly.`)])]);
    expect(hostRuns(codebase, "Stop", { transcript_path: transcript, stop_hook_active: false }, LOCAL_SETTINGS).map(({ status }) => status)).toEqual([0, 0, 0]);
    expect(said(codebase, "UserPromptSubmit", { prompt: "Go on." }).join("")).toContain("no-dash");
    expect(readEvents(root).events.map((event) => `${event.kind} ${event.rule} ${event.step}`)).toEqual(["broken no-dash message", "said no-dash prompt"]);
    expect(seenByGit(codebase)).toBe(before);
    expect([existsSync(join(codebase, "assistant")), existsSync(join(codebase, ".ai"))]).toEqual([false, false]);
  });

  it("is held the same in a worktree", () => {
    const worktree = join(root, "codebases", ".worktrees", "orders");
    git(codebase, "worktree", "add", worktree);
    layPointers(worktree, root);
    expect(said(worktree, "SessionStart", START)[0]).toContain(`This session was started in ${worktree} `);
    expect(refusals(step(worktree, "Bash", PUSH))).toHaveLength(1);
  });

  it("that is a root of its own is refused a step once, by its own hook", () => {
    const own = makeRepository("product", { [SHARED_SETTINGS]: readFileSync(join(treeRoot, SHARED_SETTINGS), "utf-8") });
    installHooks(own);
    symlinkSync(join(treeRoot, "mcp-server"), join(own, "mcp-server"));
    copyShippedRules(own);
    layPointers(own, root);
    const settings = [SHARED_SETTINGS, LOCAL_SETTINGS].filter((file) => existsSync(join(own, file)));
    expect(settings.flatMap((file) => refusals(step(own, "Bash", PUSH, file)))).toHaveLength(1);
  });

  it("that Duncan starts itself on a copy takes neither the files nor the hooks", async () => {
    const copy = await makeReviewerCopy(codebase, join(base, "copy"));
    expect(Object.keys(copy.state)).toEqual(["README.md"]);
    const words = claudeAdapter.sessionTools("/guard.sh").arguments;
    // Neither the project's nor the local files of the folder, the pointers among them.
    expect(words.slice(words.indexOf("--setting-sources"))).toEqual(["--setting-sources", "user"]);
  });
});

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { layPointersInCodebases } from "../rules/reach";
import { hasBuiltCommand } from "./helpers/built-command";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

/** Every codebase of an install given its pointers by the built command, as an install, an upgrade and a start run it. */

const INSTRUCTIONS = "CLAUDE.local.md";
const SETTINGS = ".claude/settings.local.json";

let install: InstallFixture;

const git = (folder: string, ...words: string[]): SpawnSyncReturns<string> => {
  const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  return spawnSync("git", ["-c", "user.name=A", "-c", "user.email=a@example.com", ...words], { cwd: folder, encoding: "utf-8", env: { ...own, HOME: install.base, GIT_CONFIG_NOSYSTEM: "1" } });
};
const at = (...path: string[]): string => join(install.root, "codebases", ...path);

function makeRepository(name: string, files: Record<string, string> = { "README.md": "Orders\n" }): string {
  mkdirSync(at(name), { recursive: true });
  git(at(name), "init", "--initial-branch=trunk");
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(at(name, file)), { recursive: true });
    writeFileSync(at(name, file), text);
  }
  git(at(name), "add", "--all", "--force");
  git(at(name), "commit", "--message", "Start");
  return at(name);
}

const hasPointers = (folder: string): boolean[] => [INSTRUCTIONS, SETTINGS].map((file) => existsSync(join(folder, file)));
const seenByGit = (folder: string): string => git(folder, "status", "--short", "--branch", "--untracked-files=all").stdout;
/** The built command, run from the folder of the engine it belongs to. */
const run = (command: string, input?: unknown, engine = install.engineDir): { status: number | null; stdout: string; stderr: string } => install.runBuiltRaw(engine, command, input);

(hasBuiltCommand() ? describe : describe.skip)("the codebases of an install", () => {
  beforeEach(async () => {
    install = await makeInstallFixture("rules-reach-codebases-", [{ name: "home" }], { older: "1.0.0" });
    await install.addBuiltCommand();
  });
  afterEach(() => install.cleanup());

  it("are given the pointers by the command that makes the settings, a worktree among them, and git sees what it saw", () => {
    const [orders, api] = [makeRepository("orders"), makeRepository("billing/api")];
    const worktree = at(".worktrees", "orders", "fix");
    git(orders, "worktree", "add", worktree);
    const folders = [orders, api, worktree];
    const before = folders.map(seenByGit);
    const made = run("gen-init-files", undefined, install.olderDir);
    expect(made.stderr).toBe("");
    expect(JSON.parse(made.stdout)).toMatchObject({
      pointers: { folders: ["codebases/.worktrees/orders/fix", "codebases/billing/api", "codebases/orders"], refused: [] },
    });
    expect(folders.map(hasPointers)).toEqual(folders.map(() => [true, true]));
    expect(folders.map(seenByGit)).toEqual(before);
    expect(JSON.parse(run("gen-init-files", undefined, install.olderDir).stdout).pointers.changed).toEqual([]);
  });

  it("are named by an upgrade's dry run, which writes nothing, and led into the new engine folder by the upgrade", () => {
    const orders = makeRepository("orders");
    const dry = JSON.parse(run("upgrade").stdout) as { willWrite: string[] };
    expect(dry.willWrite).toContain("the way to the rules in each codebase (codebases/orders)");
    expect(hasPointers(orders)).toEqual([false, false]);
    run("gen-init-files", undefined, install.olderDir);
    expect(readFileSync(join(orders, SETTINGS), "utf-8")).toContain("engine/1.0.0/.claude/hooks/rules-guard.sh");
    const applied = JSON.parse(run("upgrade", { dryRun: false }).stdout) as { changed: string[] };
    expect(applied.changed).toContain(`codebases/orders/${SETTINGS}`);
    expect(readFileSync(join(orders, SETTINGS), "utf-8")).not.toContain("engine/1.0.0/");
  });

  it("that came since are given them at a session's start, which says each once", () => {
    makeRepository("orders");
    run("gen-init-files", undefined, install.olderDir);
    const start = (): string => run("rules-status", { short: true }, install.olderDir).stdout;
    expect(start()).not.toContain("codebases/");
    const since = makeRepository("invoices");
    expect(start()).toContain("Given the way to the rules at this start, for a session started there by mistake: codebases/invoices.\n");
    expect(hasPointers(since)).toEqual([true, true]);
    expect(start()).not.toContain("codebases/");
  });

  it("that cannot have them are named with the reason, and stop none of the others", () => {
    const tracked = makeRepository("a-shared", { [INSTRUCTIONS]: "Ours\n" });
    const orders = makeRepository("orders");
    const made = run("gen-init-files", undefined, install.olderDir);
    expect(made.status).toBe(0);
    const answer = JSON.parse(made.stdout) as { pointers: { folders: string[]; refused: { folder: string; why: string }[] }; notes: string[] };
    expect(answer.pointers).toMatchObject({ folders: ["codebases/orders"], refused: [{ folder: "codebases/a-shared", why: expect.stringContaining("CLAUDE.local.md tracked by its repository") }] });
    expect(answer.notes).toContainEqual(expect.stringMatching(/^The codebase codebases\/a-shared could not be given the way to the rules/));
    expect([hasPointers(orders), readFileSync(join(tracked, INSTRUCTIONS), "utf-8")]).toEqual([[true, true], "Ours\n"]);
    expect(run("rules-status", { short: true }, install.olderDir).stdout).toContain("The codebase codebases/a-shared could not be given the way to the rules");
  });

  it("whose files cannot be written are named too", () => {
    const orders = makeRepository("orders");
    run("gen-init-files", undefined, install.olderDir);
    mkdirSync(at("invoices", ".git"), { recursive: true });
    writeFileSync(at("invoices", ".claude"), "a file where the folder would be");
    const answer = layPointersInCodebases(install.root);
    expect(answer.folders).toEqual(["codebases/orders"]);
    expect(answer.refused).toEqual([{ folder: "codebases/invoices", why: "its files cannot be written from here (ENOTDIR)." }]);
    expect(hasPointers(orders)).toEqual([true, true]);
  });
});

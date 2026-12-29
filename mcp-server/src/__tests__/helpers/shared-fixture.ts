import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { commitFiles, git } from "./knowledge-fixture";
import { makeInstallFixture, type InstallFixture } from "./install-fixture";

/** An install whose invented bakery project keeps its pages in the repository of its code, run through the built command. */

export const PROJECT = "bakery-shop";
export const REPOSITORY = "bakery/shop-api";
export const DECISION = "decisions/2026-03-04-counter.md";

export const SLOTS = { topic: "pickup-slots", answer: "Ten minutes each.", facts: [{ says: "A pickup slot lasts ten minutes.", source: `${REPOSITORY}:src/slots.ts SLOT_MINUTES` }] };
export const MONEY = { topic: "payment", title: "How people pay", answer: "Only at the counter.", facts: [{ says: "Orders are paid at the counter.", source: DECISION }] };

export interface Answer {
  status: number | null;
  answer: Record<string, any>;
}

export interface SharedFixture {
  install: InstallFixture;
  /** The clone under codebases. */
  repository: string;
  /** The project's folder in its workspace. */
  own: string;
  run: (command: string, input: unknown) => Answer;
  propose: (pages: unknown[], more?: Record<string, unknown>) => Answer;
  keep: (proposal: Record<string, any>) => Answer;
  /** Propose and keep, both expected to go through. */
  write: (pages: unknown[], more?: Record<string, unknown>) => Record<string, any>;
  /** A working copy of the clone on a branch of its own, inside the install. */
  worktree: (branch: string) => string;
  /** Every file git would take in the repository or one of its copies, and what each holds. */
  takenBy: (top?: string) => Map<string, string>;
  cleanup: () => Promise<void>;
}

export const put = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf-8");
};

export async function makeSharedFixture(prefix: string, line = `**Shared pages**: ${REPOSITORY}`): Promise<SharedFixture> {
  const install = await makeInstallFixture(prefix);
  await install.addBuiltCommand();
  const own = join(install.root, "workspaces", "main", "projects", PROJECT);
  put(join(own, "project.md"), `# bakery-shop\n\n${line}\n\n## Vision\n\nBread before eight.\n`);
  put(join(own, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n");
  const repository = join(install.root, "codebases", REPOSITORY);
  mkdirSync(repository, { recursive: true });
  git(repository, ["init", "-q", "-b", "main"]);
  await commitFiles(repository, { "src/slots.ts": "export const SLOT_MINUTES = 10;\n", "src/ovens/start.ts": "export const start = 'by hand';\n" }, "First");
  put(join(repository, "docs", "project", "decisions", "2026-03-04-counter.md"), "# Money at the counter\n\n**Date**: 2026-03-04\n\nNobody pays on the web.\n");

  const run = (command: string, input: unknown): Answer => {
    const { status, stdout, stderr } = install.runBuiltRaw(install.engineDir, command, input);
    const text = status === 0 ? stdout : stderr;
    try {
      return { status, answer: JSON.parse(text) as Record<string, any> };
    } catch {
      return { status, answer: { error: text } };
    }
  };
  const propose = (pages: unknown[], more: Record<string, unknown> = {}): Answer => run("knowledge-propose", { project: PROJECT, pages, ...more });
  const keep = ({ name, mark }: Record<string, any>): Answer => run("keep", { name, mark, approved: true });
  const write = (pages: unknown[], more: Record<string, unknown> = {}): Record<string, any> => {
    const proposed = propose(pages, more);
    expect({ status: proposed.status, error: proposed.answer.error }).toEqual({ status: 0, error: undefined });
    const kept = keep(proposed.answer);
    expect({ status: kept.status, error: kept.answer.error }).toEqual({ status: 0, error: undefined });
    return proposed.answer;
  };
  const worktree = (branch: string): string => {
    const copy = join(install.root, "codebases", "bakery", ".worktrees", branch, "shop-api");
    git(repository, ["worktree", "add", "-q", "-b", branch, copy]);
    return copy;
  };
  const takenBy = (top: string = repository): Map<string, string> => {
    const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: top, encoding: "utf-8" });
    // git takes a link as the address it holds, not as what lies behind it.
    const content = (file: string): string => (lstatSync(file).isSymbolicLink() ? readlinkSync(file) : readFileSync(file, "utf-8"));
    return new Map(listed.split("\0").filter((name) => name !== "" && lstatSync(join(top, name), { throwIfNoEntry: false })?.isDirectory() === false).map((name) => [name, content(join(top, name))]));
  };
  return { install, repository, own, run, propose, keep, write, worktree, takenBy, cleanup: () => install.cleanup() };
}

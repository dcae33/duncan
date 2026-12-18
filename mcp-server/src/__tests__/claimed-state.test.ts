import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = mkdtempSync(join(tmpdir(), "claimed-state-"));

jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: ROOT, engineDir: ROOT, domain: "it", projectsDir: join(ROOT, "domains", "it", "projects"), codebasesDir: join(ROOT, "codebases") };
  },
}));

import { claimTaskCore, updateStatusCore } from "../commands/core";
import { keepClaimedState, type ClaimedState } from "../tasks/claimed-state";

const CODEBASES = join(ROOT, "codebases");
const run = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf-8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" } });

/** A repository with a commit, a staged change, an unstaged change, a new file and an ignored one. */
function repositoryWithWork(name: string): string {
  const dir = join(CODEBASES, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  run(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "build/\n");
  writeFileSync(join(dir, "src", "price.ts"), "export const price = 1;\n");
  writeFileSync(join(dir, "src", "tax.ts"), "export const tax = 1;\n");
  run(dir, "add", "-A");
  run(dir, "commit", "-q", "-m", "start");
  run(dir, "branch", "side");
  writeFileSync(join(dir, "src", "tax.ts"), "export const tax = 2;\n");
  run(dir, "add", "src/tax.ts");
  writeFileSync(join(dir, "src", "price.ts"), "export const price = 3;\n");
  writeFileSync(join(dir, "src", "other-task.ts"), "export const half = true;\n");
  mkdirSync(join(dir, "build"));
  writeFileSync(join(dir, "build", "out.js"), "built\n");
  return dir;
}

/** What the person sees of a repository: its files, its index, its refs, its stash and its status. */
function seen(dir: string): string {
  const files = (folder: string): string[] =>
    readdirSync(folder).flatMap((name) => (name === ".git" ? [] : statSync(join(folder, name)).isDirectory() ? files(join(folder, name)) : [`${join(folder, name)}:${readFileSync(join(folder, name), "utf-8")}`]));
  const index = createHash("sha1").update(readFileSync(join(dir, ".git", "index"))).digest("hex");
  return JSON.stringify([files(dir), index, run(dir, "for-each-ref"), run(dir, "stash", "list"), run(dir, "status", "--porcelain"), run(dir, "rev-parse", "HEAD")]);
}

const treeFile = (dir: string, tree: string, path: string): string | null => {
  try {
    return run(dir, "show", `${tree}:${path}`);
  } catch {
    return null;
  }
};

function writeProject(name: string): void {
  const projectDir = join(ROOT, "domains", "it", "projects", name);
  mkdirSync(join(projectDir, "plans"), { recursive: true });
  mkdirSync(join(projectDir, "state", "milestones"), { recursive: true });
  writeFileSync(join(projectDir, "project.md"), `# ${name}\n`);
  writeFileSync(
    join(projectDir, "plans", "20261201-prices.md"),
    "# prices\n\n## Phase 1: One\n\n- task: P1.1\n  name: Prices\n  files: [src/price.ts]\n  owner: backend\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: Prose.\n  verify: npm test\n  done: D.\n",
  );
}

afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

describe("the state kept at a claim", () => {
  it("holds the work not yet committed, also of another task, and leaves out what git ignores", async () => {
    const dir = repositoryWithWork("shop");
    const state = (await keepClaimedState(CODEBASES, "shop")) as Extract<ClaimedState, { repositories: unknown }>;
    expect(state.repositories).toHaveLength(1);
    const [kept] = state.repositories;
    expect(kept).toMatchObject({ path: "shop", commit: run(dir, "rev-parse", "HEAD").trim() });
    expect(treeFile(dir, kept.tree, "src/price.ts")).toBe("export const price = 3;\n");
    expect(treeFile(dir, kept.tree, "src/tax.ts")).toBe("export const tax = 2;\n");
    expect(treeFile(dir, kept.tree, "src/other-task.ts")).toBe("export const half = true;\n");
    expect(treeFile(dir, kept.tree, "build/out.js")).toBeNull();
  });

  it("leaves the files, the index, the branches and the stash as they were", async () => {
    const dir = repositoryWithWork("market");
    run(dir, "stash", "push", "-q", "--include-untracked", "-m", "parked");
    writeFileSync(join(dir, "src", "price.ts"), "export const price = 4;\n");
    run(dir, "add", "src/price.ts");
    writeFileSync(join(dir, "src", "new.ts"), "export const fresh = 1;\n");
    const before = seen(dir);
    await keepClaimedState(CODEBASES, "market");
    expect(seen(dir)).toBe(before);
  });

  it("keeps each repository of a codebase that holds several", async () => {
    mkdirSync(join(CODEBASES, "pair"), { recursive: true });
    const front = repositoryWithWork("pair/front");
    repositoryWithWork("pair/back");
    const state = (await keepClaimedState(CODEBASES, "pair")) as Extract<ClaimedState, { repositories: unknown }>;
    expect(state.repositories.map((entry) => entry.path).sort()).toEqual(["pair/back", "pair/front"]);
    expect(treeFile(front, state.repositories.find((entry) => entry.path === "pair/front")!.tree, "src/price.ts")).toBe("export const price = 3;\n");
  });

  it("says the proof will be tried once only where there is no codebase or no repository", async () => {
    expect(await keepClaimedState(CODEBASES, "nowhere")).toMatchObject({ once: "the project has no codebase at codebases/nowhere" });
    mkdirSync(join(CODEBASES, "loose"), { recursive: true });
    writeFileSync(join(CODEBASES, "loose", "notes.txt"), "x\n");
    expect(await keepClaimedState(CODEBASES, "loose")).toMatchObject({ once: "codebases/loose holds no git repository" });
  });
});

describe("a claim", () => {
  const milestoneFile = (project: string): string => readFileSync(join(ROOT, "domains", "it", "projects", project, "state", "milestones", "prices.yaml"), "utf-8");

  it("records the kept state, keeps the first one when claimed again, and lets it go when the task closes", async () => {
    const dir = repositoryWithWork("stall");
    writeProject("stall");
    await claimTaskCore({ project: "stall", milestone: "prices", taskId: "P1.1", plan: "20261201-prices.md" });
    const first = /tree: (\w+)/.exec(milestoneFile("stall"))?.[1];
    expect(first).toMatch(/^[0-9a-f]{40}$/);

    writeFileSync(join(dir, "src", "price.ts"), "export const price = 9;\n");
    await updateStatusCore({ project: "stall", milestone: "prices", taskId: "P1.1", status: "blocked", blocker: "waits" }, {});
    await updateStatusCore({ project: "stall", milestone: "prices", taskId: "P1.1", status: "in_progress" }, {});
    await claimTaskCore({ project: "stall", milestone: "prices", taskId: "P1.1" });
    expect(/tree: (\w+)/.exec(milestoneFile("stall"))?.[1]).toBe(first);

    await updateStatusCore({ project: "stall", milestone: "prices", taskId: "P1.1", status: "done" }, {});
    expect(milestoneFile("stall")).not.toContain("claimed");
  });

  it("says nothing of it at the claim of a project with no codebase, where it would say the same every time, and refuses nothing", async () => {
    writeProject("pamphlet");
    const result = await claimTaskCore({ project: "pamphlet", milestone: "prices", taskId: "P1.1", plan: "20261201-prices.md" });
    expect(result).toMatchObject({ status: "in_progress" });
    expect(result).not.toHaveProperty("proof");
  });
});

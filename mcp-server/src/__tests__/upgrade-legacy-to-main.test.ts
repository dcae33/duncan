import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadInstance } from "../workspaces/instance";
import { initWorkspace } from "../workspaces/init";
import { readEngineState, recordMigration } from "../upgrade/state";
import { runMigrations } from "../upgrade/registry";
import { MIGRATIONS } from "../upgrade/migrations/index";
import { legacyToMain, rewriteMentions } from "../upgrade/migrations/001-legacy-to-main";

let root: string;
const context = () => ({ rootDir: root, domain: "it" });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "upgrade-legacy-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text, "utf-8");
}

async function read(path: string): Promise<string> {
  return readFile(join(root, path), "utf-8");
}

async function exists(path: string): Promise<boolean> {
  return stat(join(root, path)).then(
    () => true,
    () => false,
  );
}

/** Every file under the root, relative, sorted: a snapshot to prove a dry run wrote nothing. */
async function listing(dir = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(`${path}/`, ...(await listing(path)));
    } else {
      found.push(`${path}:${await read(path).then((text) => text.length)}`);
    }
  }
  return found.sort();
}

/** A legacy install: two projects under domains/it/projects and personal files under assistant/. */
async function legacyTree(): Promise<void> {
  await put("domains/it/projects/README.md", "# Projects\nThe projects live in domains/it/projects/.\n");
  await put(
    "domains/it/projects/acme-portal/project.md",
    [
      "# Acme portal",
      "",
      "Specs are in domains/it/projects/acme-portal/specs/ and the plan notes in `./domains/it/projects/acme-portal/state/notes/`.",
      "The profile is assistant/profile.md and memory is assistant/memory/ (see assistant/memory/MEMORY.md).",
      "An absolute path /home/someone/repo/assistant/memory and a longer one, assistant/memory-old, stay as written.",
      "A sentence can end on assistant/tasks.md.",
      "",
    ].join("\n"),
  );
  await put("domains/it/projects/acme-portal/plans/20260101-first.yaml", "files:\n  - domains/it/projects/acme-portal/specs/a.md\n  - assistant/decisions/2026-01-01-pick.md\n");
  await put("domains/it/projects/acme-portal/state/notes/n.md", "Nothing to rewrite here.\n");
  await put("domains/it/projects/acme-portal/notes.txt", "A text file naming domains/it/projects/acme-portal stays untouched.\n");
  await put("domains/it/projects/garden/project.md", "# Garden\n");
  await put("assistant/README.md", "# Assistant\n");
  await put("assistant/profile.md", "# Profile\n\nMine. Tasks: assistant/tasks.md\n");
  await put("assistant/memory/MEMORY.md", "# Memory index\n\n- [Prefs](prefs.md): how I like it.\n");
  await put("assistant/memory/prefs.md", "Prefers short answers, see assistant/memory/MEMORY.md.\n");
  await put("assistant/decisions/2026-01-01-pick.md", "# Pick\n");
  await put("assistant/growth/goals.md", "# Goals\n\n## Active\n\n- Learn Rust\n");
  await put("assistant/growth/log.md", "# Log\n");
  await put("assistant/tasks.md", "# Tasks\n\n- Call the bank\n");
  await put("assistant/inbox/README.md", "# Inbox\n\nShipped text.\n");
  await put("assistant/inbox/note.md", "raw note\n");
  await put("assistant/journal/2026-01-01.md", "A day.\n");
  await put("assistant/reports/week.md", "A week.\n");
  // Operational data stays where it is.
  await put("assistant/activity/events.jsonl", '{"event":"x","path":"assistant/memory/prefs.md"}\n');
  await put("assistant/metrics/snapshots.jsonl", "{}\n");
  await put("assistant/night-shift/README.md", "# Night shift\n");
}

describe("rewriteMentions", () => {
  it("rewrites root-relative mentions and keeps a leading ./", () => {
    const { text, count } = rewriteMentions("See domains/it/projects/a/x.md, ./assistant/memory/, `assistant/profile.md`.", "it");
    expect(text).toBe("See workspaces/main/projects/a/x.md, ./workspaces/main/memory/, `workspaces/main/profile.md`.");
    expect(count).toBe(3);
  });

  it("leaves absolute paths, longer paths, other files and other domains alone", () => {
    const sample = "/srv/x/assistant/memory and ../assistant/memory and assistant/memory-old and assistant/memory.tmp and assistant/activity/e.jsonl and domains/finance/projects/z";
    expect(rewriteMentions(sample, "it")).toEqual({ text: sample, count: 0 });
  });

  it("uses the domain it is given", () => {
    expect(rewriteMentions("domains/finance/projects/z", "finance").text).toBe("workspaces/main/projects/z");
  });

  it("is idempotent", () => {
    const once = rewriteMentions("assistant/tasks.md and domains/it/projects", "it").text;
    expect(rewriteMentions(once, "it")).toEqual({ text: once, count: 0 });
  });
});

describe("migration 001, plan", () => {
  it("is registered for 1.0.0 with a description", () => {
    expect(MIGRATIONS.map((item) => item.id)).toEqual(["001-legacy-to-main"]);
    expect(legacyToMain.version).toBe("1.0.0");
    expect(legacyToMain.description).toMatch(/workspace named main/);
  });

  it("lists every move and rewrite and writes nothing", async () => {
    await legacyTree();
    const before = await listing();
    const operations = await legacyToMain.plan(context());
    expect(await listing()).toEqual(before);

    const moves = operations.filter((operation) => operation.kind === "move").map((operation) => `${operation.path} -> ${operation.to}`);
    expect(moves).toEqual(
      expect.arrayContaining([
        "domains/it/projects/acme-portal -> workspaces/main/projects/acme-portal",
        "domains/it/projects/garden -> workspaces/main/projects/garden",
        "assistant/profile.md -> workspaces/main/profile.md",
        "assistant/memory/MEMORY.md -> workspaces/main/memory/MEMORY.md",
        "assistant/memory/prefs.md -> workspaces/main/memory/prefs.md",
        "assistant/decisions/2026-01-01-pick.md -> workspaces/main/decisions/2026-01-01-pick.md",
        "assistant/growth/goals.md -> workspaces/main/growth/goals.md",
        "assistant/growth/log.md -> workspaces/main/growth/log.md",
        "assistant/tasks.md -> workspaces/main/tasks.md",
        "assistant/inbox/README.md -> workspaces/main/inbox/README.md",
        "assistant/inbox/note.md -> workspaces/main/inbox/note.md",
        "assistant/journal/2026-01-01.md -> workspaces/main/journal/2026-01-01.md",
        "assistant/reports/week.md -> workspaces/main/reports/week.md",
      ]),
    );
    // The shipped README of the projects folder and the operational data are not moved.
    expect(moves.join("\n")).not.toMatch(/README\.md -> workspaces\/main\/projects/);
    expect(moves.join("\n")).not.toMatch(/activity|metrics|night-shift/);

    expect(operations.filter((operation) => operation.kind === "create").map((operation) => operation.path)).toEqual(["workspaces/main", "instance.yaml"]);
    const rewrites = operations.filter((operation) => operation.kind === "rewrite").map((operation) => operation.path);
    expect(rewrites).toEqual(
      expect.arrayContaining([
        "workspaces/main/projects/acme-portal/project.md",
        "workspaces/main/projects/acme-portal/plans/20260101-first.yaml",
        "workspaces/main/profile.md",
        "workspaces/main/memory/prefs.md",
      ]),
    );
    expect(rewrites).not.toContain("workspaces/main/projects/acme-portal/notes.txt");
    expect(rewrites).not.toContain("workspaces/main/projects/acme-portal/state/notes/n.md");
    expect(operations.some((operation) => operation.kind === "conflict")).toBe(false);
  });
});

describe("migration 001, apply on a legacy tree", () => {
  it("ends as one workspace with the legacy paths empty and the mentions rewritten", async () => {
    await legacyTree();
    const outcome = await legacyToMain.apply(context());

    // One workspace, never-leaves, the default, and the engine can load it.
    const instance = loadInstance(root, "it");
    expect(instance.mode).toBe("instance");
    expect(instance.default).toBe("main");
    expect(instance.workspaces.map((workspace) => [workspace.name, workspace.sphere, workspace.boundary])).toEqual([["main", "main", "never-leaves"]]);

    // Every project and personal file is in the workspace.
    for (const path of [
      "projects/acme-portal/project.md",
      "projects/acme-portal/plans/20260101-first.yaml",
      "projects/acme-portal/state/notes/n.md",
      "projects/garden/project.md",
      "profile.md",
      "memory/MEMORY.md",
      "memory/prefs.md",
      "decisions/2026-01-01-pick.md",
      "growth/goals.md",
      "growth/log.md",
      "tasks.md",
      "inbox/README.md",
      "inbox/note.md",
      "journal/2026-01-01.md",
      "reports/week.md",
    ]) {
      expect(await exists(`workspaces/main/${path}`)).toBe(true);
    }
    // The legacy files replaced the skeleton's, they were not appended to it.
    expect(await read("workspaces/main/tasks.md")).toBe("# Tasks\n\n- Call the bank\n");
    expect(await read("workspaces/main/growth/goals.md")).toContain("Learn Rust");
    expect(await read("workspaces/main/inbox/README.md")).toContain("Shipped text.");

    // The legacy places are empty: projects holds only its README, and the personal items are gone.
    expect(await readdir(join(root, "domains/it/projects"))).toEqual(["README.md"]);
    for (const item of ["profile.md", "memory", "decisions", "growth", "tasks.md", "inbox", "journal", "reports"]) {
      expect(await exists(`assistant/${item}`)).toBe(false);
    }
    // Operational data stays under assistant/.
    expect((await readdir(join(root, "assistant"))).sort()).toEqual(["README.md", "activity", "metrics", "night-shift"]);
    expect(await read("assistant/activity/events.jsonl")).toContain("assistant/memory/prefs.md");

    // Mentions are rewritten in markdown and YAML; the rest is left as written.
    const project = await read("workspaces/main/projects/acme-portal/project.md");
    expect(project).toContain("workspaces/main/projects/acme-portal/specs/");
    expect(project).toContain("`./workspaces/main/projects/acme-portal/state/notes/`");
    expect(project).toContain("workspaces/main/profile.md");
    expect(project).toContain("workspaces/main/memory/");
    expect(project).toContain("workspaces/main/memory/MEMORY.md");
    expect(project).toContain("/home/someone/repo/assistant/memory and a longer one, assistant/memory-old, stay as written.");
    expect(project).toContain("can end on workspaces/main/tasks.md.");
    expect(await read("workspaces/main/projects/acme-portal/plans/20260101-first.yaml")).toBe(
      "files:\n  - workspaces/main/projects/acme-portal/specs/a.md\n  - workspaces/main/decisions/2026-01-01-pick.md\n",
    );
    expect(await read("workspaces/main/projects/acme-portal/notes.txt")).toContain("domains/it/projects/acme-portal");
    expect(await read("workspaces/main/profile.md")).toContain("workspaces/main/tasks.md");

    // The outcome names what changed and what is left to the operator; it never ran git.
    expect(outcome.changed).toEqual(expect.arrayContaining(["instance.yaml", "workspaces/main", "domains/it/projects/garden -> workspaces/main/projects/garden"]));
    expect(outcome.needsOperator.join("\n")).toMatch(/git -C workspaces\/main init/);
    expect(outcome.needsOperator.join("\n")).toMatch(/\/workspaces\//);
    expect(await exists("workspaces/main/.git")).toBe(false);
    expect(await exists(".git")).toBe(false);
  });

  it("does nothing the second time", async () => {
    await legacyTree();
    await legacyToMain.apply(context());
    const after = await listing();
    expect(await legacyToMain.plan(context())).toEqual([]);
    expect(await legacyToMain.apply(context())).toEqual({ changed: [], needsOperator: [] });
    expect(await listing()).toEqual(after);
  });

  it("creates an empty workspace in a legacy install that has nothing to move", async () => {
    await put("domains/it/projects/README.md", "# Projects\n");
    const outcome = await legacyToMain.apply(context());
    expect(loadInstance(root, "it").workspaces.map((workspace) => workspace.name)).toEqual(["main"]);
    expect(await exists("workspaces/main/profile.md")).toBe(true);
    expect(outcome.changed).toEqual(expect.arrayContaining(["instance.yaml"]));
  });

  it("skips dot-prefixed folders under the projects folder, as the resolver does", async () => {
    await put("domains/it/projects/.scratch/x.md", "x\n");
    await put("domains/it/projects/garden/project.md", "# Garden\n");
    await legacyToMain.apply(context());
    expect(await exists("domains/it/projects/.scratch/x.md")).toBe(true);
    expect(await exists("workspaces/main/projects/.scratch")).toBe(false);
    expect(await exists("workspaces/main/projects/garden/project.md")).toBe(true);
  });
});

describe("migration 001, per-project notes", () => {
  const TRACKING = "which is a repository: it tracks them unless its ignore file holds a rule for .personal";

  async function notesTree(): Promise<void> {
    await legacyTree();
    await put("domains/it/projects/acme-portal/project.md", "# Acme portal\n\nNotes: assistant/projects/acme-portal/session.md and ./assistant/projects/acme-portal. Not assistant/projects/acme-portal-old, not /home/jane/repo/assistant/projects/acme-portal.\n");
    await put("assistant/projects/acme-portal/session.md", "Session notes, see assistant/projects/acme-portal/other.md.\n");
    await put("assistant/projects/acme-portal/other.md", "Other notes.\n");
  }

  it("plans each notes folder of a moved project into that project's .personal folder, and writes nothing in a dry run", async () => {
    await notesTree();
    const before = await listing();
    const operations = await legacyToMain.plan(context());
    expect(operations).toEqual(expect.arrayContaining([{ kind: "move", path: "assistant/projects/acme-portal", to: "workspaces/main/projects/acme-portal/.personal" }]));
    expect(operations).toEqual(expect.arrayContaining([{ kind: "rewrite", path: "workspaces/main/projects/acme-portal/.personal/session.md", detail: "1 mention of the old paths" }]));
    expect(await listing()).toEqual(before);
  });

  it("moves the notes, rewrites their mentions and removes the emptied folder", async () => {
    await notesTree();
    const outcome = await legacyToMain.apply(context());
    expect(await read("workspaces/main/projects/acme-portal/.personal/other.md")).toBe("Other notes.\n");
    expect(await read("workspaces/main/projects/acme-portal/.personal/session.md")).toBe("Session notes, see workspaces/main/projects/acme-portal/.personal/other.md.\n");
    expect(await exists("assistant/projects")).toBe(false);
    expect(outcome.changed).toEqual(expect.arrayContaining(["assistant/projects/acme-portal -> workspaces/main/projects/acme-portal/.personal"]));
    expect(outcome.needsOperator.join("\n")).toContain(TRACKING);
    expect(outcome.needsOperator.join("\n")).toContain("Whether they are tracked is your choice");
  });

  it("rewrites a mention of the notes in a moved file, and leaves one inside a longer path or an absolute one", async () => {
    await notesTree();
    await legacyToMain.apply(context());
    expect(await read("workspaces/main/projects/acme-portal/project.md")).toBe(
      "# Acme portal\n\nNotes: workspaces/main/projects/acme-portal/.personal/session.md and ./workspaces/main/projects/acme-portal/.personal. Not assistant/projects/acme-portal-old, not /home/jane/repo/assistant/projects/acme-portal.\n",
    );
  });

  it("merges into a .personal folder the project already has, and drops a file that is the same on both sides", async () => {
    await notesTree();
    await put("domains/it/projects/garden/.personal/own.md", "Own notes.\n");
    await put("domains/it/projects/garden/.personal/same.md", "Same.\n");
    await put("assistant/projects/garden/extra.md", "Extra.\n");
    await put("assistant/projects/garden/same.md", "Same.\n");
    await legacyToMain.apply(context());
    expect((await readdir(join(root, "workspaces/main/projects/garden/.personal"))).sort()).toEqual(["extra.md", "own.md", "same.md"]);
    expect(await exists("assistant/projects")).toBe(false);
  });

  it("reports a file that exists on both sides with other content as a clash, and writes nothing", async () => {
    await notesTree();
    await put("domains/it/projects/garden/.personal/shared.md", "Mine.\n");
    await put("assistant/projects/garden/shared.md", "Another.\n");
    const before = await listing();
    expect(await legacyToMain.plan(context())).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "conflict", path: "assistant/projects/garden/shared.md" })]));
    await expect(legacyToMain.apply(context())).rejects.toThrow(/assistant\/projects\/garden\/shared\.md/);
    expect(await listing()).toEqual(before);
  });

  it("leaves a folder for a name that is no project where it is and names it", async () => {
    await notesTree();
    await put("assistant/projects/old-experiment/x.md", "x\n");
    const outcome = await legacyToMain.apply(context());
    expect(await exists("assistant/projects/old-experiment/x.md")).toBe(true);
    expect(await exists("assistant/projects/acme-portal")).toBe(false);
    expect(outcome.needsOperator.join("\n")).toContain("assistant/projects/old-experiment is no project of the workspace, so it stays where it is");
  });

  it("gives the plan and the outcome of 1.0.5 for a tree with no assistant/projects", async () => {
    await legacyTree();
    const operations = await legacyToMain.plan(context());
    expect(operations.some((operation) => JSON.stringify(operation).includes(".personal"))).toBe(false);
    const outcome = await legacyToMain.apply(context());
    expect(outcome.needsOperator.join("\n")).not.toContain(".personal");
    expect(outcome.needsOperator).toHaveLength(4);
  });

  it("rewrites a mention of notes only for the projects it is given", () => {
    const text = "assistant/projects/shop/a.md and assistant/projects/shop-v2 and assistant/projects/other";
    expect(rewriteMentions(text, "it", ["shop", "shop-v2"])).toEqual({ text: "workspaces/main/projects/shop/.personal/a.md and workspaces/main/projects/shop-v2/.personal and assistant/projects/other", count: 2 });
    expect(rewriteMentions(text, "it")).toEqual({ text, count: 0 });
  });
});

describe("migration 001, an instance that already has workspaces", () => {
  it("does nothing, plans nothing and leaves the legacy folders alone", async () => {
    await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
    await put("domains/it/projects/leftover/project.md", "# Leftover\n");
    await put("assistant/tasks.md", "# Tasks\n\n- keep\n");
    const before = await listing();
    expect(await legacyToMain.plan(context())).toEqual([]);
    expect(await legacyToMain.apply(context())).toEqual({ changed: [], needsOperator: [] });
    expect(await listing()).toEqual(before);
  });
});

describe("migration 001, conflicts and re-runs", () => {
  it("refuses before writing anything when workspaces/main is not empty", async () => {
    await legacyTree();
    await put("workspaces/main/mine.md", "someone's file\n");
    const before = await listing();
    const operations = await legacyToMain.plan(context());
    expect(operations.filter((operation) => operation.kind === "conflict")).toHaveLength(1);
    await expect(legacyToMain.apply(context())).rejects.toThrow(/Refusing to start, nothing was changed.*not empty/s);
    expect(await listing()).toEqual(before);
  });

  it("continues after a run that stopped half way", async () => {
    await legacyTree();
    // What a stopped run leaves: the workspace exists, one project is already moved.
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" });
    await mkdir(join(root, "workspaces/main/projects/garden"), { recursive: true });
    await writeFile(join(root, "workspaces/main/projects/garden/project.md"), "# Garden\n", "utf-8");
    await rm(join(root, "domains/it/projects/garden"), { recursive: true });

    const operations = await legacyToMain.plan(context());
    expect(operations.some((operation) => operation.kind === "create")).toBe(false);
    await legacyToMain.apply(context());
    expect(await exists("workspaces/main/projects/acme-portal/project.md")).toBe(true);
    expect(await exists("workspaces/main/projects/garden/project.md")).toBe(true);
    expect(await read("workspaces/main/tasks.md")).toContain("Call the bank");
    expect(await readdir(join(root, "domains/it/projects"))).toEqual(["README.md"]);
  });

  it("removes the legacy folders it emptied, nested ones too", async () => {
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" });
    await mkdir(join(root, "workspaces/main/memory/people"), { recursive: true });
    await put("assistant/memory/people/ann.md", "Ann\n");
    await put("assistant/memory/prefs.md", "Short answers\n");
    await legacyToMain.apply(context());
    expect(await read("workspaces/main/memory/people/ann.md")).toBe("Ann\n");
    expect(await read("workspaces/main/memory/prefs.md")).toBe("Short answers\n");
    expect(await exists("assistant/memory")).toBe(false);
  });

  it("refuses a project name the workspace already holds", async () => {
    await put("domains/it/projects/garden/project.md", "# Old garden\n");
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" });
    await mkdir(join(root, "workspaces/main/projects/garden"), { recursive: true });
    await writeFile(join(root, "workspaces/main/projects/garden/project.md"), "# New garden\n", "utf-8");
    await expect(legacyToMain.apply(context())).rejects.toThrow(/projects\/garden already exists/);
    expect(await read("domains/it/projects/garden/project.md")).toBe("# Old garden\n");
  });

  it("never replaces a skeleton file that was edited", async () => {
    await put("assistant/profile.md", "# Profile\n\nThe legacy one.\n");
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" });
    await writeFile(join(root, "workspaces/main/profile.md"), "# Profile\n\nEdited by hand.\n", "utf-8");
    await expect(legacyToMain.apply(context())).rejects.toThrow(/profile\.md already exists with different content/);
    expect(await read("workspaces/main/profile.md")).toContain("Edited by hand.");
    expect(await read("assistant/profile.md")).toContain("The legacy one.");
  });

  it("drops a legacy file identical to the one already in the workspace", async () => {
    await initWorkspace(root, { name: "main", sphere: "main", boundary: "never-leaves" });
    const tasks = await read("workspaces/main/tasks.md");
    await put("assistant/tasks.md", tasks);
    await legacyToMain.apply(context());
    expect(await exists("assistant/tasks.md")).toBe(false);
    expect(await read("workspaces/main/tasks.md")).toBe(tasks);
  });
});

describe("migration 001 through the runner and the recorded state", () => {
  it("records its id and a re-run skips it", async () => {
    await legacyTree();
    const recorded = () => readEngineState(root).migrations;
    const first = await runMigrations(MIGRATIONS, context(), { applied: [], engineVersion: "1.0.0", record: (id) => recordMigration(root, id) });
    expect(first.applied.map((item) => item.id)).toEqual(["001-legacy-to-main"]);
    expect(recorded()).toEqual(["001-legacy-to-main"]);
    expect(loadInstance(root, "it").engine?.migrations).toEqual(["001-legacy-to-main"]);

    const second = await runMigrations(MIGRATIONS, context(), { applied: recorded(), engineVersion: "1.0.0", record: (id) => recordMigration(root, id) });
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(["001-legacy-to-main"]);
  });

  it("is not pending at engine 0.9.0", async () => {
    await legacyTree();
    const result = await runMigrations(MIGRATIONS, context(), { applied: [], engineVersion: "0.9.0", record: (id) => recordMigration(root, id) });
    expect(result.applied).toEqual([]);
    expect(await exists("instance.yaml")).toBe(false);
  });
});

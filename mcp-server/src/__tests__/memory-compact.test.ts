import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CompactRefused, applyPlan, checkPlan, compactPlanSchema, withUseCounts, type CompactPlan } from "../memory/compact";
import { REMINDER_USE_LOG } from "../memory/reminder";
import { compactionDueLine, fingerprintOf, fingerprintsOf, memoryFileNames, scanMemory } from "../memory/scan";
import { sheetOf } from "../rules/sheet";
import { isConstitutionTarget } from "../self-improving/constitution";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { installHooks } from "./helpers/hook-fixture";

const NOW = new Date("2026-11-20T10:00:00Z");

let root: string;
let instance: LoadedInstance;
let work: LoadedWorkspace;
let life: LoadedWorkspace;

const memory = (workspace: LoadedWorkspace = work): string => join(workspace.personalDir, "memory");
const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });
const write = (name: string, text: string, workspace: LoadedWorkspace = work): void => writeFileSync(join(memory(workspace), name), text);

/** Set every memory file's modification time, as a file untouched since that day would have. */
function touchAll(date: string, workspace: LoadedWorkspace = work): void {
  const time = new Date(date);
  for (const name of readdirSync(memory(workspace))) if (name.endsWith(".md")) utimesSync(join(memory(workspace), name), time, time);
}

const note = (name: string, description: string, extra = "", body = "Body."): string => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`;

function makeWorkspace(name: string, boundary: LoadedWorkspace["boundary"]): LoadedWorkspace {
  const dir = join(root, "workspaces", name);
  mkdirSync(join(dir, "memory"), { recursive: true });
  mkdirSync(join(dir, "projects"), { recursive: true });
  git(root, "init", "-q", dir);
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  return { name, sphere: name, boundary, path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir };
}

function commitAll(directory: string): void {
  git(directory, "add", "-A", ".");
  git(directory, "commit", "-q", "-m", "seed");
}

/** Every file under a folder with its bytes, to prove a refusal changed nothing. */
function tree(directory: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) walk(join(current, entry.name), `${prefix}${entry.name}/`);
      else found[`${prefix}${entry.name}`] = readFileSync(join(current, entry.name), "utf-8");
    }
  };
  walk(directory, "");
  return found;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "duncan-compact-"));
  git(tmpdir(), "--version");
  work = makeWorkspace("work", "never-leaves");
  life = makeWorkspace("life", "may-sync");
  instance = { mode: "instance", rootDir: root, default: "work", workspaces: [work, life] };

  write("feedback_short_commits.md", note("short-commits", "Commit messages are one short line.", "metadata:\n  type: feedback\ndedup-key: feedback:commits-short\n", "Use one line, as of 2026-10-01. Run `git log` first."));
  write("feedback_no_trailers.md", note("no-trailers", "Commit messages carry no trailer.", "metadata:\n  type: feedback\n"));
  write("project_alpha.md", note("alpha", "The alpha project's plain facts.", "", "See [[short-commits]] and [[feedback_no_trailers]]."));
  write("reference_wiki.md", note("wiki", "Where the wiki lives."));
  write("CORE.md", "## Commits\n- One short line.\n");
  write("MEMORY.md", "# Memory index\n\n- [Alpha facts](project_alpha.md) — kept line\n- [Wiki](reference_wiki.md) — kept line\n");
  commitAll(work.dir);
  write("feedback_quiet.md", note("quiet", "Keep it quiet."), life);
  write("MEMORY.md", "# Memory index\n", life);
  commitAll(life.dir);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const topic = (absorbed: string[], keys: string[], extra = ""): string =>
  `---\nname: topic-commits\ndescription: "Commit messages: one short line, no trailer."\nmetadata:\n  type: feedback\n  absorbed: [${absorbed.join(", ")}]\n  dedup-keys: [${keys.map((key) => `"${key}"`).join(", ")}]\n${extra}---\n\n- One line, as of 2026-10-01. Run \`git log\` first. (feedback_short_commits)\n- No trailer. (feedback_no_trailers)\n`;

const goodPlan = (): CompactPlan =>
  compactPlanSchema.parse({
    workspace: "work",
    writes: [{ file: "topic_commits.md", content: topic(["feedback_short_commits.md", "feedback_no_trailers.md"], ["feedback:commits-short"], "  kept-from: [feedback_no_trailers.md]\n") }],
    absorptions: [
      { file: "feedback_short_commits.md", into: "topic_commits.md" },
      { file: "feedback_no_trailers.md", into: "topic_commits.md" },
    ],
  });

describe("memory-scan", () => {
  it("reports each kind of finding on a fixture and changes nothing", () => {
    write("feedback_broken.md", "no frontmatter at all\n");
    write("feedback_doubled.md", "---\nname: doubled\ndescription: A doubled file.\n---\n---\nname: again\ndescription: Again.\n---\n\nBody.\n");
    write("project_from_the_loop.md", "---\nsource: self-improving-loop\nadded: 2026-11-01\nprovisional: false\n---\nA fact the loop wrote.\n");
    write("feedback_long.md", note("long", "A long file.", "", "x".repeat(13_000)));
    write("feedback_stale.md", note("stale", "An unused rule.", "provisional: true\nadded: 2026-01-01\n"));
    write("MEMORY.md", `${"y".repeat(20_500)}\n- [${"z".repeat(320)}](reference_wiki.md)\n`);
    const before = tree(work.dir);

    const scan = scanMemory(instance, work, NOW);

    expect(tree(work.dir)).toEqual(before);
    expect(scan.frontmatter.broken.map((row) => row.file)).toContain("feedback_broken.md");
    expect(scan.frontmatter.doubled).toEqual(["feedback_doubled.md"]);
    expect(scan.frontmatter.broken.map((row) => row.file)).not.toContain("project_from_the_loop.md");
    expect(scan.oversized.files.map((row) => row.file)).toEqual(["feedback_long.md"]);
    expect(scan.oversized.indexLines.map((row) => row.file)).toContain("reference_wiki.md");
    expect(scan.budget.overBudget).toBe(true);
    expect(scan.stale.map((row) => row.path)).toContain("feedback_stale.md");
    expect(scan.clusters.some((cluster) => cluster.files.includes("feedback_short_commits.md") && cluster.files.includes("feedback_no_trailers.md"))).toBe(true);
  });

  it("is due at ten new memories", () => {
    write(join("_placeholder.md"), note("placeholder", "x"));
    rmSync(join(memory(), "_placeholder.md"));
    mkdirSync(join(memory(), "_archive"));
    writeFileSync(join(memory(), "_archive", "MAP.json"), JSON.stringify({ runs: [{ date: "2026-11-19", absorbed: 0, written: 0, known: ["project_alpha.md", "reference_wiki.md"] }] }));
    expect(scanMemory(instance, work, NOW).due).toBe(false);
    for (let number = 0; number < 8; number += 1) write(`project_new${number}.md`, note(`new${number}`, `New ${number}.`));
    const scan = scanMemory(instance, work, NOW);
    expect(scan.newSinceLastRun).toHaveLength(10);
    expect(scan.due).toBe(true);
  });

  it("is due after seven days only when there is something to do", () => {
    mkdirSync(join(memory(), "_archive"));
    const known = ["feedback_short_commits.md", "feedback_no_trailers.md", "project_alpha.md", "reference_wiki.md"];
    writeFileSync(join(memory(), "_archive", "MAP.json"), JSON.stringify({ runs: [{ date: "2026-11-01", absorbed: 0, written: 0, known }] }));
    touchAll("2026-10-20T00:00:00Z");
    expect(scanMemory(instance, work, NOW).due).toBe(false);
    write("project_new.md", note("new", "New."));
    const scan = scanMemory(instance, work, NOW);
    expect(scan.due).toBe(true);
    expect(scan.dueReasons[0]).toContain("19 days");
  });

  describe("changed files", () => {
    const known = ["feedback_short_commits.md", "feedback_no_trailers.md", "project_alpha.md", "reference_wiki.md"];
    const record = (date: string, withFingerprints: boolean): void => {
      mkdirSync(join(memory(), "_archive"), { recursive: true });
      const fingerprints = Object.fromEntries(known.map((name) => [name, fingerprintOf(readFileSync(join(memory(), name), "utf-8"))]));
      writeFileSync(join(memory(), "_archive", "MAP.json"), JSON.stringify({ runs: [{ date, absorbed: 0, written: 0, known, ...(withFingerprints ? { fingerprints } : {}) }] }));
    };

    it("is due after seven days with one changed file and nothing new, and says which", () => {
      record("2026-11-01", true);
      write("reference_wiki.md", note("wiki", "Where the wiki lives.", "", "A new rule."));
      const scan = scanMemory(instance, work, NOW);
      expect(scan.changedSinceLastRun).toEqual(["reference_wiki.md"]);
      expect(scan.newSinceLastRun).toEqual([]);
      expect(scan.due).toBe(true);
      expect(scan.dueReasons[0]).toContain("19 days since the last run, 1 changed");
      expect(compactionDueLine(instance, join(root, "nights"), NOW)).toContain("1 changed");
    });

    it("is not due before seven days", () => {
      record("2026-11-17", true);
      write("reference_wiki.md", note("wiki", "Where the wiki lives.", "", "A new rule."));
      const scan = scanMemory(instance, work, NOW);
      expect(scan.changedSinceLastRun).toEqual(["reference_wiki.md"]);
      expect(scan.due).toBe(false);
    });

    it("is not due after seven days when only use counts changed", () => {
      record("2026-11-01", true);
      write("reference_wiki.md", withUseCounts(readFileSync(join(memory(), "reference_wiki.md"), "utf-8"), 5, "2026-11-10"));
      const scan = scanMemory(instance, work, NOW);
      expect(scan.changedSinceLastRun).toEqual([]);
      expect(scan.due).toBe(false);
    });

    it("lists a new file as new and not also as changed", () => {
      record("2026-11-01", true);
      write("project_new.md", note("new", "New."));
      const scan = scanMemory(instance, work, NOW);
      expect(scan.newSinceLastRun).toEqual(["project_new.md"]);
      expect(scan.changedSinceLastRun).toEqual([]);
    });

    it("falls back to the modification time when the last run recorded no fingerprints", () => {
      record("2026-11-01", false);
      touchAll("2026-10-20T00:00:00Z");
      expect(scanMemory(instance, work, NOW)).toMatchObject({ changedSinceLastRun: [], due: false });
      const touched = new Date("2026-11-05T00:00:00Z");
      utimesSync(join(memory(), "project_alpha.md"), touched, touched);
      expect(scanMemory(instance, work, NOW)).toMatchObject({ changedSinceLastRun: ["project_alpha.md"], due: true });
      const sameDay = new Date("2026-11-01T20:00:00Z");
      utimesSync(join(memory(), "project_alpha.md"), sameDay, sameDay);
      expect(scanMemory(instance, work, NOW).changedSinceLastRun).toEqual([]);
    });
  });

  it("does not call a rule stale when a reminder said it since the last run", () => {
    write("feedback_stale.md", note("stale", "An unused rule.", "provisional: true\nadded: 2026-01-01\n"));
    expect(scanMemory(instance, work, NOW).stale.map((row) => row.path)).toContain("feedback_stale.md");
    mkdirSync(join(root, "assistant", "self-improving"), { recursive: true });
    writeFileSync(join(root, REMINDER_USE_LOG), `${JSON.stringify({ date: "2026-11-19", path: "workspaces/work/memory/feedback_stale.md", event: "UserPromptSubmit" })}\n`);
    const scan = scanMemory(instance, work, NOW);
    expect(scan.stale.map((row) => row.path)).not.toContain("feedback_stale.md");
    expect(scan.unfoldedUses).toBe(1);
  });

  it("says one line when due, and nothing while nights are running", () => {
    for (let number = 0; number < 10; number += 1) write(`project_new${number}.md`, note(`new${number}`, `New ${number}.`));
    const nights = join(root, "nights");
    const line = compactionDueLine(instance, nights, NOW);
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toContain("work");
    expect(line).toContain("/compact-memory");

    // A dry run writes only under dry-run/, so it does not count as a night.
    mkdirSync(join(nights, "2026-11-20", "dry-run"), { recursive: true });
    expect(compactionDueLine(instance, nights, NOW)).not.toBe("");

    writeFileSync(join(nights, "2026-11-20", "plan.json"), "{}");
    expect(compactionDueLine(instance, nights, NOW)).toBe("");
  });
});

describe("memory-scan and the rules always present", () => {
  beforeEach(() => {
    writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n  - name: life\n    path: workspaces/life\n");
  });

  it("does not hold core rules far over the old limit against a workspace, nor make it due", () => {
    write("CORE.md", `## Commits\n- One short line.\n- ${"w".repeat(9000)}\n`);
    write("CORE.md", `- ${"l".repeat(5000)}\n`, life);
    mkdirSync(join(memory(), "_archive"), { recursive: true });
    const known = memoryFileNames(memory());
    // A last run long ago that saw every file as it is: only the length of the core rules could make it due.
    writeFileSync(join(memory(), "_archive", "MAP.json"), JSON.stringify({ runs: [{ date: "2026-10-01", absorbed: 0, written: 0, known, fingerprints: fingerprintsOf(memory(), known) }] }));
    const scan = scanMemory(instance, work, NOW);
    expect(scan.budget).toEqual({ index: { characters: expect.any(Number), limit: 20_000 }, overBudget: false });
    expect(scan.due).toBe(false);
    expect(scan.dueReasons).toEqual([]);
  });

  it("says how many rules every session carries and how many characters they take", () => {
    write("CORE.md", "## Commits\n- One short line.\n- Keep answers short.\n");
    write("CORE.md", "- Write plain words.\n", life);
    mkdirSync(join(memory(), "rules"), { recursive: true });
    write(join("rules", "billing-notes.md"), "---\nname: billing-notes\nrule: Keep the billing notes in the orders folder.\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n");
    const scan = scanMemory(instance, work, NOW);
    expect(scan.always).toMatchObject({ rules: 4, candidates: [] });
    expect(scan.always.characters).toBe(sheetOf({ rootDir: root, engineDir: root }).text.length);
  });

  it("names a candidate of each kind, and not a rule of judgement", () => {
    write(
      "CORE.md",
      [
        "## Builds",
        "- Run jest only through heavy-run, never bare.",
        "- In *.scss files use the design tokens.",
        "- Run claim-task before any work on a task.",
        "- Keep answers short and plain.",
        "",
      ].join("\n"),
    );
    const scan = scanMemory(instance, work, NOW);
    expect(scan.always.candidates).toEqual([
      { line: "- Run jest only through heavy-run, never bare.", file: "workspaces/work/memory/CORE.md", could: "checked", why: "it names the command jest, which a check can read, or a moment can say it at" },
      { line: "- In *.scss files use the design tokens.", file: "workspaces/work/memory/CORE.md", could: "moment", why: "it names a kind of file, .scss, at which it can be said" },
      { line: "- Run claim-task before any work on a task.", file: "workspaces/work/memory/CORE.md", could: "moment", why: "it names a step of the workflow, claim-task, at which it can be said" },
    ]);
  });
});

describe("memory-compact-apply refuses the whole plan", () => {
  const refusals = async (plan: CompactPlan, workspace: LoadedWorkspace = work): Promise<string> => {
    const before = tree(workspace.dir);
    const head = git(workspace.dir, "rev-parse", "HEAD");
    let caught: unknown;
    try {
      await applyPlan(plan, instance, workspace, { now: NOW });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(CompactRefused);
    expect(tree(workspace.dir)).toEqual(before);
    expect(git(workspace.dir, "rev-parse", "HEAD")).toBe(head);
    return (caught as CompactRefused).refusals.join("\n");
  };

  it("when a file archived maps to nothing", async () => {
    const plan = goodPlan();
    plan.absorptions[0].into = "";
    expect(await refusals(plan)).toContain("nothing absorbing it");
  });

  it("when an absorbing file does not exist", async () => {
    const plan = goodPlan();
    plan.absorptions[0].into = "topic_missing.md";
    expect(await refusals(plan)).toContain("does not exist");
  });

  it("when a correction's absorber lacks its dedup-key and a kept-from note", async () => {
    const plan = goodPlan();
    plan.writes[0].content = topic(["feedback_short_commits.md", "feedback_no_trailers.md"], [], "  kept-from: [feedback_no_trailers.md]\n");
    expect(await refusals(plan)).toContain("operator correction");
  });

  it("when a correction with no key has no kept-from note", async () => {
    const plan = goodPlan();
    plan.writes[0].content = topic(["feedback_short_commits.md", "feedback_no_trailers.md"], ["feedback:commits-short"]);
    expect(await refusals(plan)).toContain("feedback_no_trailers.md is an operator correction");
  });

  it("when the absorber does not list or name its source", async () => {
    const plan = goodPlan();
    plan.writes[0].content = topic(["feedback_no_trailers.md"], ["feedback:commits-short"], "  kept-from: [feedback_no_trailers.md]\n").replace("(feedback_short_commits)", "");
    const said = await refusals(plan);
    expect(said).toContain("metadata.absorbed does not list feedback_short_commits.md");
    expect(said).toContain("does not name its source");
  });

  it("when the plan is for another workspace or reaches outside the memory folder", async () => {
    const other = goodPlan();
    other.workspace = "life";
    expect(await refusals(other)).toContain('is for workspace "life"');

    const climbing = goodPlan();
    climbing.writes.push({ file: "../../life/memory/topic_x.md", content: note("x", "X.") });
    expect(await refusals(climbing)).toContain("cannot be written");

    const index = goodPlan();
    index.absorptions.push({ file: "MEMORY.md", into: "topic_commits.md" });
    expect(await refusals(index)).toContain("cannot be archived");
  });

  it("when a topic update drops what it already absorbed", async () => {
    write("topic_old.md", topic(["feedback_gone.md"], ["feedback:gone"]));
    commitAll(work.dir);
    const plan = compactPlanSchema.parse({ workspace: "work", writes: [{ file: "topic_old.md", content: note("topic-old", "Rewritten.") }] });
    const said = await refusals(plan);
    expect(said).toContain("drops absorbed");
    expect(said).toContain("drops dedup-keys");
  });

  it("when a plan rewrites a file that is not a topic, or creates one", async () => {
    const plan = compactPlanSchema.parse({
      workspace: "work",
      writes: [
        { file: "project_alpha.md", content: note("alpha", "Rewritten.") },
        { file: "feedback_new.md", content: note("new", "New.") },
      ],
    });
    const said = await refusals(plan);
    expect(said).toContain("rewrites only topic files");
    expect(said).toContain("creates only topic files");
  });

  it("when a topic's frontmatter or triggers are bad", async () => {
    const plan = compactPlanSchema.parse({
      workspace: "work",
      writes: [
        { file: "topic_broken.md", content: "no frontmatter\n" },
        { file: "topic_long.md", content: note("long", "Long.", `metadata:\n  rule: "${"r".repeat(700)}"\n  triggers:\n    prompts: ["long"]\n`) },
        { file: "topic_regex.md", content: note("regex", "Regex.", 'metadata:\n  rule: "A rule."\n  triggers:\n    commands: ["("]\n    prompts: ["x"]\n') },
      ],
    });
    const said = await refusals(plan);
    expect(said).toContain("topic_broken.md: no frontmatter");
    expect(said).toContain("over the 600");
    expect(said).toContain("not a valid pattern");
  });

  it("never for the length of the core rules, however far over the old limit of 3,000 characters", async () => {
    write("CORE.md", `- ${"l".repeat(5000)}\n`, life);
    commitAll(life.dir);
    const plan = compactPlanSchema.parse({ workspace: "work", core: { text: `- One short line.\n- ${"w".repeat(9000)}\n` } });
    const check = await checkPlan(plan, instance, work);
    expect(check.refusals).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it("when a plan for a workspace that may leave the machine names a never-leaves project", async () => {
    mkdirSync(join(work.projectsDir, "secretproject"), { recursive: true });
    writeFileSync(join(work.projectsDir, "secretproject", "project.md"), "# x\n");
    const plan = compactPlanSchema.parse({
      workspace: "life",
      writes: [
        {
          file: "topic_quiet.md",
          content: `---\nname: topic-quiet\ndescription: Quiet.\nmetadata:\n  absorbed: [feedback_quiet.md]\n  kept-from: [feedback_quiet.md]\n---\n\nAs on SecretProject. (feedback_quiet)\n`,
        },
      ],
      absorptions: [{ file: "feedback_quiet.md", into: "topic_quiet.md" }],
    });
    const said = await refusals(plan, life);
    expect(said).toContain("project:secretproject");
    expect(said).not.toContain("As on SecretProject");
  });

  it("when a file named in a major would be archived", async () => {
    const plan = goodPlan();
    plan.majors.push({ kind: "contradiction", detail: "These conflict.", files: ["feedback_short_commits.md"] });
    expect(await refusals(plan)).toContain("stays until the operator decides");
  });

  it("when git could not undo the run", async () => {
    writeFileSync(join(work.dir, ".gitignore"), "memory/\n");
    await expect(applyPlan(compactPlanSchema.parse({ workspace: "work" }), instance, work, { now: NOW })).rejects.toThrow("ignored by git");
  });
});

describe("memory-compact-apply with a good plan", () => {
  it("archives originals unchanged, records them, relinks, rebuilds the index, reports and commits", async () => {
    const original = readFileSync(join(memory(), "feedback_short_commits.md"), "utf-8");
    const result = await applyPlan(goodPlan(), instance, work, { now: NOW });

    expect(result).toMatchObject({ applied: true, absorbed: 2, written: 1, report: "reports/2026-11-20-memory-compaction.md" });
    expect(existsSync(join(memory(), "feedback_short_commits.md"))).toBe(false);
    expect(readFileSync(join(memory(), "_archive", "feedback_short_commits.md"), "utf-8")).toBe(original);

    const map = JSON.parse(readFileSync(join(memory(), "_archive", "MAP.json"), "utf-8"));
    expect(map.absorbed["feedback_short_commits.md"]).toBe("topic_commits.md");
    expect(map.runs[0]).toMatchObject({ date: "2026-11-20", absorbed: 2, written: 1, report: result.report });
    expect(map.runs[0].known).toContain("topic_commits.md");
    expect(Object.keys(map.runs[0].fingerprints).sort()).toEqual(["project_alpha.md", "reference_wiki.md", "topic_commits.md"]);
    expect(map.runs[0].fingerprints["feedback_short_commits.md"]).toBeUndefined();

    expect(readFileSync(join(memory(), "project_alpha.md"), "utf-8")).toContain("See [[topic_commits]] and [[topic_commits]].");

    const index = readFileSync(join(memory(), "MEMORY.md"), "utf-8");
    expect(index).toContain("- [Commit messages: one short line, no trailer.](topic_commits.md)");
    expect(index).toContain("- [Alpha facts](project_alpha.md) — kept line");
    expect(index).not.toContain("feedback_short_commits");
    expect(index.indexOf("topic_commits.md")).toBeLessThan(index.indexOf("project_alpha.md"));

    const report = readFileSync(join(work.dir, result.report as string), "utf-8");
    expect(report).toContain("2 files merged into 1 topic");
    expect(report).toContain("`feedback_short_commits.md`");

    expect(git(work.dir, "status", "--short")).toBe("");
    expect(git(work.dir, "log", "-1", "--format=%s%n%b").trim()).toBe("Merge 2 memories into topics");
    expect(result.warnings).toEqual([]);
    expect(scanMemory(instance, work, NOW).newSinceLastRun).toEqual([]);
  });

  it("is undone byte for byte by reverting its commit", async () => {
    const before = tree(work.dir);
    const result = await applyPlan(goodPlan(), instance, work, { now: NOW });
    git(work.dir, "revert", "--no-edit", result.after);
    expect(tree(work.dir)).toEqual(before);
    expect(git(work.dir, "rev-parse", "HEAD~2").trim()).toBe(result.before);
  });

  it("commits uncommitted memory first, and only memory and the report", async () => {
    write("project_uncommitted.md", note("uncommitted", "Written by a session."));
    writeFileSync(join(work.dir, "notes.md"), "not memory\n");
    git(work.dir, "add", "notes.md");
    const head = git(work.dir, "rev-parse", "HEAD").trim();

    const result = await applyPlan(goodPlan(), instance, work, { now: NOW });

    expect(result.before).not.toBe(head);
    expect(git(work.dir, "log", "-1", "--format=%s", result.before).trim()).toBe("Snapshot memory before compaction");
    expect(git(work.dir, "show", "--name-only", "--format=", result.before)).toContain("project_uncommitted.md");
    // The operator's own staged file stayed staged and went in no commit.
    expect(git(work.dir, "status", "--short")).toBe("A  notes.md\n");
    expect(git(work.dir, "log", `${head}..HEAD`, "--format=%H", "--", "notes.md")).toBe("");
  });

  it("folds the reminder log into the use counts, following a file into its absorber", async () => {
    mkdirSync(join(root, "assistant", "self-improving"), { recursive: true });
    const line = (path: string, date = "2026-11-18"): string => `${JSON.stringify({ date, path, event: "UserPromptSubmit" })}\n`;
    const otherWorkspace = line("workspaces/life/memory/feedback_quiet.md");
    writeFileSync(
      join(root, REMINDER_USE_LOG),
      line("workspaces/work/memory/project_alpha.md") + line("workspaces/work/memory/project_alpha.md", "2026-11-19") + line("workspaces/work/memory/feedback_short_commits.md") + otherWorkspace,
    );

    const result = await applyPlan(goodPlan(), instance, work, { now: NOW });

    expect(result.usesFolded).toBe(3);
    const alpha = readFileSync(join(memory(), "project_alpha.md"), "utf-8");
    expect(alpha).toContain("use-count: 2");
    expect(alpha).toContain("last-used: 2026-11-19");
    expect(readFileSync(join(memory(), "topic_commits.md"), "utf-8")).toContain("use-count: 1");
    expect(readFileSync(join(root, REMINDER_USE_LOG), "utf-8")).toBe(otherWorkspace);
  });

  it("with an empty plan folds and records the run, with no report", async () => {
    const result = await applyPlan(compactPlanSchema.parse({ workspace: "work" }), instance, work, { now: NOW });
    expect(result.report).toBeUndefined();
    expect(result.absorbed).toBe(0);
    expect(JSON.parse(readFileSync(join(memory(), "_archive", "MAP.json"), "utf-8")).runs).toHaveLength(1);
    expect(git(work.dir, "log", "-1", "--format=%s").trim()).toBe("Record a memory compaction run");
    expect(scanMemory(instance, work, NOW).lastRun).toBe("2026-11-20");
  });

  it("warns about a concrete detail the absorber lost, without refusing", async () => {
    const plan = goodPlan();
    plan.writes[0].content = plan.writes[0].content.replace(", as of 2026-10-01", "");
    const check = await checkPlan(plan, instance, work);
    expect(check.ok).toBe(true);
    expect(check.warnings.join()).toContain("2026-10-01");
    const result = await applyPlan(plan, instance, work, { now: NOW });
    expect(readFileSync(join(work.dir, result.report as string), "utf-8")).toContain("Details not found in the absorber");
  });

  it("names a second report for the same day apart from the first", async () => {
    mkdirSync(join(work.dir, "reports"));
    writeFileSync(join(work.dir, "reports", "2026-11-20-memory-compaction.md"), "first\n");
    commitAll(work.dir);
    const result = await applyPlan(goodPlan(), instance, work, { now: NOW });
    expect(result.report).toBe("reports/2026-11-20-memory-compaction-2.md");
  });
});

describe("what is major is left unapplied and listed", () => {
  it("a core rewrite that removes a rule leaves CORE.md as it was, and the rest applies", async () => {
    const plan = goodPlan();
    plan.core = { text: "## Commits\n- Something else.\n", rewordings: [] };
    const result = await applyPlan(plan, instance, work, { now: NOW });

    expect(result.coreChanged).toBe(false);
    expect(result.absorbed).toBe(2);
    expect(readFileSync(join(memory(), "CORE.md"), "utf-8")).toBe("## Commits\n- One short line.\n");
    const report = readFileSync(join(work.dir, result.report as string), "utf-8");
    expect(report).toContain("## For you to decide");
    expect(report).toContain("core-rule-removed");
    expect(report).toContain("- One short line.");
  });

  it("a declared rewording applies", async () => {
    const plan = compactPlanSchema.parse({
      workspace: "work",
      core: { text: "## Commits\n- One short commit line.\n", rewordings: [{ from: "- One short line.", to: "- One short commit line." }] },
    });
    const result = await applyPlan(plan, instance, work, { now: NOW });
    expect(result.coreChanged).toBe(true);
    expect(readFileSync(join(memory(), "CORE.md"), "utf-8")).toContain("One short commit line");
  });

  it("the plan's own contradictions go in the report and the files stay", async () => {
    const plan = compactPlanSchema.parse({ workspace: "work", majors: [{ kind: "contradiction", detail: "These two conflict.", files: ["feedback_short_commits.md", "feedback_no_trailers.md"] }] });
    const result = await applyPlan(plan, instance, work, { now: NOW });
    expect(existsSync(join(memory(), "feedback_short_commits.md"))).toBe(true);
    expect(readFileSync(join(work.dir, result.report as string), "utf-8")).toContain("These two conflict.");
  });

  it("a run archiving over half of a workspace applies nothing and backs off", async () => {
    const plan = goodPlan();
    plan.absorptions.push({ file: "reference_wiki.md", into: "topic_commits.md" });
    plan.writes[0].content = plan.writes[0].content.replace("absorbed: [", "absorbed: [reference_wiki.md, ").replace("- No trailer.", "- Wiki. (reference_wiki)\n- No trailer.");
    const before = readFileSync(join(memory(), "feedback_short_commits.md"), "utf-8");

    const result = await applyPlan(plan, instance, work, { now: NOW });

    expect(result).toMatchObject({ applied: false, absorbed: 0, written: 0 });
    expect(readFileSync(join(memory(), "feedback_short_commits.md"), "utf-8")).toBe(before);
    expect(existsSync(join(memory(), "topic_commits.md"))).toBe(false);
    expect(readFileSync(join(work.dir, result.report as string), "utf-8")).toContain("over-half");
    expect(scanMemory(instance, work, NOW).lastRun).toBe("2026-11-20");
  });

  it("a first pass the operator asked for may archive more, and says so", async () => {
    const plan = goodPlan();
    plan.absorptions.push({ file: "reference_wiki.md", into: "topic_commits.md" });
    plan.writes[0].content = plan.writes[0].content.replace("absorbed: [", "absorbed: [reference_wiki.md, ").replace("- No trailer.", "- Wiki. (reference_wiki)\n- No trailer.");
    const result = await applyPlan(plan, instance, work, { now: NOW, firstPass: true });
    expect(result).toMatchObject({ applied: true, absorbed: 3 });
    expect(readFileSync(join(work.dir, result.report as string), "utf-8")).toContain("first pass");
  });
});

describe("use counts", () => {
  it("change only their own lines", () => {
    const text = '---\nname: x\ndescription: "A  long   description."\nuse-count: 2\nmetadata:\n  rule: "keep"\n---\n\nBody\n';
    expect(withUseCounts(text, 3, "2026-11-20")).toBe('---\nname: x\ndescription: "A  long   description."\nuse-count: 5\nmetadata:\n  rule: "keep"\nlast-used: 2026-11-20\n---\n\nBody\n');
  });
});

describe("fingerprints", () => {
  const base = '---\nname: x\ndescription: Rule.\nuse-count: 2\nlast-used: 2026-11-01\nmetadata:\n  rule: keep\n---\n\nBody\n';

  it("ignore the use count and last-used fields", () => {
    expect(fingerprintOf(withUseCounts(base, 4, "2026-11-19"))).toBe(fingerprintOf(base));
    expect(fingerprintOf(base.replace("use-count: 2\nlast-used: 2026-11-01\n", ""))).toBe(fingerprintOf(base));
  });

  it("change with the body or any other frontmatter field", () => {
    expect(fingerprintOf(base.replace("Body", "Other body"))).not.toBe(fingerprintOf(base));
    expect(fingerprintOf(base.replace("description: Rule.", "description: Rule two."))).not.toBe(fingerprintOf(base));
    expect(fingerprintOf(base.replace("rule: keep", "rule: drop"))).not.toBe(fingerprintOf(base));
  });
});

describe("the exception to confirm-before-persist", () => {
  const repoRoot = join(__dirname, "..", "..", "..");
  const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

  it("protects what bounds it from the loop", () => {
    for (const target of ["mcp-server/src/memory/compact.ts", "mcp-server/src/memory/scan.ts", "domains/it/playbooks/compact-memory/SKILL.md", ".claude/skills/compact-memory/SKILL.md"]) {
      expect(isConstitutionTarget(target)).toBe(true);
    }
  });

  it("is stated in the documents in place of absolute", () => {
    expect(read("mcp-server", "src", "self-improving", "README.md")).toContain("holds for every path but one");
    expect(read("mcp-server", "src", "self-improving", "README.md")).not.toContain("Confirm-before-persist is absolute");
    expect(read("domains", "it", "playbooks", "reflect", "SKILL.md")).toContain("The one path outside it is memory compaction");
    expect(read("mcp-server", "TOOLS.md")).toContain("The one path that persists memory without per-item approval");
  });

  it("has every command in the CLI help, the handler table and TOOLS.md", () => {
    const cli = read("mcp-server", "src", "cli.ts");
    const tools = read("mcp-server", "TOOLS.md");
    for (const command of ["memory-scan", "memory-compact-check", "memory-compact-apply", "memory-fold", "memory-recall-eval"]) {
      expect(cli).toMatch(new RegExp(`^ {2}${command} `, "m"));
      expect(cli).toContain(`"${command}": `);
      expect(tools).toContain(`## ${command}\n`);
    }
  });
});

describe("the session-start hook", () => {

  function runHook(dueLine: string): string {
    const cliDir = join(root, "mcp-server", "dist");
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(
      join(cliDir, "cli.js"),
      `const [,, command, args] = process.argv;\nif (command === "memory-scan") { process.stdout.write(${JSON.stringify(dueLine)}); }\nelse if (command === "recall") { console.log("titles budget " + JSON.parse(args).budget); }\n`,
    );
    chmodSync(join(cliDir, "cli.js"), 0o644);
    writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\n");
    // The hook finds the engine from where it sits, so the fixture root carries its own copy.
    const result = spawnSync("bash", [join(installHooks(root), "load-memory.sh")], { env: { ...process.env, CLAUDE_PROJECT_DIR: root, BASH_ENV: "" }, input: "{}", encoding: "utf-8" });
    expect(result.status).toBe(0);
    return result.stdout;
  }

  it("says the due line and takes it from the budget", () => {
    const line = "Memory compaction is due in work (12 new memories). Say /compact-memory to run it; nothing starts by itself.";
    const silent = runHook("");
    const due = runHook(`${line}\n`);
    expect(silent).not.toContain("compaction");
    expect(due).toContain(line);
    const budgetOf = (output: string): number => Number(/titles budget (\d+)/.exec(output)?.[1]);
    expect(budgetOf(silent) - budgetOf(due)).toBe(line.length + 2);
  });
});

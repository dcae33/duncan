import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

jest.mock("../config.js", () => ({
  config: {
    rootDir: "/nonexistent",
    domain: "it",
    projectsDir: join("/nonexistent", "domains", "it", "projects"),
    codebasesDir: join("/nonexistent", "codebases"),
  },
}));

import { runReadOnly } from "../commands/read-only";
import { renderWorkspaceRecall, renderWorkspaceTitles, SESSION_START_BUDGET } from "../recall";
import { workspaceContext } from "../workspaces/commands";
import { loadInstance } from "../workspaces/instance";
import { initWorkspace } from "../workspaces/init";

/**
 * Recall and the read-only memory section over two workspaces: each workspace's global core under a
 * heading naming it and its boundary, project memories scoped against the projects of both, and a
 * legacy root printing exactly what it printed before.
 */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "workspaces-personal-recall-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const WORK_INDEX = [
  "# Memory index",
  "",
  "- [Short answers](feedback_short_answers.md) — keep replies short",
  "- [Portal copy](feedback_acme_portal_copy.md) — plain labels in the portal",
  "",
].join("\n");

const LIFE_INDEX = [
  "# Memory index",
  "",
  "- [Quiet hours](feedback_quiet_hours.md) — no calls after nine",
  "- [Watering](feedback_garden_watering.md) — water at dawn",
  "- [Portal tone](feedback_acme_portal_tone.md) — a note kept in the other workspace",
  "",
].join("\n");

async function twoWorkspaceRoot() {
  await initWorkspace(root, { name: "work", sphere: "work", boundary: "never-leaves" });
  await initWorkspace(root, { name: "life", sphere: "life", boundary: "may-sync" });
  await mkdir(join(root, "workspaces", "work", "projects", "acme-portal"), { recursive: true });
  await mkdir(join(root, "workspaces", "life", "projects", "garden"), { recursive: true });
  await writeFile(join(root, "workspaces", "work", "memory", "MEMORY.md"), WORK_INDEX, "utf-8");
  await writeFile(join(root, "workspaces", "life", "memory", "MEMORY.md"), LIFE_INDEX, "utf-8");
  const instance = loadInstance(root, "it");
  return { rootDir: root, projectsDir: instance.workspaces[0].projectsDir, ...workspaceContext(instance) };
}

describe("recall over two workspaces", () => {
  it("prints each workspace's global core under a heading naming the workspace and its boundary", async () => {
    const repo = await twoWorkspaceRoot();
    const out = (await runReadOnly("recall", repo, {})) as string;
    expect(out).toBe(
      [
        "## Memory index: workspace work (boundary: never-leaves)",
        "Repo-owned, LLM-neutral. Read individual files under workspaces/work/memory/ on demand.",
        "",
        "- [Short answers](feedback_short_answers.md) — keep replies short",
        "",
        "## Memory index: workspace life (boundary: may-sync)",
        "Repo-owned, LLM-neutral. Read individual files under workspaces/life/memory/ on demand.",
        "",
        "- [Quiet hours](feedback_quiet_hours.md) — no calls after nine",
      ].join("\n"),
    );
  });

  it("returns a project's memories from whichever workspace holds them", async () => {
    const repo = await twoWorkspaceRoot();
    const garden = (await runReadOnly("recall", repo, { project: "garden" })) as string;
    expect(garden).toContain("feedback_garden_watering.md");
    expect(garden).toContain("feedback_quiet_hours.md");
    expect(garden).toContain("feedback_short_answers.md");
    expect(garden).not.toContain("acme_portal");

    // The scope is checked against the projects of both workspaces: a note about the work project that
    // sits in the other workspace's index is still found for that project.
    const portal = (await runReadOnly("recall", repo, { project: "acme-portal" })) as string;
    expect(portal).toContain("feedback_acme_portal_copy.md");
    expect(portal).toContain("feedback_acme_portal_tone.md");
    expect(portal).not.toContain("garden_watering");
  });

  it("scopes a file name against the projects of the other workspace too", async () => {
    const repo = await twoWorkspaceRoot();
    // garden lives in life, but a memory of the work workspace named for it is project-scoped, not global.
    await writeFile(join(root, "workspaces", "work", "memory", "MEMORY.md"), `${WORK_INDEX}- [Garden note](note_garden_fence.md) — a note\n`, "utf-8");
    expect(((await runReadOnly("recall", repo, {})) as string)).not.toContain("note_garden_fence.md");
    expect(((await runReadOnly("recall", repo, { project: "garden" })) as string)).toContain("note_garden_fence.md");
  });

  it("still names a workspace that has no index yet", async () => {
    const repo = await twoWorkspaceRoot();
    await rm(join(root, "workspaces", "life", "memory", "MEMORY.md"));
    const out = (await runReadOnly("recall", repo, {})) as string;
    expect(out).toContain("## Memory index: workspace life (boundary: may-sync)");
    expect(out).toContain("feedback_short_answers.md");
    expect(out).not.toContain("quiet_hours");
  });

  it("renders from plain sections without touching the disk", () => {
    const text = renderWorkspaceRecall(
      [
        { workspace: "a", folder: "a/memory", index: "- [One](one.md) — x\n" },
        { workspace: "b", boundary: "may-sync", folder: "b/memory", index: null },
      ],
      [],
    );
    expect(text).toBe(
      [
        "## Memory index: workspace a",
        "Repo-owned, LLM-neutral. Read individual files under a/memory/ on demand.",
        "",
        "- [One](one.md) — x",
        "",
        "## Memory index: workspace b (boundary: may-sync)",
        "Repo-owned, LLM-neutral. Read individual files under b/memory/ on demand.",
      ].join("\n"),
    );
  });
});

describe("recall's session-start titles", () => {
  const rules = (count: number, prefix = "feedback"): string =>
    Array.from({ length: count }, (_, n) => `- [${prefix} title ${n}](${prefix}_item_${n}.md) — detail ${n}\n`).join("");

  it("prints titles under each workspace's heading, with no detail or file names", () => {
    const text = renderWorkspaceTitles([{ workspace: "a", boundary: "never-leaves", folder: "a/memory", index: "- [One](feedback_one.md) — x\n" }], []);
    expect(text).toBe(
      [
        "## Memory index: workspace a (boundary: never-leaves)",
        "Titles only. When one bears on the task, find it in a/memory/MEMORY.md and read its file.",
        "",
        "- One",
      ].join("\n"),
    );
  });

  it("gives up project and reference notes before rules, and counts what it left out", () => {
    const index = rules(3) + rules(3, "project");
    const whole = renderWorkspaceTitles([{ workspace: "a", folder: "a/memory", index }], []);
    const text = renderWorkspaceTitles([{ workspace: "a", folder: "a/memory", index }], [], whole.length - 1);
    expect(text).toContain("- feedback title 2");
    expect(text).toContain("- project title 0");
    expect(text).not.toContain("- project title 1");
    expect(text).toContain("(2 more in the index)");
  });

  it("takes from the longest list, so a small workspace keeps every title", () => {
    const text = renderWorkspaceTitles(
      [
        { workspace: "big", folder: "big/memory", index: rules(100) },
        { workspace: "small", folder: "small/memory", index: "- [Quiet](feedback_quiet.md) — x\n" },
      ],
      [],
      800,
    );
    expect(text.length).toBeLessThanOrEqual(800);
    expect(text).toContain("- Quiet");
    expect(text).toMatch(/\(\d+ more in the index\)/);
  });

  it("keeps within the default budget however long the index", () => {
    const text = renderWorkspaceTitles([{ workspace: "a", folder: "a/memory", index: rules(2000) }], []);
    expect(text.length).toBeLessThanOrEqual(SESSION_START_BUDGET);
  });

  it("is what the recall command prints when asked for titles, and full lines otherwise", async () => {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), LIFE_INDEX, "utf-8");
    const repo = { rootDir: root } as Parameters<typeof runReadOnly>[1];
    expect(await runReadOnly("recall", repo, { titles: true })).not.toContain(".md)");
    expect(await runReadOnly("recall", repo, {})).toContain(".md)");
  });
});

describe("recall in legacy mode", () => {
  it("prints exactly what it printed before: the one header and the global core", async () => {
    await mkdir(join(root, "assistant", "memory"), { recursive: true });
    await mkdir(join(root, "domains", "it", "projects", "garden"), { recursive: true });
    await writeFile(join(root, "assistant", "memory", "MEMORY.md"), LIFE_INDEX, "utf-8");
    const repo = { rootDir: root, projectsDir: join(root, "domains", "it", "projects") };
    expect(await runReadOnly("recall", repo, {})).toBe(
      [
        "## Operator memory index — assistant/memory/MEMORY.md",
        "Repo-owned, LLM-neutral. Read individual files under assistant/memory/ on demand.",
        "",
        "- [Quiet hours](feedback_quiet_hours.md) — no calls after nine",
        "- [Portal tone](feedback_acme_portal_tone.md) — a note kept in the other workspace",
      ].join("\n"),
    );
    expect(await runReadOnly("recall", repo, { project: "garden" })).toContain("feedback_garden_watering.md");
  });

  it("prints the header alone when there is no index", async () => {
    expect(await runReadOnly("recall", { rootDir: root }, {})).toBe(
      "## Operator memory index — assistant/memory/MEMORY.md\nRepo-owned, LLM-neutral. Read individual files under assistant/memory/ on demand.\n",
    );
  });
});

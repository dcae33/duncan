import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PROJECT,
  REPO_KEY,
  makeKnowledgeFixture,
  renderPage,
  rolesPage,
  writeKnowledgeBase,
  type KnowledgeFixture,
} from "./helpers/knowledge-fixture";

let fx: KnowledgeFixture;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: fx.root, domain: "it", projectsDir: fx.projectsDir, codebasesDir: fx.codebasesDir };
  },
}));

import { completeCore, updateStatusCore } from "../commands/core";
import { KNOWLEDGE_LINE_REMINDER, knowledgeLine, taskFileMeetsSource } from "../knowledge/intersect";
import { rootsFromProjectsDir } from "../knowledge/layout";

const task = (id: string, files: string[]): string =>
  `- task: ${id}\n  name: t\n  files: [${files.join(", ")}]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;

const GUARD = `codebases/${REPO_KEY}/src/auth/guard.ts`;

async function seedMilestone(project: string, phases: string[][][]): Promise<void> {
  const dir = join(fx.projectsDir, project);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  const body = phases.flatMap((phase, at) => [`## Phase ${at + 1}: P`, "", ...phase.map((files, n) => task(`P${at + 1}.${n + 1}`, files)), "---", ""]);
  await writeFile(join(dir, "plans", "20260101-m1.md"), ["# m1", "", ...body].join("\n"), "utf-8");
  const ids = phases.flatMap((phase, at) => phase.map((_, n) => `P${at + 1}.${n + 1}`));
  await writeFile(
    join(dir, "state", "milestones", "m1.yaml"),
    `milestone: m1\nplan: 20260101-m1.md\ntasks:\n${ids.map((id) => `  ${id}:\n    status: pending\n`).join("")}`,
    "utf-8",
  );
}

async function finishAll(project: string, ids: string[]): Promise<void> {
  for (const taskId of ids) await updateStatusCore({ project, milestone: "m1", taskId, status: "done" });
}

beforeEach(async () => {
  fx = await makeKnowledgeFixture();
});
afterEach(async () => {
  await fx.cleanup();
});

describe("the task file to repository mapping", () => {
  it("matches a codebases-prefixed path only against its own repository", () => {
    expect(taskFileMeetsSource(GUARD, REPO_KEY, "src/auth/")).toBe(true);
    expect(taskFileMeetsSource(`codebases/${REPO_KEY}/src/roles.ts`, REPO_KEY, "src/roles.ts")).toBe(true);
    expect(taskFileMeetsSource("codebases/demo/demo-web/src/roles.ts", REPO_KEY, "src/roles.ts")).toBe(false);
    expect(taskFileMeetsSource(`codebases/${REPO_KEY}-old/src/roles.ts`, REPO_KEY, "src/roles.ts")).toBe(false);
  });

  it("reads a bare path as a path inside each repository the page lists", () => {
    expect(taskFileMeetsSource("mcp-server/src/knowledge/page.ts", "tooling", "mcp-server/src/knowledge/")).toBe(true);
    expect(taskFileMeetsSource("mcp-server/src/", "tooling", "mcp-server/src/knowledge/page.ts")).toBe(true);
    expect(taskFileMeetsSource("mcp-server/src/cli.ts", "tooling", "mcp-server/src/knowledge/")).toBe(false);
    expect(taskFileMeetsSource("src/rolesx.ts", REPO_KEY, "src/roles.ts")).toBe(false);
  });

  it("compares normalised paths, and a path naming no file meets nothing", () => {
    expect(taskFileMeetsSource("./src//auth/guard.ts", REPO_KEY, "src/auth/")).toBe(true);
    expect(taskFileMeetsSource(`codebases/${REPO_KEY}/src/x/../roles.ts`, REPO_KEY, "src/roles.ts")).toBe(true);
    for (const empty of [".", "./", ""]) {
      expect(taskFileMeetsSource(empty, REPO_KEY, "src/roles.ts")).toBe(false);
      expect(taskFileMeetsSource("src/roles.ts", REPO_KEY, empty)).toBe(false);
    }
  });

  it("lists each page with the task files that meet its sources", async () => {
    await writeKnowledgeBase(fx.projectsDir, PROJECT, [
      rolesPage(fx.stampCommit),
      {
        topic: "tooling",
        title: "Tooling",
        sources: { tooling: ["mcp-server/src/knowledge/"] },
        verified: { tooling: { date: "2026-10-01", commit: "abc1234" } },
      },
    ]);
    const line = await knowledgeLine(rootsFromProjectsDir(fx.projectsDir), PROJECT, [
      GUARD,
      "mcp-server/src/knowledge/page.ts",
      "docs/unrelated.md",
    ]);
    expect(line).toEqual({
      pages: [
        { topic: "roles", page: `domains/it/projects/${PROJECT}/knowledge/roles.md`, files: [GUARD] },
        { topic: "tooling", page: `domains/it/projects/${PROJECT}/knowledge/tooling.md`, files: ["mcp-server/src/knowledge/page.ts"] },
      ],
      reminder: KNOWLEDGE_LINE_REMINDER,
    });
    expect(KNOWLEDGE_LINE_REMINDER).not.toMatch(/steward/i);
  });
});

describe("the knowledge line in complete", () => {
  it("names the page whose directory source a plan file falls under, with the matching file", async () => {
    await seedMilestone(PROJECT, [[[GUARD, "docs/notes.md"]]]);
    await finishAll(PROJECT, ["P1.1"]);
    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result.knowledge).toEqual({
      pages: [{ topic: "roles", page: `domains/it/projects/${PROJECT}/knowledge/roles.md`, files: [GUARD] }],
      reminder: KNOWLEDGE_LINE_REMINDER,
    });
  });

  it("adds no knowledge field when no page's sources meet the plan's files", async () => {
    await seedMilestone(PROJECT, [[[`codebases/${REPO_KEY}/README.md`, "docs/notes.md"]]]);
    await finishAll(PROJECT, ["P1.1"]);
    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result).not.toHaveProperty("knowledge");
  });

  it("names what a project without knowledge/ lacks: the spec, the decisions of the work and the folders it changed, and writes nothing", async () => {
    const dir = join(fx.projectsDir, "plain");
    await seedMilestone("plain", [[[GUARD, "docs/notes.md"]]]);
    await mkdir(join(dir, "specs"), { recursive: true });
    await mkdir(join(dir, "decisions"), { recursive: true });
    await writeFile(join(dir, "specs", "sign-in.md"), "# sign-in\n\nRests on decisions/2025-01-02-one-door.md.\n", "utf-8");
    await writeFile(join(dir, "decisions", "2025-01-02-one-door.md"), "# One door\n", "utf-8");
    await writeFile(join(dir, "decisions", "2025-01-03-other-work.md"), "# Other work\n", "utf-8");
    await writeFile(join(dir, "plans", "20260101-m1.md"), `# m1\n\n## Spec\nspecs/sign-in.md\n\n## Phase 1: P\n\n${task("P1.1", [GUARD, "docs/notes.md"])}`, "utf-8");
    await finishAll("plain", ["P1.1"]);
    const { knowledge } = await completeCore({ project: "plain", milestone: "m1" });
    expect(knowledge.pages).toEqual([]);
    expect(knowledge.lacks).toEqual([
      { topic: "sign-in", from: ["domains/it/projects/plain/specs/sign-in.md"] },
      { topic: "one-door", from: ["domains/it/projects/plain/decisions/2025-01-02-one-door.md"] },
      { topic: "auth", from: [`codebases/${REPO_KEY}/src/auth/`] },
    ]);
    expect(knowledge.reminder).toContain("knowledge-propose");
    expect(existsSync(join(dir, "knowledge"))).toBe(false);
  });

  it("names at most five, the pages the work touched counted in, and nothing for a plan closed as overtaken", async () => {
    const folders = ["mail", "money", "stock", "ovens", "slots", "labels"].map((name) => `codebases/${REPO_KEY}/src/${name}/a.ts`);
    await seedMilestone(PROJECT, [[[GUARD, ...folders]]]);
    await finishAll(PROJECT, ["P1.1"]);
    const { knowledge } = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(knowledge.pages).toHaveLength(1);
    expect(knowledge.lacks.map(({ topic }: { topic: string }) => topic)).toEqual(["mail", "money", "stock", "ovens"]);

    await seedMilestone("late", [[folders]]);
    expect(await completeCore({ project: "late", milestone: "m1", outcome: "superseded", reason: "overtaken" })).not.toHaveProperty("knowledge");
  });

  it("reads a page whose frontmatter does not parse as no sources, and completes as before", async () => {
    await writeFile(join(fx.projectsDir, PROJECT, "knowledge", "roles.md"), renderPage(rolesPage(fx.stampCommit)).replace("topic: roles", "topic: ["), "utf-8");
    await seedMilestone(PROJECT, [[[GUARD]]]);
    await finishAll(PROJECT, ["P1.1"]);
    const result = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(result.outcome).toBeDefined();
    expect(result).not.toHaveProperty("knowledge");
  });
});

describe("the knowledge line at a phase close", () => {
  it("prints the line for the closed phase's files only when its last open task closes", async () => {
    await seedMilestone(PROJECT, [
      [["docs/one.md"], [GUARD]],
      [[`codebases/${REPO_KEY}/src/roles.ts`]],
    ]);
    const first = await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
    expect(first).not.toHaveProperty("knowledge");

    const closing = await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.2", status: "done" });
    expect(closing.handoff).toMatch(/^Phase 1 is closed: /);
    expect(closing.knowledge.pages).toEqual([expect.objectContaining({ topic: "roles", files: [GUARD] })]);

    const last = await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P2.1", status: "done" });
    expect(last).not.toHaveProperty("handoff");
    expect(last.knowledge.pages[0].files).toEqual([`codebases/${REPO_KEY}/src/roles.ts`]);
  });

  it("prints nothing when the closed phase's files meet no page", async () => {
    await seedMilestone(PROJECT, [[["docs/one.md"]], [[GUARD]]]);
    const closing = await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
    expect(closing.handoff).toBeDefined();
    expect(closing).not.toHaveProperty("knowledge");
  });
});

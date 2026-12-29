import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PROJECT, REPO_KEY, commitFiles, git, makeKnowledgeFixture, renderPage, type KnowledgeFixture } from "./helpers/knowledge-fixture";

let fx: KnowledgeFixture;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: fx.root, domain: "it", projectsDir: fx.projectsDir, codebasesDir: fx.codebasesDir };
  },
}));

import { completeCore, updateStatusCore } from "../commands/core";
import { KNOWLEDGE_LINE_REMINDER } from "../knowledge/intersect";

/** The close of a phase and of a plan finds the working copy its tasks name, and reads the pages there. */

const task = (id: string, files: string[]): string =>
  `- task: ${id}\n  name: t\n  files: [${files.join(", ")}]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: true\n  done: ok\n`;

const COPY = "codebases/demo/.worktrees/feature/demo-api";
let copy: string;

async function seed(files: string[]): Promise<void> {
  const dir = join(fx.projectsDir, PROJECT);
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await writeFile(join(dir, "plans", "20260101-m1.md"), `# m1\n\n## Phase 1: P\n\n${task("P1.1", files)}\n---\n`);
  await writeFile(join(dir, "state", "milestones", "m1.yaml"), "milestone: m1\nplan: 20260101-m1.md\ntasks:\n  P1.1:\n    status: pending\n");
}

const sharedPage = (topic: string, path: string): string =>
  renderPage({ topic, title: topic, sources: { [REPO_KEY]: [path] }, verified: { [REPO_KEY]: { date: "2026-10-01", commit: fx.stampCommit } }, currentTruth: [`About ${topic}.`] });

beforeEach(async () => {
  fx = await makeKnowledgeFixture({ git: true });
  copy = join(fx.root, COPY);
  git(fx.repoDir, ["worktree", "add", "-q", "-b", "feature", copy]);
  await mkdir(join(copy, "docs", "project", "knowledge"), { recursive: true });
  await writeFile(join(copy, "docs", "project", "knowledge", "labels.md"), sharedPage("labels", "src/labels/"));
  await commitFiles(copy, { "src/labels/print.ts": "export const print = 1;\n" }, "Labels");
});
afterEach(() => fx.cleanup());

const line = (): Promise<void> => writeFile(join(fx.projectsDir, PROJECT, "project.md"), `**Shared pages**: ${REPO_KEY}\n`);

describe("a plan whose tasks lie in a working copy", () => {
  it.each(["phase", "plan"])("names the page of that copy and the copy itself at the close of a %s", async (which) => {
    await line();
    await seed([`${COPY}/src/labels/print.ts`, `${COPY}/src/ovens/new.ts`]);
    const phase = await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
    const { knowledge } = which === "phase" ? phase : await completeCore({ project: PROJECT, milestone: "m1" });
    expect(knowledge.pages).toEqual([{ topic: "labels", page: `${COPY}/docs/project/knowledge/labels.md`, files: [`codebases/${REPO_KEY}/src/labels/print.ts`] }]);
    expect(knowledge.reminder).toContain(KNOWLEDGE_LINE_REMINDER);
    expect(knowledge.reminder).toContain(`copy "${COPY}"`);
    expect(knowledge.reminder).toContain("last, once the code of the change stands");
    if (which === "plan") expect(knowledge.lacks.map(({ topic }: { topic: string }) => topic)).toEqual(["ovens"]);
  });

  it("meets a page that spells the repository's name another way", async () => {
    await line();
    const file = join(copy, "docs", "project", "knowledge", "labels.md");
    await writeFile(file, sharedPage("labels", "src/labels/").split(`  ${REPO_KEY}:`).join(`  ./${REPO_KEY}:`));
    await seed([`${COPY}/src/labels/print.ts`]);
    await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
    const { knowledge } = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(knowledge.pages.map(({ topic }: { topic: string }) => topic)).toEqual(["labels"]);
  });

  it("says a fault of the line in place of the pages", async () => {
    await writeFile(join(fx.projectsDir, PROJECT, "project.md"), "**Shared pages**:\n");
    await seed([`${COPY}/src/labels/print.ts`]);
    await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
    const { knowledge } = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(knowledge).toMatchObject({ pages: [], reminder: expect.stringContaining("empty line") });
  });

  it("without the line is answered as before", async () => {
    await seed([`codebases/${REPO_KEY}/src/roles.ts`]);
    await updateStatusCore({ project: PROJECT, milestone: "m1", taskId: "P1.1", status: "done" });
    const { knowledge } = await completeCore({ project: PROJECT, milestone: "m1" });
    expect(knowledge.pages).toEqual([{ topic: "roles", page: `domains/it/projects/${PROJECT}/knowledge/roles.md`, files: [`codebases/${REPO_KEY}/src/roles.ts`] }]);
    expect(knowledge.reminder).not.toContain("copy");
    expect(knowledge).not.toHaveProperty("note");
  });
});

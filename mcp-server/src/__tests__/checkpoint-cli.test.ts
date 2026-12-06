import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { CommandError } from "../commands/core";
import { checkpointCore } from "../notes/checkpoint";
import { NOTES_START } from "../notes/working-notes";
import { readActivityEvents, ACTIVITY_EVENTS_PATH } from "../activity/store";

const PLAN = [
  "# m1",
  "",
  "## Done When",
  "- It works (meets: SC-001)",
  "",
  "- task: P1.1",
  "  name: Core",
  "  blockedBy: []",
  "  verify: npm test core",
  "",
  "- task: P1.2",
  "  name: CLI",
  "  blockedBy: [P1.1]",
  "  verify: npm test cli",
  "",
].join("\n");

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "demo");
const notesFile = (): string => join(projectDir(), "state", "notes", "m1.md");

async function seed(tasks: string): Promise<void> {
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "plans", "20260101-m1.md"), PLAN, "utf-8");
  await writeFile(
    join(projectDir(), "state", "milestones", "m1.yaml"),
    `milestone: m1\nplan: 20260101-m1.md\ntasks:\n${tasks}`,
    "utf-8",
  );
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "checkpoint-cli-"));
  await seed("  P1.1:\n    status: in_progress\n");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("checkpointCore", () => {
  it("creates the notes file on a first checkpoint", async () => {
    const result = await checkpointCore({ project: "demo", milestone: "m1" });
    expect(result).toEqual({ notesPath: "domains/it/projects/demo/state/notes/m1.md", changed: true });
    const text = await readFile(notesFile(), "utf-8");
    expect(text).toContain(NOTES_START);
    expect(text).toContain("- continue P1.1 Core — verify: `npm test core`");
    expect(text).toContain("- [ ] It works (meets: SC-001)");
  });

  it("reports unchanged on a second checkpoint and leaves the file byte-identical", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    const first = await readFile(notesFile(), "utf-8");
    expect(await checkpointCore({ project: "demo", milestone: "m1" })).toMatchObject({ changed: false });
    expect(await readFile(notesFile(), "utf-8")).toBe(first);
  });

  it("refreshes the generated part on a state change and keeps what the agent added", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    const added = (await readFile(notesFile(), "utf-8")) + "- the parser lives in src/x.ts\n";
    await writeFile(notesFile(), added, "utf-8");
    await seed("  P1.1:\n    status: done\n");

    expect(await checkpointCore({ project: "demo", milestone: "m1" })).toMatchObject({ changed: true });
    const text = await readFile(notesFile(), "utf-8");
    expect(text).toContain("- P1.2 CLI — verify: `npm test cli`");
    expect(text.endsWith("- the parser lives in src/x.ts\n")).toBe(true);
  });

  it("keeps a hand-written notes file whole on its first checkpoint", async () => {
    await mkdir(join(projectDir(), "state", "notes"), { recursive: true });
    const handWritten = "# m1: working notes\n\n## Setup\n\n- branch feature/x\n";
    await writeFile(notesFile(), handWritten, "utf-8");
    await checkpointCore({ project: "demo", milestone: "m1" });
    expect((await readFile(notesFile(), "utf-8")).endsWith(`\n\n${handWritten}`)).toBe(true);
  });

  it("records a handoff with the task in progress and the next action, and returns a one-line prompt", async () => {
    const result = await checkpointCore({ project: "demo", milestone: "m1", handoff: true });
    expect(result.handoffId).toMatch(/^h-[0-9a-f]{6}$/);
    expect(result.resumePrompt).not.toContain("\n");
    expect(result.resumePrompt).toContain(result.handoffId);
    expect(result.resumePrompt).toContain("demo");
    expect(result.resumePrompt).toContain(
      `node mcp-server/dist/cli.js resume '{"project":"demo","milestone":"m1","handoff":"${result.handoffId}"}'`,
    );

    const { events } = await readActivityEvents(join(TEST_ROOT, ACTIVITY_EVENTS_PATH));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "session-handoff",
      project: "demo",
      milestone: "m1",
      task: "P1.1",
      meta: { handoffId: result.handoffId, nextAction: "continue P1.1 Core" },
    });
  });

  it("records nothing without a handoff", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    const { events } = await readActivityEvents(join(TEST_ROOT, ACTIVITY_EVENTS_PATH));
    expect(events).toHaveLength(0);
  });

  it("fails naming the field on an unknown milestone, an unknown project or a bad handoff", async () => {
    await expect(checkpointCore({ project: "demo", milestone: "nope" })).rejects.toMatchObject({
      details: { field: "milestone" },
    });
    await expect(checkpointCore({ project: "ghost", milestone: "m1" })).rejects.toMatchObject({
      details: { field: "project" },
    });
    await expect(checkpointCore({ project: "demo", milestone: "m1", handoff: "yes" })).rejects.toBeInstanceOf(CommandError);
    await expect(checkpointCore({ project: "demo" })).rejects.toMatchObject({ details: { field: "milestone" } });
  });
});

describe("checkpoint in the CLI", () => {
  const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("appears in help and in dispatch, loaded lazily", () => {
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}checkpoint .*requires: project, milestone; optional handoff:true/m);
    expect(cli).toContain('"checkpoint": cmdCheckpoint,');
    expect(cli.slice(0, cli.indexOf("function parseArgs"))).not.toMatch(/notes\/checkpoint/);
  });
});

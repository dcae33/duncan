import { mkdtemp, rm, mkdir, writeFile, readFile, stat } from "node:fs/promises";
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

import { checkpointCore } from "../notes/checkpoint";
import { resumeCore } from "../notes/resume";
import { appendActivityEvent, readActivityEvents, ACTIVITY_EVENTS_PATH } from "../activity/store";

const PLAN = [
  "# m1",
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
const storePath = (): string => join(TEST_ROOT, ACTIVITY_EVENTS_PATH);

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

/** Activity on the milestone at a given offset from now. */
async function activityAt(offsetMs: number): Promise<void> {
  await appendActivityEvent(storePath(), {
    ts: new Date(Date.now() + offsetMs).toISOString(),
    kind: "task-status",
    project: "demo",
    milestone: "m1",
    task: "P1.1",
    meta: { status: "in_progress" },
  });
}

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "resume-cli-"));
  await seed("  P1.1:\n    status: in_progress\n");
});
afterEach(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("resumeCore", () => {
  it("finds the handoff a checkpoint recorded and names its next action", async () => {
    await activityAt(-60_000);
    const { handoffId } = await checkpointCore({ project: "demo", milestone: "m1", handoff: true });
    const result = await resumeCore({ project: "demo", milestone: "m1", handoff: handoffId });
    expect(result).toEqual({
      notesPath: "domains/it/projects/demo/state/notes/m1.md",
      nextAction: "continue P1.1 Core",
      inProgress: ["P1.1"],
      handoff: { id: handoffId, found: true },
      notesBehind: false,
    });

    const { events } = await readActivityEvents(storePath());
    expect(events[events.length - 1]).toMatchObject({
      kind: "session-resumed",
      project: "demo",
      milestone: "m1",
      task: "P1.1",
      meta: { handoffId, notesBehind: false },
    });
  });

  it("reports an unknown handoff id as not found and still resumes", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    const result = await resumeCore({ project: "demo", milestone: "m1", handoff: "h-000000" });
    expect(result.handoff).toEqual({ id: "h-000000", found: false });
    expect(result.nextAction).toBe("continue P1.1 Core");
  });

  it("has a null handoff and no handoff id on the event when none is named", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    expect((await resumeCore({ project: "demo", milestone: "m1" })).handoff).toBeNull();
    const { events } = await readActivityEvents(storePath());
    expect(events[events.length - 1].meta).toEqual({ notesBehind: false });
  });

  it("says the notes are behind when the milestone has activity after the latest checkpoint", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    await activityAt(60_000);
    expect((await resumeCore({ project: "demo", milestone: "m1" })).notesBehind).toBe(true);
  });

  it("counts neither the governor's own records nor another milestone's activity", async () => {
    await activityAt(-60_000);
    await checkpointCore({ project: "demo", milestone: "m1" });
    const later = new Date(Date.now() + 60_000).toISOString();
    await appendActivityEvent(storePath(), { ts: later, kind: "task-claimed", project: "demo", milestone: "m2", task: "P1.1" });
    await appendActivityEvent(storePath(), { ts: later, kind: "session-handoff", project: "demo", milestone: "m1", meta: {} });
    expect((await resumeCore({ project: "demo", milestone: "m1" })).notesBehind).toBe(false);
  });

  it("rebuilds a stale generated part without counting the refresh as a checkpoint", async () => {
    await checkpointCore({ project: "demo", milestone: "m1" });
    const checkpointed = (await stat(notesFile())).mtimeMs;
    await activityAt(60_000);
    await seed("  P1.1:\n    status: done\n");

    const result = await resumeCore({ project: "demo", milestone: "m1" });
    expect(result).toMatchObject({ nextAction: "P1.2 CLI", inProgress: [], notesBehind: true });
    expect(await readFile(notesFile(), "utf-8")).toContain("- P1.2 CLI — verify: `npm test cli`");
    // utimes keeps whole milliseconds.
    expect(Math.abs((await stat(notesFile())).mtimeMs - checkpointed)).toBeLessThan(1);
    expect((await resumeCore({ project: "demo", milestone: "m1" })).notesBehind).toBe(true);
  });

  it("writes the notes file first when the milestone has none", async () => {
    const result = await resumeCore({ project: "demo", milestone: "m1" });
    expect(result.nextAction).toBe("continue P1.1 Core");
    expect(await readFile(notesFile(), "utf-8")).toContain("## Checkpoint: m1");
    expect(result.notesBehind).toBe(false);

    await rm(notesFile());
    await activityAt(-60_000);
    expect((await resumeCore({ project: "demo", milestone: "m1" })).notesBehind).toBe(true);
  });

  it("keeps its output to a few lines of JSON, never the notes themselves", async () => {
    await mkdir(join(projectDir(), "state", "notes"), { recursive: true });
    await writeFile(notesFile(), "# m1\n\n" + "- a long agent note about the codebase\n".repeat(500), "utf-8");
    const result = await resumeCore({ project: "demo", milestone: "m1", handoff: "h-abcdef" });
    expect(JSON.stringify(result).length).toBeLessThan(400);
    expect(JSON.stringify(result)).not.toContain("agent note");
  });

  it("fails naming the field on a malformed handoff or an unknown milestone", async () => {
    await expect(resumeCore({ project: "demo", milestone: "m1", handoff: 7 })).rejects.toMatchObject({
      details: { field: "handoff" },
    });
    await expect(resumeCore({ project: "demo", milestone: "nope" })).rejects.toMatchObject({
      details: { field: "milestone" },
    });
  });
});

describe("resume in the CLI", () => {
  const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("appears in help and in dispatch, loaded lazily", () => {
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}resume .*requires: project, milestone; optional handoff/m);
    expect(cli).toContain('"resume": cmdResume,');
    expect(cli.slice(0, cli.indexOf("function parseArgs"))).not.toMatch(/notes\/resume/);
  });
});

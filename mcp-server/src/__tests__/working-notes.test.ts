// The plan parser reaches config.ts, whose import.meta cannot load under the test transform.
jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent", codebasesDir: "/nonexistent" } }));

import { ACTIVITY_KINDS } from "../activity/store";
import {
  NOTES_END,
  NOTES_START,
  buildNotesView,
  mergeNotes,
  renderNotesBlock,
  type NotesInput,
} from "../notes/working-notes";
import { parseDoneWhen } from "../templates/plan";
import { parsePlanTasks } from "../tools/get-next-tasks";

const PLAN = [
  "# m1",
  "",
  "## Done When",
  "- The thing works end to end (meets: SC-001)",
  "",
  "## Phase 1: First",
  "",
  "- task: P1.1",
  "  name: Build the core",
  "  blockedBy: []",
  "  verify: npm test core",
  "",
  "- task: P1.2",
  "  name: Wire the CLI",
  "  blockedBy: [P1.1]",
  "  verify: npm test cli",
  "",
  "- task: P1.3",
  "  name: Try the spike",
  "  blockedBy: []",
  "  verify: npm test spike",
  "",
  "## Phase 2: Second",
  "",
  "- task: P2.1",
  "  name: Ship the docs",
  "  blockedBy: [P1.2]",
  "  verify: npm test docs",
  "",
  "- task: P2.2",
  "  name: Wait on the vendor",
  "  blockedBy: []",
  "  verify: npm test vendor",
  "",
  "- task: P2.3",
  "  name: Polish",
  "  blockedBy: []",
  "  verify: npm test polish",
  "",
].join("\n");

function fixture(states: NotesInput["states"]): NotesInput {
  return { milestone: "m1", plan: "20260101-m1.md", doneWhen: parseDoneWhen(PLAN), tasks: parsePlanTasks(PLAN), states };
}

const STATES: NotesInput["states"] = {
  "P1.1": { status: "done" },
  "P1.2": { status: "in_progress" },
  "P1.3": { status: "superseded", reason: "decision 2026-10-01 dropped the spike" },
  "P2.2": { status: "blocked", blocker: "vendor API key not issued" },
};

describe("the working-notes block", () => {
  it("renders a fixture milestone as expected", () => {
    expect(renderNotesBlock(fixture(STATES))).toBe(
      [
        NOTES_START,
        "## Checkpoint: m1",
        "",
        "Plan: `plans/20260101-m1.md`",
        "",
        "### Done When",
        "- [ ] The thing works end to end (meets: SC-001)",
        "",
        "### Tasks",
        "- Done (1): P1.1",
        "- In progress: P1.2 Wire the CLI",
        "- Blocked: P2.2 Wait on the vendor (blocker: vendor API key not issued)",
        "- Superseded: P1.3 Try the spike (reason: decision 2026-10-01 dropped the spike)",
        "- Pending (2): P2.1, P2.3",
        "",
        "### Next actions",
        "- continue P1.2 Wire the CLI — verify: `npm test cli`",
        "- P2.3 Polish — verify: `npm test polish`",
        NOTES_END,
      ].join("\n"),
    );
  });

  it("is byte-identical when rendered twice from the same state", () => {
    expect(renderNotesBlock(fixture(STATES))).toBe(renderNotesBlock(fixture({ ...STATES })));
  });

  it("names the task in progress first, else the first unblocked pending task, else completion", () => {
    expect(buildNotesView(fixture(STATES)).nextAction).toBe("continue P1.2 Wire the CLI");
    expect(buildNotesView(fixture({})).nextAction).toBe("P1.1 Build the core");
    const allClosed = Object.fromEntries(parsePlanTasks(PLAN).map((task) => [task.task, { status: "done" }]));
    expect(buildNotesView(fixture(allClosed)).nextAction).toBe("complete the milestone");
    const stuck = { ...allClosed, "P2.3": { status: "blocked", blocker: "x" } };
    expect(buildNotesView(fixture(stuck)).nextAction).toBeNull();
    expect(renderNotesBlock(fixture(stuck))).toContain("- none unblocked: clear a blocker first");
  });

  it("reads legacy completed as done and lists a task only the state knows after the plan's", () => {
    const view = buildNotesView(fixture({ "P1.1": { status: "completed" }, "P9.1": { status: "in_progress" } }));
    expect(view.done.map((task) => task.id)).toEqual(["P1.1"]);
    expect(view.inProgress.map((task) => task.id)).toEqual(["P9.1"]);
    expect(view.next.map((task) => task.id)).toEqual(["P1.2", "P1.3", "P2.2", "P2.3"]);
  });
});

describe("mergeNotes", () => {
  const block = renderNotesBlock(fixture(STATES));

  it("frames a new file with a heading and an agent part", () => {
    const text = mergeNotes(null, block, "m1");
    expect(text.startsWith("# m1: working notes\n\n" + NOTES_START)).toBe(true);
    expect(text).toContain(`${NOTES_END}\n\n## Agent notes\n`);
  });

  it("replaces only the generated part and keeps the agent part verbatim", () => {
    const agentPart = "\n\n## Agent notes\n\n- the parser lives in src/x.ts\n  - and it  keeps   odd spacing\n";
    const before = `# m1: working notes\n\nhand intro\n\n${renderNotesBlock(fixture({}))}${agentPart}`;
    const after = mergeNotes(before, block, "m1");
    expect(after).toBe(`# m1: working notes\n\nhand intro\n\n${block}${agentPart}`);
    expect(mergeNotes(after, block, "m1")).toBe(after);
  });

  it("keeps a hand-written file without markers whole, after the block", () => {
    const handWritten = "# m1: working notes\n\nPlan: plans/x.md\n\n## Setup (P1.1)\n\n- branch feature/x\n";
    const merged = mergeNotes(handWritten, block, "m1");
    expect(merged).toBe(`${block}\n\n${handWritten}`);
    expect(mergeNotes(merged, block, "m1")).toBe(merged);
  });

  it("treats a file with only a start marker as hand-written", () => {
    const broken = `${NOTES_START}\nhalf a block\n`;
    expect(mergeNotes(broken, block, "m1")).toBe(`${block}\n\n${broken}`);
  });
});

describe("the handoff event kinds", () => {
  it("are part of the activity vocabulary", () => {
    expect(ACTIVITY_KINDS.sessionHandoff).toBe("session-handoff");
    expect(ACTIVITY_KINDS.sessionResumed).toBe("session-resumed");
  });
});

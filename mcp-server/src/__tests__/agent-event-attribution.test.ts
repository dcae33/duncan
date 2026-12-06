import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// The plan parser's module graph reaches config.ts, whose `import.meta` cannot load under the test
// transform; nothing here reads the ambient config.
jest.mock("../config.js", () => ({
  config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent", codebasesDir: "/nonexistent" },
}));

import type { ActivityEvent } from "../activity/store";
import type { AgentEvent, AgentEventWorkflow } from "../metrics/agent-event";
import { type PlanTaskIndex, attributeEvents, loadAttributionSources } from "../metrics/attribution";

const PLANS: PlanTaskIndex = { demo: { m1: ["P1.1", "P1.2"] } };

const at = (seconds: number): string => new Date(Date.parse("2026-10-01T09:00:00.000Z") + seconds * 1000).toISOString();

let seq = 0;
function call(sessionId: string, seconds: number, extra: Partial<AgentEvent> = {}): AgentEvent {
  seq++;
  return {
    v: 1,
    kind: "tool-call",
    host: "h",
    sessionId,
    ts: at(seconds),
    cwd: "/work",
    tool: "Read",
    toolUseId: `tu_${seq}`,
    status: "ok",
    ...extra,
  };
}

function workflow(sessionId: string, seconds: number, flow: AgentEventWorkflow, extra: Partial<AgentEvent> = {}) {
  return call(sessionId, seconds, { tool: "Bash", target: `node mcp-server/dist/cli.js ${flow.command}`, workflow: [flow], ...extra });
}

const claim = (sessionId: string, seconds: number, task: string, milestone = "m1") =>
  workflow(sessionId, seconds, { command: "claim-task", project: "demo", milestone, task });

const done = (sessionId: string, seconds: number, task: string) =>
  workflow(sessionId, seconds, { command: "update-status", project: "demo", milestone: "m1", task, status: "done" });

describe("attributeEvents", () => {
  it("attributes each stretch of a session to the task claimed before it", () => {
    const events = [
      call("s", 1),
      claim("s", 2, "P1.1"),
      call("s", 3),
      done("s", 4, "P1.1"),
      call("s", 5),
      claim("s", 6, "P1.2"),
      call("s", 7),
    ];
    const { events: out, rejectedClaims } = attributeEvents(events, { plans: PLANS });
    expect(out.map((event) => event.attribution.task ?? null)).toEqual([
      null,
      "P1.1",
      "P1.1",
      "P1.1", // the call that closes a task still belongs to it
      null,
      "P1.2",
      "P1.2",
    ]);
    expect(out[4].attribution).toMatchObject({ project: "demo", milestone: "m1", basis: "claim" });
    expect(rejectedClaims).toEqual([]);
  });

  it("applies every call a chained command makes, in order", () => {
    const boundary = call("s", 4, {
      tool: "Bash",
      target: "node mcp-server/dist/cli.js update-status",
      workflow: [
        { command: "update-status", project: "demo", milestone: "m1", task: "P1.1", status: "done" },
        { command: "claim-task", project: "demo", milestone: "m1", task: "P1.2" },
      ],
    });
    const closing = call("s", 6, {
      tool: "Bash",
      target: "node mcp-server/dist/cli.js update-status",
      workflow: [
        { command: "update-status", project: "demo", milestone: "m1", task: "P1.2", status: "done" },
        { command: "complete", project: "demo", milestone: "m1" },
      ],
    });
    const events = [claim("s", 1, "P1.1"), call("s", 2), boundary, call("s", 5), closing, call("s", 7)];
    const { events: out, rejectedClaims } = attributeEvents(events, { plans: PLANS });
    expect(out.map((event) => event.attribution.task ?? null)).toEqual([
      "P1.1",
      "P1.1",
      "P1.2", // a command that claims belongs to the task it claims
      "P1.2", // the second call in the chain is not lost
      "P1.2", // a command that only ends belongs to what it ends
      null,
    ]);
    expect(out[5].attribution).toMatchObject({ project: "demo", basis: "claim" });
    expect(out[5].attribution.milestone).toBeUndefined();
    expect(rejectedClaims).toEqual([]);
  });

  it("orders each session by time, whatever order the events arrive in", () => {
    const events = [call("s", 9), claim("s", 2, "P1.1"), call("s", 1)];
    const out = attributeEvents(events, { plans: PLANS }).events;
    expect(out.map((event) => event.attribution.task ?? null)).toEqual(["P1.1", "P1.1", null]);
  });

  it("attributes by path before any claim, project only, and labels the rest unattributed", () => {
    const events = [
      call("s", 1, { target: "/work/codebases/demo/src/app.ts" }),
      call("s", 2, { cwd: "/work/domains/it/projects/demo" }),
      call("s", 3, { target: "/work/codebases/unknown-repo/x.ts" }),
      call("s", 4, { target: "/etc/hosts" }),
    ];
    const out = attributeEvents(events, { projects: ["demo"] }).events.map((event) => event.attribution);
    expect(out[0]).toEqual({ project: "demo", basis: "path" });
    expect(out[1]).toEqual({ project: "demo", basis: "path" });
    // The session named demo at its first event, so what follows is kept for it.
    expect(out[2]).toEqual({ project: "demo", basis: "kept" });
    expect(out[3]).toEqual({ project: "demo", basis: "kept" });
    const alone = attributeEvents([call("t", 1, { target: "/work/codebases/unknown-repo/x.ts" })], { projects: ["demo"] });
    expect(alone.events[0].attribution).toEqual({ basis: "unattributed" });
  });

  it("lets a subagent inherit what its parent was working on when it was spawned", () => {
    const events = [
      claim("p", 1, "P1.1"),
      call("p", 2, { tool: "Agent", target: "implementer", toolUseId: "tu_spawn" }),
      { v: 1, kind: "subagent-start", host: "h", sessionId: "a", parentSessionId: "p", ts: at(3) } as AgentEvent,
      call("a", 4, { parentSessionId: "p" }),
      claim("a", 5, "P1.2", "M1"), // its own claim takes over (milestone phrasing normalized)
      call("a", 6, { parentSessionId: "p" }),
      done("p", 7, "P1.1"),
      { v: 1, kind: "subagent-start", host: "h", sessionId: "late", parentSessionId: "p", ts: at(8) } as AgentEvent,
      call("late", 9, { parentSessionId: "p" }),
    ];
    events[4].parentSessionId = "p";
    const out = attributeEvents(events, { plans: PLANS }).events.map((event) => event.attribution);
    expect(out[2]).toMatchObject({ project: "demo", task: "P1.1", basis: "inherited" });
    expect(out[3]).toMatchObject({ task: "P1.1", basis: "inherited" });
    expect(out[5]).toMatchObject({ milestone: "m1", task: "P1.2", basis: "claim" });
    // Spawned after the parent closed its task: the milestone carries over, the task does not.
    expect(out[8]).toMatchObject({ project: "demo", milestone: "m1", basis: "inherited" });
    expect(out[8].task).toBeUndefined();
  });

  it("clears the milestone when the session completes it", () => {
    const events = [
      claim("s", 1, "P1.2"),
      done("s", 2, "P1.2"),
      workflow("s", 3, { command: "complete", project: "demo", milestone: "m1" }),
      call("s", 4),
    ];
    const out = attributeEvents(events, { plans: PLANS }).events.map((event) => event.attribution);
    expect(out[2]).toMatchObject({ milestone: "m1" });
    expect(out[3]).toEqual({ project: "demo", basis: "claim" });
  });

  it("reports claims nothing corroborates instead of trusting them", () => {
    const activity: ActivityEvent[] = [
      { v: 1, ts: at(0), kind: "task-claimed", project: "demo", milestone: "unplanned", task: "T1" },
    ];
    const events = [
      claim("s", 1, "P9.9"), // not in the plan
      claim("s", 2, "P1.1", "m1"),
      claim("s", 3, "P1.2", "m1"),
      call("s", 4),
    ];
    events[2].status = "error"; // the claim itself failed
    const extra = [
      claim("t", 1, "T1", "unplanned"), // no plan, but the activity log recorded the claim
      claim("u", 1, "T2", "unplanned"), // neither knows it
    ];
    const result = attributeEvents([...events, ...extra], { plans: PLANS, activity });
    expect(result.rejectedClaims.map((rejected) => [rejected.sessionId, rejected.task, rejected.reason])).toEqual([
      ["s", "P9.9", "task-not-in-plan"],
      ["s", "P1.2", "call-failed"],
      ["u", "T2", "uncorroborated"],
    ]);
    expect(result.events[3].attribution.task).toBe("P1.1");
    expect(result.events[4].attribution).toMatchObject({ milestone: "unplanned", task: "T1" });
    expect(result.events[5].attribution).toEqual({ basis: "unattributed" });
  });

  it("returns the attributed and unattributed shares, by events and by tokens", () => {
    const tokens = (n: number) => ({ tokens: { input: n, cacheRead: 0, cacheCreation: 0, output: 0 } });
    const events = [call("t", 1, tokens(300)), claim("s", 2, "P1.1"), call("s", 3, tokens(100))];
    const { shares } = attributeEvents(events, { plans: PLANS });
    expect(shares.events.attributed).toBeCloseTo(2 / 3);
    expect(shares.events.unattributed).toBeCloseTo(1 / 3);
    expect(shares.tokens).toEqual({ attributed: 0.25, unattributed: 0.75 });
    expect(attributeEvents([]).shares.events).toEqual({ attributed: 0, unattributed: 0 });
  });

  it("writes nothing back: the input events are left as they were", () => {
    const events = [claim("s", 1, "P1.1"), call("s", 2)];
    const before = JSON.stringify(events);
    attributeEvents(events, { plans: PLANS });
    expect(JSON.stringify(events)).toBe(before);
  });
});

describe("attribution by kept project", () => {
  const plan = (sessionId: string, seconds: number, project = "demo") =>
    workflow(sessionId, seconds, { command: "create-plan", project });
  const inFolder = (project: string) => ({ target: `/work/codebases/${project}/a.ts` });
  const known = { projects: ["demo", "other", "third"], plans: PLANS };
  const basisOf = (events: AgentEvent[], sources = known) =>
    attributeEvents(events, sources).events.map((event) => [event.attribution.project ?? null, event.attribution.basis]);

  it("keeps the project a workflow call named, project only", () => {
    const out = attributeEvents([call("s", 1), plan("s", 2), call("s", 3)], known).events;
    expect(out.map((event) => event.attribution)).toEqual([
      { project: "demo", basis: "opening" },
      { project: "demo", basis: "kept" },
      { project: "demo", basis: "kept" },
    ]);
  });

  it("lets a later workflow call replace a path and a path never replace a call", () => {
    const events = [call("s", 1, inFolder("demo")), call("s", 2), plan("s", 3, "other"), call("s", 4), call("s", 5, inFolder("third")), call("s", 6)];
    expect(basisOf(events)).toEqual([
      ["demo", "path"],
      ["demo", "kept"],
      ["other", "kept"],
      ["other", "kept"],
      ["third", "path"],
      ["other", "kept"],
    ]);
  });

  it("lets a path replace an earlier path while no call has named a project", () => {
    expect(basisOf([call("s", 1, inFolder("demo")), call("s", 2, inFolder("other")), call("s", 3)]).map((row) => row[0])).toEqual([
      "demo",
      "other",
      "other",
    ]);
  });

  it("sets nothing from a failed call or an unknown project", () => {
    const failed = plan("s", 1);
    failed.status = "error";
    const events = [failed, plan("s", 2, "nowhere"), call("s", 3)];
    expect(basisOf(events).map((row) => row[1])).toEqual(["unattributed", "unattributed", "unattributed"]);
  });

  it("leaves a claim as it was after its task ends and its milestone completes, until a call names another project", () => {
    const events = [
      plan("s", 1),
      claim("s", 2, "P1.1"),
      call("s", 3),
      done("s", 4, "P1.1"),
      workflow("s", 5, { command: "complete", project: "demo", milestone: "m1" }),
      plan("s", 6, "other"),
      call("s", 7),
    ];
    expect(basisOf(events).map((row) => row.join(":"))).toEqual([
      "demo:kept",
      "demo:claim",
      "demo:claim",
      "demo:claim",
      "demo:claim",
      "other:kept",
      "other:kept",
    ]);
  });

  it("holds a claimed project while its task is open, and against a path at any time", () => {
    const events = [
      claim("s", 1, "P1.1"),
      plan("s", 2, "other"),
      call("s", 3),
      done("s", 4, "P1.1"),
      call("s", 5, inFolder("other")),
      call("s", 6),
    ];
    expect(basisOf(events).map((row) => row.join(":"))).toEqual([
      "demo:claim",
      "demo:claim",
      "demo:claim",
      "demo:claim",
      "demo:claim",
      "demo:claim",
    ]);
  });

  it("moves a session between tasks to the project a call names, and back when it claims again", () => {
    const events = [
      claim("s", 1, "P1.1"),
      done("s", 2, "P1.1"),
      plan("s", 3),
      plan("s", 4, "other"),
      call("s", 5),
      claim("s", 6, "P1.2"),
      call("s", 7),
    ];
    const out = attributeEvents(events, known).events.map((event) => event.attribution);
    expect(out.map((entry) => `${entry.project}:${entry.basis}:${entry.task ?? "-"}`)).toEqual([
      "demo:claim:P1.1",
      "demo:claim:P1.1",
      "demo:claim:-",
      "other:kept:-",
      "other:kept:-",
      "demo:claim:P1.2",
      "demo:claim:P1.2",
    ]);
    expect(out[2].milestone).toBe("m1");
  });

  it("keeps a command that ends a task with that task even when it also names another project", () => {
    const chained = done("s", 2, "P1.1");
    chained.workflow = [...(chained.workflow ?? []), { command: "create-plan", project: "other" }];
    const out = attributeEvents([claim("s", 1, "P1.1"), chained, call("s", 3)], known).events.map((event) => event.attribution);
    expect(out.map((entry) => `${entry.project}:${entry.basis}:${entry.task ?? "-"}`)).toEqual([
      "demo:claim:P1.1",
      "demo:claim:P1.1",
      "other:kept:-",
    ]);
  });

  it("gives the opening stretch the first project named, and nothing when nothing is named", () => {
    const events = [call("s", 1), call("s", 2, { target: "/etc/hosts" }), call("s", 3, inFolder("other")), call("s", 4), call("quiet", 5), call("quiet", 6)];
    expect(basisOf(events)).toEqual([
      ["other", "opening"],
      ["other", "opening"],
      ["other", "path"],
      ["other", "kept"],
      [null, "unattributed"],
      [null, "unattributed"],
    ]);
  });

  it("gives a subagent its parent's project when the parent was between tasks", () => {
    const events = [
      claim("p", 1, "P1.1"),
      done("p", 2, "P1.1"),
      call("a", 4, { parentSessionId: "p" }),
    ];
    expect(basisOf(events).map((row) => row.join(":"))).toEqual(["demo:claim", "demo:claim", "demo:inherited"]);
  });

  it("starts a subagent from the parent's kept project and lets its own naming replace it", () => {
    const events = [
      plan("p", 1),
      call("a", 2, { parentSessionId: "p" }),
      call("a", 3, { parentSessionId: "p", ...inFolder("other") }),
      call("a", 4, { parentSessionId: "p" }),
      call("p", 5),
    ];
    expect(basisOf(events)).toEqual([
      ["demo", "kept"],
      ["demo", "kept"],
      ["other", "path"],
      ["other", "kept"],
      ["demo", "kept"],
    ]);
  });

  it("gives a subagent spawned before its parent named anything the parent's opening project", () => {
    const events = [call("p", 1), call("a", 2, { parentSessionId: "p" }), plan("p", 3, "other")];
    expect(basisOf(events)).toEqual([
      ["other", "opening"],
      ["other", "opening"],
      ["other", "kept"],
    ]);
  });
});

describe("attribution by handoff", () => {
  const handoffEvent = (handoffId: string, seconds: number, task = "P1.1", milestone = "m1"): ActivityEvent => ({
    v: 1,
    ts: at(seconds),
    kind: "session-handoff",
    project: "demo",
    milestone,
    task,
    meta: { handoffId, nextAction: `continue ${task}` },
  });
  const checkpoint = (sessionId: string, seconds: number, milestone = "m1") =>
    workflow(sessionId, seconds, { command: "checkpoint", project: "demo", milestone });
  const resume = (sessionId: string, seconds: number, handoff: string, milestone = "m1") =>
    workflow(sessionId, seconds, { command: "resume", project: "demo", milestone, handoff });

  const activity: ActivityEvent[] = [handoffEvent("h-aaaaaa", 21), handoffEvent("h-bbbbbb", 31, "P1.2")];

  it("gives the resumed session the handoff's milestone and task from its first event until its own claim", () => {
    const events = [
      claim("old", 10, "P1.1"),
      call("old", 15),
      checkpoint("old", 20),
      call("new", 100),
      resume("new", 101, "h-aaaaaa"),
      call("new", 102),
      claim("new", 103, "P1.2"),
      call("new", 104),
    ];
    const { events: out, sessionLinks, rejectedClaims } = attributeEvents(events, { plans: PLANS, activity });
    expect(out.slice(3).map((event) => event.attribution)).toEqual([
      { project: "demo", milestone: "m1", task: "P1.1", basis: "handoff" },
      { project: "demo", milestone: "m1", task: "P1.1", basis: "handoff" },
      { project: "demo", milestone: "m1", task: "P1.1", basis: "handoff" },
      { project: "demo", milestone: "m1", task: "P1.2", basis: "claim" },
      { project: "demo", milestone: "m1", task: "P1.2", basis: "claim" },
    ]);
    expect(sessionLinks).toEqual([
      {
        handoffId: "h-aaaaaa",
        fromSessionId: "old",
        toSessionId: "new",
        ts: at(101),
        project: "demo",
        milestone: "m1",
        task: "P1.1",
      },
    ]);
    expect(rejectedClaims).toEqual([]);
  });

  it("links the session whose checkpoint for the milestone is the latest at or before the handoff", () => {
    const events = [
      checkpoint("first", 5),
      checkpoint("other-milestone", 15, "m2"),
      checkpoint("second", 18),
      checkpoint("too-late", 25),
      resume("new", 100, "h-aaaaaa"),
    ];
    const { sessionLinks } = attributeEvents(events, { plans: PLANS, activity });
    expect(sessionLinks.map((link) => link.fromSessionId)).toEqual(["second"]);
    const unsent = attributeEvents([resume("new", 100, "h-aaaaaa")], { plans: PLANS, activity }).sessionLinks;
    expect(unsent).toEqual([expect.not.objectContaining({ fromSessionId: expect.anything() })]);
  });

  it("attributes nothing for an unknown handoff id and reports it", () => {
    const events = [call("new", 100), resume("new", 101, "h-ffffff"), call("new", 102)];
    const { events: out, sessionLinks, rejectedClaims } = attributeEvents(events, { plans: PLANS, activity });
    expect(out.map((event) => event.attribution.basis)).toEqual(["unattributed", "unattributed", "unattributed"]);
    expect(sessionLinks).toEqual([]);
    expect(rejectedClaims).toEqual([
      { sessionId: "new", ts: at(101), project: "demo", milestone: "m1", reason: "unknown-handoff", handoff: "h-ffffff" },
    ]);
  });

  it("follows the latest handoff when a session resumes twice", () => {
    const events = [call("new", 100), resume("new", 101, "h-aaaaaa"), call("new", 102), resume("new", 103, "h-bbbbbb"), call("new", 104)];
    const { events: out, sessionLinks } = attributeEvents(events, { plans: PLANS, activity });
    expect(out.map((event) => event.attribution.task)).toEqual(["P1.1", "P1.1", "P1.1", "P1.2", "P1.2"]);
    expect(sessionLinks.map((link) => link.handoffId)).toEqual(["h-aaaaaa", "h-bbbbbb"]);
  });

  it("does not reach back past a claim made before the resume", () => {
    const events = [claim("new", 100, "P1.2"), resume("new", 101, "h-aaaaaa"), call("new", 102)];
    const { events: out } = attributeEvents(events, { plans: PLANS, activity });
    expect(out.map((event) => [event.attribution.task, event.attribution.basis])).toEqual([
      ["P1.2", "claim"],
      ["P1.1", "handoff"],
      ["P1.1", "handoff"],
    ]);
  });

  it("does not follow a resume that failed", () => {
    const events = [resume("new", 101, "h-aaaaaa"), call("new", 102)];
    events[0].status = "error";
    const { events: out, rejectedClaims } = attributeEvents(events, { plans: PLANS, activity });
    expect(out.map((event) => event.attribution.basis)).toEqual(["unattributed", "unattributed"]);
    expect(rejectedClaims.map((claim) => claim.reason)).toEqual(["call-failed"]);
  });
});

describe("loadAttributionSources", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "attribution-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reads plan task ids (archived plans too), project names and the activity log", async () => {
    const projectsDir = join(root, "domains", "it", "projects");
    const plan = (tasks: string[]) =>
      `# plan\n\n## Phase 1\n\n${tasks.map((task) => `- task: ${task}\n  name: x\n  files: []\n  verify: true\n`).join("\n")}`;
    await mkdir(join(projectsDir, "demo", "plans", "archive"), { recursive: true });
    await writeFile(join(projectsDir, "demo", "plans", "20261001-m1.md"), plan(["P1.1", "P1.2"]));
    await writeFile(join(projectsDir, "demo", "plans", "archive", "20260801-old.md"), plan(["T1"]));
    await mkdir(join(projectsDir, "other"), { recursive: true });
    await mkdir(join(root, "assistant", "activity"), { recursive: true });
    await writeFile(
      join(root, "assistant", "activity", "events.jsonl"),
      JSON.stringify({ v: 1, ts: at(0), kind: "task-claimed", project: "demo", milestone: "m1", task: "P1.1" }) + "\n",
    );

    const sources = await loadAttributionSources(root, projectsDir);
    expect(sources.projects).toEqual(["demo", "other"]);
    expect(sources.plans).toEqual({ demo: { m1: ["P1.1", "P1.2"], old: ["T1"] }, other: {} });
    expect(sources.activity).toHaveLength(1);
  });
});

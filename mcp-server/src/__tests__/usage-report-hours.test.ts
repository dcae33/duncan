import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent } from "../metrics/agent-event";
import { appendAgentEvents } from "../metrics/agent-event-store";
import { type ReportFilters, buildUsageReport, renderUsageReportText } from "../metrics/report/index";

/**
 * Hours per project from the stored events. Alpha: s1 works 10:00 to 10:15 and 10:40 to 10:50, its
 * subagent 11:00 to 11:10, and s3 inside s1's first stretch. Beta: s2 works 10:10 to 10:20, across
 * alpha's time. s5 names alpha, then beta five minutes later. s7 names nothing; s6 has one event.
 */
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "usage-report-hours-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const at = (time: string): string => `2026-11-10T${time}:00.000Z`;

let sequence = 0;
const call = (session: string, time: string, project?: string, parent?: string): AgentEvent => {
  sequence++;
  return {
    v: AGENT_EVENT_SCHEMA_VERSION,
    kind: "tool-call",
    host: "test",
    sessionId: session,
    ...(parent === undefined ? {} : { parentSessionId: parent }),
    ts: at(time),
    tool: "Bash",
    toolUseId: `tu_${sequence}`,
    ...(project === undefined ? {} : { workflow: [{ command: "create-plan", project }] }),
  };
};

async function report(filters: ReportFilters = {}) {
  await appendAgentEvents(join(root, "store"), [
    call("s1", "10:00", "alpha"),
    call("s1", "10:05"),
    call("s1", "10:15"),
    call("s1", "10:40"),
    call("s1", "10:50"),
    call("s1a", "11:00", undefined, "s1"),
    call("s1a", "11:10", undefined, "s1"),
    call("s3", "10:00", "alpha"),
    call("s3", "10:10"),
    call("s2", "10:10", "beta"),
    call("s2", "10:20"),
    call("s5", "12:00", "alpha"),
    call("s5", "12:05", "beta"),
    call("s5", "12:10"),
    call("s7", "13:00"),
    call("s7", "13:06"),
    call("s6", "14:00"),
  ]);
  return buildUsageReport({
    rootDir: root,
    projectsDir: join(root, "projects"),
    storeDir: join(root, "store"),
    sections: ["hours"],
    filters,
    noImport: true,
    sources: { projects: ["alpha", "beta"] },
  });
}

const rowOf = (rows: Record<string, unknown>[] | undefined, project: string) => rows?.find((row) => row.project === project);

describe("the hours section", () => {
  it("reports agent and attended hours per project, counting shared time once and no pause over the gap", async () => {
    const section = (await report()).sections.hours;
    expect(section?.basis).toBe("measured");
    // Alpha: s1's 15 and 10 minutes (the 25 minute pause is left out), s3 inside them, the subagent's 10 for the agent only.
    expect(rowOf(section?.rows, "alpha")).toMatchObject({ sessions: 3, agentHours: 0.583, attendedHours: 0.417 });
    // Beta: s2's 10 minutes, and s5's 10, whose first stretch closes on the event that names beta.
    expect(rowOf(section?.rows, "beta")).toMatchObject({ sessions: 2, agentHours: 0.333, attendedHours: 0.333 });
    // A session that names nothing has its own row; a single event is a session with no time.
    expect(rowOf(section?.rows, "(unattributed)")).toMatchObject({ sessions: 2, agentHours: 0.1, attendedHours: 0.1 });
    // The total counts the time alpha and beta share once.
    expect(rowOf(section?.rows, "all")).toMatchObject({ list: "total", sessions: 6, agentHours: 0.933, attendedHours: 0.767 });
    expect(section?.rows.map((row) => row.project)).toEqual(["all", "alpha", "beta", "(unattributed)"]);
  });

  it("applies the filters and the window without cutting a stretch at an event they leave out", async () => {
    const filtered = await report({ project: "beta", since: at("12:00") });
    expect(filtered.sections.hours?.rows.map((row) => [row.list, row.project, row.sessions, row.agentHours])).toEqual([
      ["total", "all", 1, 0.167],
      ["projects", "beta", 1, 0.167],
    ]);
    expect(filtered.sections.hours?.notes.join(" ")).toContain("work away from the tools");
  });

  it("renders in text", async () => {
    const text = renderUsageReportText(await report());
    expect(text).toContain("## hours\nbasis: measured");
    expect(text).toContain("list=projects");
    expect(text).toMatch(/alpha\s+3\s+0\.583\s+0\.417/);
  });
});

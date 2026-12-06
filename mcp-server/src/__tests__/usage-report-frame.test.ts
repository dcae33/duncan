import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent } from "../metrics/agent-event";
import { appendAgentEvents } from "../metrics/agent-event-store";
import {
  REPORT_SECTIONS,
  type SectionBuilder,
  type SectionContext,
  buildUsageReport,
  renderUsageReportText,
} from "../metrics/report/index";
import { at, bash, message, prompt, result, sessionPath, usage, writeLines } from "./helpers/claude-transcript";

let root: string;
let storeDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "usage-report-frame-"));
  storeDir = join(root, "store");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const claim = (project: string, milestone: string, task: string): string =>
  `node mcp-server/dist/cli.js claim-task '{"project":"${project}","milestone":"${milestone}","taskId":"${task}"}'`;

let seq = 0;
function call(sessionId: string, ts: string, extra: Partial<AgentEvent> = {}): AgentEvent {
  seq++;
  return {
    v: AGENT_EVENT_SCHEMA_VERSION,
    kind: "tool-call",
    host: "test",
    sessionId,
    ts,
    tool: "Read",
    toolUseId: `tu_${seq}`,
    messageId: `msg_${seq}`,
    tokens: { input: 10, cacheRead: 0, cacheCreation: 0, output: 0 },
    ...extra,
  };
}

const sources = { plans: { alpha: { m1: ["P1.1", "P1.2"] }, beta: { m2: ["P1.1"] } }, projects: ["alpha", "beta"] };

/**
 * Two sessions in September and one in October. Session a claims alpha/m1 P1.1 then P1.2; session
 * b claims beta/m2 P1.1; session c, in October, claims nothing and touches no project path.
 */
async function seedStore(): Promise<void> {
  const workflow = (project: string, milestone: string, task: string) => ({
    tool: "Bash",
    target: "node mcp-server/dist/cli.js claim-task",
    workflow: [{ command: "claim-task", project, milestone, task }],
  });
  await appendAgentEvents(storeDir, [
    call("a", "2026-09-10T09:00:00.000Z", workflow("alpha", "m1", "P1.1")),
    call("a", "2026-09-10T09:01:00.000Z", { target: "/r/one.ts" }),
    call("a", "2026-09-10T09:02:00.000Z", { target: "/r/two.ts" }),
    call("a", "2026-09-10T09:03:00.000Z", workflow("alpha", "m1", "P1.2")),
    call("a", "2026-09-10T09:04:00.000Z", { target: "/r/three.ts" }),
    call("b", "2026-09-20T09:00:00.000Z", workflow("beta", "m2", "P1.1")),
    call("b", "2026-09-20T09:01:00.000Z", { target: "/r/four.ts" }),
    call("c", "2026-10-02T09:00:00.000Z", { target: "/tmp/x" }),
  ]);
}

/** Lists every event it was given, one row each, grouped by project. */
const listing: SectionBuilder = (context: SectionContext) => ({
  rows: context.events.map((event) => ({
    project: event.attribution.project ?? "(none)",
    task: event.attribution.task ?? null,
    target: event.target ?? null,
  })),
  basis: "measured",
  notes: [`window holds ${context.window.length}`],
  groupBy: ["project"],
});

describe("buildUsageReport", () => {
  it("filters attributed events by project, milestone and task", async () => {
    await seedStore();
    const run = (filters: Record<string, string>) =>
      buildUsageReport({
        rootDir: root,
        projectsDir: join(root, "projects"),
        storeDir,
        filters,
        sections: ["hotspots"],
        sources,
        builders: { hotspots: listing },
        noImport: true,
      });

    const alpha = await run({ project: "alpha" });
    expect(alpha.coverage.events).toBe(5);
    const task2 = await run({ project: "alpha", milestone: "m1", task: "P1.2" });
    expect(task2.sections.hotspots?.rows.map((row) => row.target)).toEqual(["node mcp-server/dist/cli.js claim-task", "/r/three.ts"]);
    const beta = await run({ milestone: "m2" });
    expect(beta.sections.hotspots?.rows.every((row) => row.project === "beta")).toBe(true);
    expect(beta.sections.hotspots?.notes).toEqual(["window holds 8"]);
  });

  it("reads only the months the window reaches, attributing across its start, and states coverage", async () => {
    await seedStore();
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      filters: { since: "2026-09-10T09:02:00.000Z", until: "2026-10-01" },
      sections: ["hotspots"],
      sources,
      builders: { hotspots: listing },
      noImport: true,
    });
    expect(report.coverage.monthFiles).toEqual(["2026-09"]);
    expect(report.coverage.events).toBe(5);
    expect(report.coverage.window).toEqual({ from: "2026-09-10T09:02:00.000Z", to: "2026-09-20T09:01:00.000Z" });
    // The claim of P1.1 falls before the window; the read after it still belongs to P1.1.
    expect(report.sections.hotspots?.rows[0]).toEqual({ project: "alpha", task: "P1.1", target: "/r/two.ts" });
  });

  it("caps each group at the limit and counts the rows cut", async () => {
    await seedStore();
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      sections: ["hotspots"],
      limit: 2,
      sources,
      builders: { hotspots: listing },
      noImport: true,
    });
    const rows = report.sections.hotspots?.rows ?? [];
    expect(rows.map((row) => row.project)).toEqual(["alpha", "alpha", "beta", "beta", "(none)"]);
    expect(report.sections.hotspots?.cut).toBe(3);
    expect(report.filters).toEqual({ sections: ["hotspots"], limit: 2 });
  });

  it("reports a section with no builder as unavailable rather than failing", async () => {
    await seedStore();
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      sources,
      builders: {},
      noImport: true,
    });
    expect(Object.keys(report.sections)).toEqual([...REPORT_SECTIONS]);
    expect(report.sections.cost).toEqual({ rows: [], cut: 0, basis: "unmeasured", notes: ["unavailable: not built yet"] });
    expect(report.import).toEqual({ ran: false, eventsWritten: 0, durationMs: 0 });
  });

  it("imports what is new first and states how long the import took", async () => {
    const transcriptRoot = join(root, "transcripts");
    const S = { sessionId: "sess-1" };
    await writeLines(sessionPath(transcriptRoot, "-work", "sess-1"), [
      prompt(S, at(0)),
      ...message(S, at(1), "msg_1", usage(5, 0, 0, 5), [bash("tu_1", "git status")]),
      result(S, at(2), "tu_1"),
      ...message(S, at(3), "msg_2", usage(5, 0, 0, 5), [{ type: "text", text: "done" }]),
    ]);
    const options = {
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      transcriptRoot,
      sections: ["hotspots" as const],
      sources,
      builders: { hotspots: listing },
    };
    const first = await buildUsageReport(options);
    expect(first.import.ran).toBe(true);
    expect(first.import.eventsWritten).toBeGreaterThan(0);
    expect(first.import.durationMs).toBeGreaterThanOrEqual(0);
    expect(first.coverage.files).toBe(1);
    expect(first.coverage.events).toBe(first.import.eventsWritten);
    expect(await readdir(storeDir)).toContain("2026-10.jsonl");

    const second = await buildUsageReport(options);
    expect(second.import.eventsWritten).toBe(0);
    expect(second.coverage.events).toBe(first.coverage.events);
  });
});

describe("renderUsageReportText", () => {
  it("renders coverage, import and each section as a short table with its basis", async () => {
    await seedStore();
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      sections: ["hotspots", "cost"],
      limit: 1,
      sources,
      builders: { hotspots: listing },
      noImport: true,
    });
    const text = renderUsageReportText(report);
    expect(text).toContain("coverage: 2026-09-10T09:00:00.000Z to 2026-10-02T09:00:00.000Z, 8 events");
    expect(text).toContain("import: skipped");
    expect(text).toContain("## hotspots\nbasis: measured, 5 rows cut\nnote: window holds 8");
    expect(text).toContain("### project=alpha\ntask  target");
    expect(text).toContain("## cost\nbasis: unmeasured\nnote: unavailable: not built yet");
  });
});

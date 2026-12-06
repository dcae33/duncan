import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent } from "../metrics/agent-event";
import { appendAgentEvents } from "../metrics/agent-event-store";
import { attributeEvents } from "../metrics/attribution";
import { type ReportRow, type SectionContext, buildUsageReport } from "../metrics/report/index";
import { contextSection, usageFiguresOf, usageTotalsOf } from "../metrics/report/usage-figures";

/**
 * Two main sessions and a subagent. Session a works in alpha: turns at 100k, exactly 400k (not
 * above) and 500k, plus a second call of its last message that carries no tokens. Session b has no
 * project and its 600k turn is listed before its 30k one, which came first in time. The subagent,
 * spawned by a, runs at 900k and reads an image: it weighs in the multiplier and in image tokens,
 * never in the governor figures.
 */
let seq = 0;
function turn(sessionId: string, second: number, context: number, extra: Partial<AgentEvent> = {}): AgentEvent {
  seq++;
  return {
    v: AGENT_EVENT_SCHEMA_VERSION,
    kind: "tool-call",
    host: "test",
    sessionId,
    ts: new Date(Date.UTC(2026, 8, 20, 9, 0, second)).toISOString(),
    cwd: sessionId === "b" ? "/tmp" : "/work/codebases/alpha",
    tool: "Read",
    toolUseId: `tu_${seq}`,
    tokens: { input: context, cacheRead: 0, cacheCreation: 0, output: 0 },
    contextSize: context,
    ...extra,
  };
}

const EVENTS: AgentEvent[] = [
  turn("a", 1, 100_000, { tokens: { input: 1_000, cacheRead: 90_000, cacheCreation: 9_000, output: 1_000 } }),
  turn("a", 2, 400_000),
  turn("a", 3, 500_000),
  turn("a", 3, 0, { tokens: undefined, contextSize: undefined }),
  turn("b", 12, 600_000),
  turn("b", 11, 30_000),
  turn("sub", 5, 900_000, { parentSessionId: "a", images: { count: 1, estimatedTokens: 3_200, basis: "fixed" } }),
];

const MAIN_CONTEXT = 100_000 + 400_000 + 500_000 + 600_000 + 30_000;
const MAIN_TOKENS = MAIN_CONTEXT + 1_000;

const attributed = (events: readonly AgentEvent[]) => attributeEvents(events, { projects: ["alpha"] }).events;

function contextOf(events: readonly AgentEvent[], filters: SectionContext["filters"] = {}): SectionContext {
  const window = attributed(events);
  return {
    events: window.filter((event) => filters.project === undefined || event.attribution.project === filters.project),
    window,
    shares: { events: { attributed: 0, unattributed: 0 }, tokens: { attributed: 0, unattributed: 0 } },
    filters,
    rootDir: "/work",
    projectsDir: "/work/domains/it/projects",
  };
}

const valueOf = (rows: ReportRow[], figure: string) => rows.find((row) => row.figure === figure);

describe("the usage figures", () => {
  const figures = usageFiguresOf(attributed(EVENTS), { since: "2026-09-20", until: "2026-09-21" });

  it("counts main-session turns only, each message once", () => {
    expect(figures.turns).toBe(5);
    expect(figures.window).toEqual({ since: "2026-09-20", until: "2026-09-21" });
    expect(figures.meanContextPerTurn).toEqual({ value: MAIN_CONTEXT / 5, basis: "measured" });
  });

  it("counts a turn exactly at 400k as not above it", () => {
    expect(figures.above400kShare).toEqual({ value: (500_000 + 600_000) / MAIN_CONTEXT, basis: "measured" });
  });

  it("takes each main session's first turn by timestamp, the median at floor(n/2)", () => {
    // Two sessions, first turns 100k and 30k: sorted [30k, 100k], index 1.
    expect(figures.firstTurn).toEqual({ min: 30_000, median: 100_000, max: 100_000, sessions: 2, basis: "measured" });

    const odd = usageFiguresOf(attributed([...EVENTS, turn("c", 20, 50_000)]), {});
    expect(odd.firstTurn).toEqual({ min: 30_000, median: 50_000, max: 100_000, sessions: 3, basis: "measured" });
  });

  it("states image tokens, the subagent multiplier and the unattributed share", () => {
    expect(figures.imageTokens).toEqual({ value: 3_200, basis: "estimated" });
    expect(figures.subagentMultiplier).toEqual({ value: 900_000 / MAIN_TOKENS, basis: "measured" });
    expect(figures.unattributedShare).toEqual({ value: 630_000 / (MAIN_TOKENS + 900_000), basis: "measured" });
  });

  it("reports an empty window as unmeasured, not zero", () => {
    const empty = usageFiguresOf([], {});
    expect(empty.turns).toBe(0);
    for (const figure of [empty.meanContextPerTurn, empty.above400kShare, empty.imageTokens, empty.subagentMultiplier]) {
      expect(figure).toEqual({ value: null, basis: "unmeasured" });
    }
    expect(empty.firstTurn).toEqual({ min: null, median: null, max: null, sessions: 0, basis: "unmeasured" });
  });

  it("leaves the governor figures unmeasured when only subagents ran", () => {
    const subagentOnly = usageFiguresOf(attributed(EVENTS.filter((event) => event.sessionId === "sub")), {});
    expect(subagentOnly.meanContextPerTurn.basis).toBe("unmeasured");
    expect(subagentOnly.firstTurn.median).toBeNull();
    expect(subagentOnly.subagentMultiplier).toEqual({ value: null, basis: "unmeasured" });
  });

  it("sums totals that difference cleanly", () => {
    expect(usageTotalsOf(attributed(EVENTS))).toEqual({
      turns: 5,
      contextSum: MAIN_CONTEXT,
      above400kContextSum: 1_100_000,
      imageTokens: 3_200,
      mainTokens: MAIN_TOKENS,
      subagentTokens: 900_000,
      unattributedTokens: 630_000,
    });
  });
});

describe("the context section", () => {
  it("renders every figure as a row with its basis", () => {
    const draft = contextSection(contextOf(EVENTS));
    expect(draft.basis).toBe("measured");
    expect(valueOf(draft.rows, "turns")).toEqual({ figure: "turns", value: 5, basis: "measured" });
    expect(valueOf(draft.rows, "firstTurnMedian")).toEqual({ figure: "firstTurnMedian", value: 100_000, basis: "measured" });
    expect(valueOf(draft.rows, "imageTokens")?.basis).toBe("estimated");
    expect(draft.rows.every((row) => typeof row.basis === "string")).toBe(true);
  });

  it("honours a project filter, keeping the unattributed share over the whole window", () => {
    const draft = contextSection(contextOf(EVENTS, { project: "alpha" }));
    expect(valueOf(draft.rows, "turns")?.value).toBe(3);
    expect(valueOf(draft.rows, "firstTurnMedian")?.value).toBe(100_000);
    expect(valueOf(draft.rows, "unattributedShare")?.value).toBeCloseTo(630_000 / (MAIN_TOKENS + 900_000));
  });

  it("says so when the window has no main-session turns", () => {
    const draft = contextSection(contextOf([]));
    expect(draft.basis).toBe("unmeasured");
    expect(valueOf(draft.rows, "meanContextPerTurn")).toEqual({ figure: "meanContextPerTurn", value: null, basis: "unmeasured" });
    expect(draft.notes).toContain("no main-session turns in the window: the governor figures are unmeasured");
  });
});

describe("the context section in the report", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "usage-report-context-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("is a report section, filtered by time and capped by limit", async () => {
    const storeDir = join(root, "store");
    await appendAgentEvents(storeDir, [...EVENTS, turn("late", 0, 700_000, { ts: "2026-10-02T09:00:00.000Z" })]);
    const report = await buildUsageReport({
      rootDir: root,
      projectsDir: join(root, "projects"),
      storeDir,
      filters: { since: "2026-09-01", until: "2026-10-01" },
      sections: ["context"],
      limit: 3,
      noImport: true,
      sources: { projects: ["alpha"] },
    });
    const section = report.sections.context;
    expect(section?.rows.map((row) => row.figure)).toEqual(["turns", "meanContextPerTurn", "above400kShare"]);
    expect(section?.rows[0].value).toBe(5);
    expect(section?.cut).toBe(7);
  });
});

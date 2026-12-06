import { AGENT_EVENT_SCHEMA_VERSION, type AgentEvent } from "../metrics/agent-event";
import { attributeEvents } from "../metrics/attribution";
import { OUTSIDE_WORKSPACE, hotspotsSection, isRuleFile, rediscoverySection } from "../metrics/report/hotspots";
import type { ReportFilters, SectionContext } from "../metrics/report/index";

/**
 * Three alpha sessions and one beta session, attributed by path. Each alpha session opens by reading
 * the rules and the plan; s1 re-reads big.ts; every session runs the same `npx jest` and s3 also
 * runs one command nobody repeats.
 */
const ROOT = "/repo";
const ALPHA = `${ROOT}/codebases/alpha`;
const BETA = `${ROOT}/codebases/beta`;
const RULES = `${ROOT}/domains/it/agent-rules.md`;
const PLAYBOOK = `${ROOT}/domains/it/playbooks/wrap-up/SKILL.md`;

let seq = 0;
function read(sessionId: string, minute: number, cwd: string, target: string, resultTokens?: number): AgentEvent {
  seq++;
  return {
    v: AGENT_EVENT_SCHEMA_VERSION,
    kind: "tool-call",
    host: "test",
    sessionId,
    ts: new Date(Date.UTC(2026, 9, 1, 9, minute)).toISOString(),
    cwd,
    tool: "Read",
    target,
    toolUseId: `tu_${seq}`,
    ...(resultTokens === undefined ? {} : { resultTokens, resultTokensBasis: "estimated" as const }),
  };
}
function shell(sessionId: string, minute: number, cwd: string, head: string, hash: string, resultTokens: number): AgentEvent {
  return { ...read(sessionId, minute, cwd, head, resultTokens), tool: "Bash", commandHash: hash };
}

function fixture(): AgentEvent[] {
  const events: AgentEvent[] = [];
  for (const [index, session] of ["s1", "s2", "s3"].entries()) {
    events.push(
      read(session, index * 20 + 0, ALPHA, RULES, 3000),
      read(session, index * 20 + 1, ALPHA, PLAYBOOK, 800),
      read(session, index * 20 + 2, ALPHA, `${ALPHA}/plan.md`, 500),
      shell(session, index * 20 + 3, ALPHA, "npx jest", "aaaa1111bbbb2222", 400),
    );
  }
  events.push(
    read("s1", 4, ALPHA, `${ALPHA}/big.ts`, 6000),
    read("s1", 5, ALPHA, `${ALPHA}/big.ts`, 6000),
    read("s1", 6, ALPHA, `${ALPHA}/big.ts`),
    shell("s3", 44, ALPHA, "git log", "cccc3333dddd4444", 9000),
    read("b1", 0, BETA, `${BETA}/main.ts`, 700),
    read("b1", 1, BETA, `${BETA}/main.ts`, 700),
    shell("b1", 2, BETA, "npx jest", "aaaa1111bbbb2222", 50),
  );
  return events;
}

function contextOf(filters: ReportFilters = {}): SectionContext {
  const window = attributeEvents(fixture(), { projects: ["alpha", "beta"] }).events;
  const events = window.filter((event) => filters.project === undefined || event.attribution.project === filters.project);
  return {
    events,
    window,
    shares: { events: { attributed: 1, unattributed: 0 }, tokens: { attributed: 1, unattributed: 0 } },
    filters,
    rootDir: ROOT,
    projectsDir: `${ROOT}/domains/it/projects`,
  };
}

describe("hotspots", () => {
  it("sums reads outside the workspace into one row per project instead of listing each file", () => {
    const events = attributeEvents(
      [
        read("o1", 1, ALPHA, `${ALPHA}/src/a.ts`, 100),
        read("o1", 2, ALPHA, "/tmp/scratch/session-1/out.txt", 400),
        read("o1", 3, ALPHA, "/home/user/.host/projects/x/tool-results/b1.txt", 300),
        read("o2", 4, ALPHA, "/home/user/.host/projects/x/tool-results/b2.txt", 200),
        read("o2", 5, ALPHA, "/home/user/.host/projects/x/tool-results/b2.txt", 50),
      ],
      { projects: ["alpha", "beta"] },
    ).events;
    const draft = hotspotsSection({ ...contextOf({ project: "alpha" }), events, window: events });
    const files = draft.rows.filter((row) => row.list === "files");
    expect(files.map((row) => row.file)).toEqual(expect.arrayContaining([OUTSIDE_WORKSPACE, `${ALPHA}/src/a.ts`]));
    expect(files).toHaveLength(2);
    expect(files.find((row) => row.file === OUTSIDE_WORKSPACE)).toMatchObject({ tokens: 950, reads: 4, sessions: 2, rereads: 1, rereadTokens: 50 });
    expect(JSON.stringify(draft.rows)).not.toContain("tool-results");
  });

  it("ranks files by result tokens per project, with reads, sessions and re-reads", () => {
    const draft = hotspotsSection(contextOf());
    expect(draft.basis).toBe("estimated");
    expect(draft.groupBy).toEqual(["project", "list"]);
    const alphaFiles = draft.rows.filter((row) => row.project === "alpha" && row.list === "files");
    expect(alphaFiles.map((row) => [row.file, row.tokens])).toEqual([
      [`${ALPHA}/big.ts`, 12000],
      [RULES, 9000],
      [PLAYBOOK, 2400],
      [`${ALPHA}/plan.md`, 1500],
    ]);
    const big = alphaFiles.find((row) => row.file === `${ALPHA}/big.ts`);
    expect(big).toMatchObject({ reads: 3, sessions: 1, rereads: 2, rereadTokens: 6000 });
    expect(alphaFiles.find((row) => row.file === RULES)).toMatchObject({ reads: 3, sessions: 3, rereads: 0 });
    expect(draft.rows.filter((row) => row.project === "beta")).toEqual([
      { project: "beta", list: "files", file: `${BETA}/main.ts`, tokens: 1400, reads: 2, sessions: 1, rereads: 1, rereadTokens: 700 },
    ]);
    expect(draft.notes).toContain("1 reads had no result recorded and count as zero tokens");
  });

  it("lists playbooks and rule files again as their own group, at file level", () => {
    const rules = hotspotsSection(contextOf()).rows.filter((row) => row.list === "rules");
    expect(rules.map((row) => row.file)).toEqual([RULES, PLAYBOOK]);
    expect(isRuleFile("/x/CLAUDE.md")).toBe(true);
    expect(isRuleFile("/x/domains/it/conventions.md")).toBe(true);
    expect(isRuleFile("/x/domains/it/projects/alpha/summary.md")).toBe(false);
  });

  it("drops the project column and groups by list alone under a project filter", () => {
    const draft = hotspotsSection(contextOf({ project: "beta" }));
    expect(draft.groupBy).toEqual(["list"]);
    expect(draft.rows).toEqual([
      { list: "files", file: `${BETA}/main.ts`, tokens: 1400, reads: 2, sessions: 1, rereads: 1, rereadTokens: 700 },
    ]);
  });
});

describe("rediscovery", () => {
  it("ranks commands repeated across sessions by sessions times tokens per run, by head and hash only", () => {
    const draft = rediscoverySection(contextOf());
    const commands = draft.rows.filter((row) => row.list === "commands");
    expect(commands).toEqual([{ project: "alpha", list: "commands", head: "npx jest", hash: "aaaa1111", sessions: 3, runs: 3, tokens: 1200, score: 1200 }]);
    // git log ran once, and beta's npx jest in one session: neither is a repeat within its project.
    expect(draft.rows.some((row) => row.head === "git log")).toBe(false);
    expect(draft.rows.some((row) => row.project === "beta")).toBe(false);
  });

  it("separates files read at the start of three or more sessions", () => {
    const starts = rediscoverySection(contextOf()).rows.filter((row) => row.list === "session-start");
    expect(starts).toEqual([
      { project: "alpha", list: "session-start", file: RULES, sessions: 3, tokens: 9000 },
      { project: "alpha", list: "session-start", file: PLAYBOOK, sessions: 3, tokens: 2400 },
      { project: "alpha", list: "session-start", file: `${ALPHA}/plan.md`, sessions: 3, tokens: 1500 },
    ]);
  });

  it("counts only the first ten calls of a session as its start", () => {
    const events = fixture();
    // s1 opens with ten other calls before anything else: its rule read is no longer at its start.
    for (let i = 0; i < 10; i++) events.push({ ...read("s1", 0, ALPHA, `${ALPHA}/f${i}.ts`, 1), ts: "2026-10-01T08:00:00.000Z" });
    const window = attributeEvents(events, { projects: ["alpha", "beta"] }).events;
    const draft = rediscoverySection({ ...contextOf(), events: window, window });
    expect(draft.rows.filter((row) => row.list === "session-start")).toEqual([]);
  });
});

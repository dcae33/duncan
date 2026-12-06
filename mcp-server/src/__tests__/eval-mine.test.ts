import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readActivityEvents, type ActivityEvent } from "../activity/store";
import { mineDriftRows, type MineResult, type SkillsIndex } from "../evals/mine";
import { validateRow } from "../evals/rows";

/**
 * The real drift events, copied verbatim out of `assistant/activity/events.jsonl` on 2026-08-18 —
 * every `plan-drift` line the log held, byte for byte, in the order it holds them.
 *
 * Copied rather than read from the live log at run time: a test that reads the operator's log measures
 * whatever happened last week, and the same test on a fresh clone measures nothing at all. Verbatim
 * rather than tidied, because the two shapes the log actually carries (`declared`/`instead` from July,
 * `deviation`/`detail` from August) are exactly what the miner has to read, and a cleaned-up fixture
 * would quietly test a log this repo does not have.
 */
const REAL_DRIFT_LINES: string[] = [
  "{\"v\":1,\"ts\":\"2026-07-19T23:47:34.421Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"control-posture-v2\",\"task\":\"P1.1\",\"ref\":\"P1.1\",\"meta\":{\"declared\":\"thread contracts/invariants through both create-plan surfaces incl. tools/create-plan.ts\",\"instead\":\"CLI-only threading; tools/create-plan.ts + tools/create-spec.ts deleted as dead code\",\"why\":\"MCP create-plan/create-spec never registered since the CLI-first move; unimported; card C5\"}}",
  "{\"v\":1,\"ts\":\"2026-07-19T23:55:14.653Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"control-posture-v2\",\"task\":\"P1.3\",\"ref\":\"P1.3\",\"meta\":{\"declared\":\"P1.3/P1.5 files: cli.ts, plan-review.ts, tests only\",\"instead\":\"invariants/posture/contracts parsers added to tools/get-next-tasks.ts (shared by both tasks)\",\"why\":\"plan-format parsing has one established home beside parsePlanTasks; card C6\"}}",
  "{\"v\":1,\"ts\":\"2026-07-20T07:50:36.598Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"control-posture-v2\",\"task\":\"P1.4\",\"ref\":\"P1.4\",\"meta\":{\"declared\":\"P1.4 files: posture-metrics.ts, metrics.ts, test\",\"instead\":\"also edited cli.ts cmdLoopMetrics to read the activity store and pass posture into buildDigest\",\"why\":\"wiring the section into the digest necessarily touches the command that builds it; buildDigest stays synchronous over the DB, CLI reads the JSONL store\"}}",
  "{\"v\":1,\"ts\":\"2026-08-10T18:41:41.123Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"design-system-contract\",\"task\":\"P2.1\",\"ref\":\"S4\"}",
  "{\"v\":1,\"ts\":\"2026-08-11T10:01:41.842Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"ui-mode-reachability\",\"task\":\"P1.2\",\"ref\":\"P1.2\",\"meta\":{\"deviation\":\"verify corrected\",\"detail\":\"P1.2 verify ran the parent dist, but the fix lands in the clone and only reaches the parent at P5.1, so the verify could never pass as written. Scoped it to the clone. Also fixed a second undocumented command, gen-stats, found by the audit the action required.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-11T10:14:28.539Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"ui-mode-reachability\",\"task\":\"P3.2\",\"ref\":\"P3.2\",\"meta\":{\"deviation\":\"file added outside declared files\",\"detail\":\"Declared files were [cli.ts, ui-claim.test.ts]. cli.ts calls main() at module load and exports nothing, so the scan logic living there is unreachable by any test \u2014 which is why the defect survived a milestone. Extracted scanDeclaredDesignSystem to a new pure module design/scan.ts; cli.ts now wires it. No logic changed in the move. P3.3 done criteria could not be honestly demonstrated otherwise.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-11T10:18:00.493Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"ui-mode-reachability\",\"task\":\"P4.1\",\"ref\":\"P4.1\",\"meta\":{\"deviation\":\"file added outside declared files\",\"detail\":\"Declared files were [schemas.ts, design/resolve.ts, design-resolve.test.ts]. Accepting designSystem in the schema without rendering it in templates/plan.ts would validate the field and never write it to the plan file, so the feature would parse and not exist. Added the plan-level and task-level rendering. Also generalised the fall-through walk into one resolvePlanField helper rather than copying it per field, per the spec constraint against a second resolution implementation.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-11T10:20:58.504Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"ui-mode-reachability\",\"task\":\"P4.2\",\"ref\":\"P4.2\",\"meta\":{\"deviation\":\"scope corrected + file outside declared files\",\"detail\":\"Two things. (1) design/scan.ts edited (not in declared files, but it is where the P3.2 extraction moved the cli.ts logic the plan named) so the override governs the check, not only the claim \u2014 FR-004 acceptance requires the work be checked against the named system. (2) Closed a gap in my own execution of FR-002: the claim gate read ui|mixed, so explore would not have received the design system at claim, which FR-002 acceptance requires in full. Fixed here since core.ts was already this task s file.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-11T12:42:38.731Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"fixtures-and-mount-contract\",\"task\":\"P1.1\",\"ref\":\"P1.1\",\"meta\":{\"deviation\":\"invariant corrected\",\"detail\":\"The library-clean invariant used git status --porcelain, which fails at claim through no fault of the work: the library has ZERO commits, so every file is untracked and the command can never return empty until the operator commits. It also could not distinguish the operator initial files from files the milestone might add. Replaced with a content hash of the 136 source files under projects/ (excl node_modules and dist), baseline a2518ace58e28487 \u2014 immune to commit state and fails loudly on any edit. Verified green at claim.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-11T12:49:26.986Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"fixtures-and-mount-contract\",\"task\":\"P1.2\",\"ref\":\"P1.2\",\"meta\":{\"deviation\":\"grounding figure corrected in spec, plan and todos\",\"detail\":\"The planning figure 23 of 34 declare argTypes was a grep for the string, not a measurement. Real numbers from the parser: 15 of 34 components state a readable option list (93 values), 1 (icon) declares one imported from another module, 18 state none. Seven files declare argTypes with only control and no options. Corrected in all three artifacts rather than left to be discovered at the harvest baseline. Also added ParsedArgType.unresolvedFrom so declared-elsewhere is distinguishable from absent, matching the axis-registry and fundamentals precedent against silent empties.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-18T12:33:41.423Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"milestone-outcomes\",\"task\":\"P1.4\",\"ref\":\"P1.4\",\"meta\":{\"deviation\":\"undeclared consumer file\",\"detail\":\"archived-plans.test.ts updated by the implementer: P1.4 added supersededTaskIds to the archival model and the existing fixture no longer compiled. Correct change, planning gap - the consumer should have been declared in P1.4 files. Planner (orchestrator) error, not implementer drift.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-18T12:33:41.454Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"milestone-outcomes\",\"task\":\"P2.1\",\"ref\":\"P2.1\",\"meta\":{\"deviation\":\"phase 2 reordered\",\"detail\":\"P2.1 retrofit runs the new commands against parent state, but they reach the parent only via the P2.3 port. Dependencies amended: P2.3 (port) first, then P2.1 (retrofit), then P2.2 (records). Plan defect caught at execution, amended by orchestrator per the recorded split.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-18T15:38:37.922Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"superseded-consumers\",\"task\":\"P1.2\",\"ref\":\"P1.2\",\"meta\":{\"deviation\":\"undeclared consumer files\",\"detail\":\"dashboard-model.test.ts and dashboard-render.test.ts updated: the tally shape gained superseded, so fixtures asserting the full object no longer compiled. Correct change; planner blast-radius miss, second occurrence of the class (archived-plans.test.ts in milestone-outcomes). Lesson: declaring a shape change means declaring its fixture-asserting tests.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-18T15:38:37.955Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"superseded-consumers\",\"task\":\"P1.5\",\"ref\":\"sc-impl\",\"meta\":{\"deviation\":\"final report never delivered\",\"detail\":\"Implementer went idle without its report despite two requests; per no-loop protocol reconciliation ran from the tree instead (all verifies green, both undeclared files explained by direct diff read). The messaging-disclosure question stays unanswered and is recorded as such. P1.5 content authored by mo-impl in a race window, audited against code by sc-impl, accepted.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-18T16:30:27.706Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"knowledge-graph\",\"task\":\"P1.2\",\"ref\":\"P1.2\",\"meta\":{\"deviation\":\"undeclared consumer file\",\"detail\":\"validation/invariants.ts: parseSpecRef made exported with a why-comment so the deriver reuses it rather than duplicating the parse - required by the spec reuse mandate, not declared in any task files list. Third occurrence of the planner blast-radius class; new lesson variant: a reuse mandate implies export changes in the modules being reused.\"}}",
  "{\"v\":1,\"ts\":\"2026-08-18T16:32:28.595Z\",\"kind\":\"plan-drift\",\"project\":\"ai-integrations\",\"milestone\":\"knowledge-graph\",\"task\":\"P5.3\",\"ref\":\"P5.3\",\"meta\":{\"deviation\":\"plan amended mid-flight\",\"detail\":\"Spec open question 2 (injection cap, to be settled during planning with a measured default) was left unsettled by the plan - orchestrator authoring gap. Implementer real-data run supplied the measurement: 105-seed ambiguous query injects ~9k chars while facts cap at 10. P5.3 added to bound injected bytes facts-first before the port; amendment by orchestrator per the recorded split.\"}}",
];

/** The log as the reader sees it: the real lines, read back through the real reader. */
async function realEvents(): Promise<ActivityEvent[]> {
  const dir = await mkdtemp(join(tmpdir(), "eval-mine-"));
  const path = join(dir, "events.jsonl");
  try {
    await writeFile(path, `${REAL_DRIFT_LINES.join("\n")}\n`, "utf-8");
    const { events, skipped } = await readActivityEvents(path);
    expect(skipped).toBe(0);
    return events;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function event(partial: Partial<ActivityEvent>): ActivityEvent {
  return {
    v: 1,
    ts: "2026-08-18T09:00:00.000Z",
    kind: "plan-drift",
    project: "ai-integrations",
    ...partial,
  } as ActivityEvent;
}

describe("mining the real log", () => {
  let events: ActivityEvent[];
  let result: MineResult;

  beforeAll(async () => {
    events = await realEvents();
    result = mineDriftRows(events);
  });

  it("reads every drift event the log holds", () => {
    expect(events).toHaveLength(REAL_DRIFT_LINES.length);
    expect(result.scanned).toBe(REAL_DRIFT_LINES.length);
    expect(result.scanned).toBeGreaterThan(12);
  });

  it("accounts for every event: each yields a draft or a stated cannot", () => {
    const behindDrafts = result.drafts.reduce((total, draft) => total + draft.occurrences, 0);
    expect(behindDrafts + result.cannot.length).toBe(result.scanned);
    expect(result.drafts.length).toBeGreaterThan(0);
    expect(result.cannot.length).toBeGreaterThan(0);
    for (const refusal of result.cannot) {
      expect(refusal.reason.length).toBeGreaterThan(20);
      expect(refusal.event.ts).toMatch(/^20\d\d-/);
    }
  });

  it("drafts the claim, the reality and the property that would have caught it", () => {
    for (const draft of result.drafts) {
      expect(draft.claim.length).toBeGreaterThan(0);
      expect(draft.reality.length).toBeGreaterThan(0);
      expect(draft.property.kind).toBe("contains");
      expect(draft.events[0].ts).toMatch(/^20\d\d-/);
    }
  });

  it("names the undeclared file the plan should have declared", () => {
    const files = result.drafts
      .filter((draft) => draft.class === "undeclared-files")
      .map((draft) => (draft.property.kind === "contains" ? draft.property.text : ""));
    expect(files).toContain("archived-plans.test.ts");
    expect(files).toContain("validation/invariants.ts");
  });

  it("names the task whose verify could not have passed", () => {
    const corrected = result.drafts.filter((draft) => draft.class === "corrected-verify");
    expect(corrected.length).toBeGreaterThan(0);
    expect(corrected.map((draft) => draft.dedupKey)).toContain(
      "eval-row:corrected-verify:ui-mode-reachability-p1-2",
    );
  });

  it("refuses the events that state no property, saying which classes it knows", () => {
    const unrecognised = result.cannot.filter((refusal) => refusal.reason.includes("recognised classes"));
    expect(unrecognised.length).toBeGreaterThan(0);
    expect(unrecognised[0].reason).toContain("undeclared-files");
    expect(unrecognised[0].reason).toContain("corrected-verify");
  });

  it("mines the same log to the same drafts every time", () => {
    expect(JSON.stringify(mineDriftRows(events))).toBe(JSON.stringify(result));
  });

  it("drafts rows that validate against the schema, so accepting one is a file write", () => {
    for (const draft of result.drafts) {
      const { valid, errors } = validateRow(draft.row);
      expect(errors).toEqual([]);
      expect(valid).toBe(true);
      expect(draft.row.id).toBe(draft.id);
      expect(draft.needs).toContain("confirm the plan file");
    }
  });
});

describe("both recorded shapes", () => {
  it("reads the July shape: declared, instead, why", () => {
    const result = mineDriftRows([
      event({
        milestone: "m",
        task: "P1.1",
        meta: {
          declared: "P1.1 files were declared files: a.ts",
          instead: "also edited b.ts",
          why: "it was where the logic lived",
        },
      }),
    ]);
    expect(result.drafts[0].claim).toContain("declared files");
    expect(result.drafts[0].reality).toBe("also edited b.ts");
  });

  it("reads the August shape: deviation and detail", () => {
    const result = mineDriftRows([
      event({ milestone: "m", task: "P1.1", meta: { deviation: "undeclared consumer file", detail: "c.test.ts updated" } }),
    ]);
    expect(result.drafts[0].claim).toBe("undeclared consumer file");
    expect(result.drafts[0].reality).toBe("c.test.ts updated");
  });

  it("refuses an event carrying no meta at all, which the log does contain", () => {
    const result = mineDriftRows([event({ milestone: "design-system-contract", task: "P2.1" })]);
    expect(result.drafts).toEqual([]);
    expect(result.cannot[0].reason).toContain("neither declared/instead nor a deviation");
  });

  it("refuses a recognised class whose record names no file", () => {
    const result = mineDriftRows([
      event({ milestone: "m", task: "P1.1", meta: { deviation: "undeclared consumer file", detail: "something moved" } }),
    ]);
    expect(result.cannot[0].reason).toContain("names no path");
  });

  it("ignores every event that is not a drift", () => {
    const result = mineDriftRows([
      event({ kind: "task-claimed", milestone: "m", task: "P1.1" }),
      event({ kind: "task-status", milestone: "m", task: "P1.1", meta: { status: "done" } }),
    ]);
    expect(result).toEqual({ scanned: 0, drafts: [], cannot: [] });
  });
});

describe("the funnel", () => {
  const drift = (detail: string, ts: string): ActivityEvent =>
    event({ ts, milestone: "m", task: "P1.1", meta: { deviation: "undeclared consumer file", detail } });

  it("collapses the same failure into one draft carrying every event behind it", () => {
    const result = mineDriftRows([
      drift("a.test.ts was not declared", "2026-08-18T09:00:00.000Z"),
      drift("a.test.ts again", "2026-08-19T09:00:00.000Z"),
    ]);
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0].occurrences).toBe(2);
    expect(result.drafts[0].events.map((ref) => ref.ts)).toEqual([
      "2026-08-18T09:00:00.000Z",
      "2026-08-19T09:00:00.000Z",
    ]);
  });

  it("keys a draft the way the funnel keys a proposal", () => {
    const result = mineDriftRows([drift("a.test.ts was not declared", "2026-08-18T09:00:00.000Z")]);
    expect(result.drafts[0].dedupKey).toBe("eval-row:undeclared-files:a-test-ts");
    expect(result.drafts[0].disposition).toBe("surfaced");
  });

  it("comes back suppressed once the operator has declined it", () => {
    const result = mineDriftRows([drift("a.test.ts was not declared", "2026-08-18T09:00:00.000Z")], {
      rejectedKeys: new Set(["eval-row:undeclared-files:a-test-ts"]),
    });
    expect(result.drafts[0].disposition).toBe("suppressed");
  });

  it("comes back blacklisted once they have declined it repeatedly", () => {
    const key = "eval-row:undeclared-files:a-test-ts";
    const result = mineDriftRows([drift("a.test.ts was not declared", "2026-08-18T09:00:00.000Z")], {
      rejectedKeys: new Set([key]),
      blacklistedKeys: new Set([key]),
    });
    expect(result.drafts[0].disposition).toBe("blacklisted");
  });
});

describe("the miner cannot write a row", () => {
  const miner = readFileSync(join(__dirname, "..", "evals", "mine.ts"), "utf-8");

  it("imports nothing that could write, so a direct corpus write is not a bug it could have", () => {
    for (const forbidden of ["node:fs", "writeFile", "appendFile", "mkdir", "writeMarkdown", "writeYaml"]) {
      expect(miner).not.toContain(forbidden);
    }
  });

  it("never names the corpus home as a destination", () => {
    expect(miner).not.toContain("rowsHome");
    expect(miner).not.toContain("ROWS_HOME");
  });
});

describe("the command", () => {
  const source = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");

  it("is dispatched, documented in the help, and parity holds", () => {
    const dispatched = [...source.matchAll(/^\s{4}"([a-z][a-z0-9-]*)":\s*cmd[A-Za-z]+,$/gm)].map(
      (match) => match[1],
    );
    const block = source.slice(source.indexOf("\nCommands:\n"), source.indexOf("\nAll args as JSON."));
    const documented = [...block.matchAll(/^ {2}([a-z][a-z0-9-]*) /gm)].map((match) => match[1]);

    expect(dispatched).toContain("eval-mine");
    expect(documented).toContain("eval-mine");
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  it("reads the funnel's own suppression and says plainly that nothing is adopted", () => {
    const handler = source.slice(
      source.indexOf("async function cmdEvalMine"),
      source.indexOf("async function cmdCreateSpec"),
    );
    expect(handler).toContain("rejectedDedupKeys");
    expect(handler).toContain("blacklistedKeys");
    expect(handler).toContain("nothing joins domains/it/evals/rows until you write it there");
    expect(handler).not.toContain("writeFile");
  });

  it("reads the skills map for the miner, which reads no directory of its own", () => {
    const handler = source.slice(
      source.indexOf("async function cmdEvalMine"),
      source.indexOf("async function cmdCreateSpec"),
    );
    expect(handler).toContain("instanceSkills(config)");
    expect(handler).toContain("blacklistedKeys: blacklistKeys, skills");
  });
});

// ---------------------------------------------------------------------------
// Skills tags
// ---------------------------------------------------------------------------

/**
 * A draft the operator adopts should count toward the skill it covers.
 *
 * The tier gate counts rows tagged to a skill before that skill's tier may move. An untagged row is
 * invisible to it, so a mined draft — the rows most likely to be adopted, since a drift event already
 * proved the failure real — was strengthening nothing. What follows checks both halves: the tag when
 * it is derivable, and the stated need when it is not.
 */
describe("skills tags on mined drafts", () => {
  /** The map as the repo's playbooks directory yields it, trimmed to what the miner reads. */
  const SHIPPED: SkillsIndex = [
    { name: "catchup" },
    { name: "digest" },
    { name: "plan-review" },
    { name: "standup" },
  ];

  let events: ActivityEvent[];

  beforeAll(async () => {
    events = await realEvents();
  });

  it("tags every draft with the skill whose surface it drafts against", () => {
    const result = mineDriftRows(events, { skills: SHIPPED });

    expect(result.drafts.length).toBeGreaterThan(0);
    for (const draft of result.drafts) {
      expect(draft.row.surface).toBe("review-plan");
      expect(draft.row.skills).toEqual(["plan-review"]);
      expect(validateRow(draft.row).valid).toBe(true);
    }
  });

  it("says so in needs when the map holds no such playbook, rather than shipping an untaggable row", () => {
    const result = mineDriftRows(events, { skills: [{ name: "catchup" }] });

    expect(result.drafts.length).toBeGreaterThan(0);
    for (const draft of result.drafts) {
      expect(draft.row.skills).toBeUndefined();
      expect(draft.needs).toContain("no skills tag");
      expect(draft.needs).toContain("plan-review");
      expect(draft.needs).toContain("tier gate");
      // The need it already had is still stated: an added one never replaces another.
      expect(draft.needs).toContain("confirm the plan file");
    }
  });

  it("says the map was not read when it was not, rather than tagging from the table alone", () => {
    const result = mineDriftRows(events);

    for (const draft of result.drafts) {
      expect(draft.row.skills).toBeUndefined();
      expect(draft.needs).toContain("the skills map was not read");
    }
  });

  it("derives from the surface, never from the drift's prose", () => {
    // A drift whose own words name two other skills. The tag follows the surface the draft targets;
    // nothing in the sentence reaches the row.
    const result = mineDriftRows(
      [
        event({
          milestone: "m",
          task: "P1.1",
          meta: {
            deviation: "undeclared consumer file",
            detail: "catchup.test.ts updated while working on the digest skill and the standup skill",
          },
        }),
      ],
      { skills: SHIPPED },
    );

    expect(result.drafts[0].row.skills).toEqual(["plan-review"]);
  });

  it("changes nothing else about a draft", () => {
    const tagged = mineDriftRows(events, { skills: SHIPPED });
    const untagged = mineDriftRows(events);

    expect(tagged.scanned).toBe(untagged.scanned);
    expect(tagged.cannot).toEqual(untagged.cannot);
    expect(tagged.drafts.map((draft) => ({ ...draft, needs: undefined, row: { ...draft.row, skills: undefined } })))
      .toEqual(untagged.drafts.map((draft) => ({ ...draft, needs: undefined, row: { ...draft.row, skills: undefined } })));
  });

  it("mines the same log to the same tagged drafts every time", () => {
    expect(JSON.stringify(mineDriftRows(events, { skills: SHIPPED }))).toBe(
      JSON.stringify(mineDriftRows(events, { skills: SHIPPED })),
    );
  });
});

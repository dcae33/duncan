import { mkdtemp, rm, readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// routing -> skills-map -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { ACTIVITY_EVENTS_PATH, type ActivityEvent } from "../activity/store.js";
import { LOGGABLE_KINDS, logActivityEvent, validateLogActivity } from "../activity/emit.js";
import {
  ESCALATION_KIND,
  ROUTED_RUN_KIND,
  TIER_CHANGE_KIND,
  routingReport,
  tierAbove,
  validateEscalation,
  validateRoutedRun,
} from "../evals/routing";

/**
 * The routing record and the digest over it.
 *
 * Both halves are tested against the same rule: a figure that cannot be traced to a valid record must
 * not appear. The report is allowed to say it knows nothing; it is never allowed to fill a gap.
 */

function event(kind: string, meta: Record<string, unknown>, ts = "2026-08-18T10:00:00.000Z"): ActivityEvent {
  return { v: 1, ts, kind, project: "ai-integrations", meta };
}

const ROUTED = {
  skill: "catchup",
  tier: "light",
  tokens: 400,
  frontierTokens: 1000,
  basis: "provider-reported usage for the run; frontier counterfactual from the same prompt's token count at frontier pricing",
};

const ESCALATED = { skill: "catchup", from: "light", to: "standard", check: "contains: milestone state" };

describe("the event vocabulary", () => {
  it("is loggable, so both shapes append through log-activity rather than a private writer", () => {
    expect(LOGGABLE_KINDS).toContain(ROUTED_RUN_KIND);
    expect(LOGGABLE_KINDS).toContain(ESCALATION_KIND);
    expect(LOGGABLE_KINDS).toContain(TIER_CHANGE_KIND);
    expect(validateLogActivity({ kind: ROUTED_RUN_KIND, project: "ai-integrations" })).toBeNull();
    expect(validateLogActivity({ kind: ESCALATION_KIND, project: "ai-integrations" })).toBeNull();
  });

  it("appends and reads back with its meta intact", async () => {
    const dir = await mkdtemp(join(tmpdir(), "routing-log-"));
    try {
      const result = await logActivityEvent(dir, {
        kind: ROUTED_RUN_KIND,
        project: "ai-integrations",
        meta: ROUTED,
      });
      expect(result.appended).toBe(true);

      const written = JSON.parse(await readFile(join(dir, ACTIVITY_EVENTS_PATH), "utf-8"));
      expect(written.kind).toBe(ROUTED_RUN_KIND);
      expect(written.meta).toEqual(ROUTED);
      expect(validateRoutedRun(written).valid).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("a routed run", () => {
  it("validates when it names its skill, tier, cost and the basis of the counterfactual", () => {
    expect(validateRoutedRun(event(ROUTED_RUN_KIND, ROUTED))).toEqual({ valid: true, errors: [] });
  });

  it("refuses a cost figure with no basis, which is a claim rather than a measurement", () => {
    const { basis, ...noBasis } = ROUTED;
    const { valid, errors } = validateRoutedRun(event(ROUTED_RUN_KIND, noBasis));
    expect(valid).toBe(false);
    expect(errors.join(" ")).toContain("meta.basis");
    expect(errors.join(" ")).toContain("a claim, not a measurement");
  });

  it("refuses a tier outside the closed set and a token count that is not one", () => {
    const errors = validateRoutedRun(
      event(ROUTED_RUN_KIND, { ...ROUTED, tier: "haiku-class", tokens: "cheap" }),
    ).errors.join(" ");
    expect(errors).toContain("meta.tier: not one of light, standard, frontier");
    expect(errors).toContain("meta.tokens: a token count is a finite number");
  });

  it("refuses a run that does not name its skill — an unattributable cost is not per-skill savings", () => {
    const { skill, ...anonymous } = ROUTED;
    expect(validateRoutedRun(event(ROUTED_RUN_KIND, anonymous)).errors.join(" ")).toContain("meta.skill");
  });
});

describe("an escalation", () => {
  it("validates a single step up, naming the check that failed", () => {
    expect(validateEscalation(event(ESCALATION_KIND, ESCALATED))).toEqual({ valid: true, errors: [] });
  });

  it("knows what one step means, and that frontier has nothing above it", () => {
    expect(tierAbove("light")).toBe("standard");
    expect(tierAbove("standard")).toBe("frontier");
    expect(tierAbove("frontier")).toBeNull();
  });

  it("refuses a two-step jump, which hides whether the middle tier would have done", () => {
    const errors = validateEscalation(event(ESCALATION_KIND, { ...ESCALATED, to: "frontier" })).errors.join(" ");
    expect(errors).toContain('escalation is one step — from "light" that is "standard"');
  });

  it("refuses escalating from the top: a run that fails at frontier fails honestly", () => {
    const errors = validateEscalation(
      event(ESCALATION_KIND, { ...ESCALATED, from: "frontier", to: "frontier" }),
    ).errors.join(" ");
    expect(errors).toContain("is the top tier");
  });

  it("refuses an escalation with no named check — a count with no cause is unactionable", () => {
    const { check, ...causeless } = ESCALATED;
    expect(validateEscalation(event(ESCALATION_KIND, causeless)).errors.join(" ")).toContain("meta.check");
  });
});

describe("the report", () => {
  const LOG: ActivityEvent[] = [
    event(ROUTED_RUN_KIND, ROUTED, "2026-08-18T09:00:00.000Z"),
    event(ROUTED_RUN_KIND, { ...ROUTED, tokens: 600 }, "2026-08-18T09:30:00.000Z"),
    event(ROUTED_RUN_KIND, { ...ROUTED, skill: "digest", tokens: 1200, frontierTokens: 1000 }, "2026-08-18T10:00:00.000Z"),
    event(ESCALATION_KIND, ESCALATED, "2026-08-18T09:15:00.000Z"),
    event(ESCALATION_KIND, ESCALATED, "2026-08-18T09:45:00.000Z"),
    event(ESCALATION_KIND, { ...ESCALATED, check: "refusal: honest no-match" }, "2026-08-18T09:50:00.000Z"),
    // Not routing at all: the report must walk past it without counting it as anything.
    event("task-claimed", {}, "2026-08-18T08:00:00.000Z"),
  ];

  it("derives savings per skill against the counterfactual each run stated", () => {
    const report = routingReport(LOG);
    const catchup = report.bySkill.find((entry) => entry.skill === "catchup")!;

    expect(catchup.runs).toBe(2);
    expect(catchup.tokens).toBe(1000);
    expect(catchup.frontierTokens).toBe(2000);
    expect(catchup.saved).toBe(1000);
    expect(catchup.savedPercent).toBe(50);
    expect(catchup.runsByTier).toEqual({ light: 2 });
  });

  it("makes a skill whose routing saved nothing visible rather than netting it away", () => {
    const report = routingReport(LOG);
    const digest = report.bySkill.find((entry) => entry.skill === "digest")!;

    expect(digest.saved).toBe(-200);
    expect(digest.savedPercent).toBe(-20);
    // And it is not hidden by the total, which stays positive.
    expect(report.totals.saved).toBe(800);
  });

  it("reports escalation frequency per skill and the checks it concentrates on", () => {
    const report = routingReport(LOG);

    expect(report.bySkill.find((entry) => entry.skill === "catchup")!.escalations).toBe(3);
    expect(report.bySkill.find((entry) => entry.skill === "catchup")!.escalationRate).toBe(1.5);
    expect(report.hotspots).toEqual([
      { skill: "catchup", check: "contains: milestone state", escalations: 2 },
      { skill: "catchup", check: "refusal: honest no-match", escalations: 1 },
    ]);
  });

  it("keeps a check containing a separator in one piece", () => {
    const report = routingReport([
      event(ESCALATION_KIND, { ...ESCALATED, check: "order: a > b" }),
      event(ESCALATION_KIND, { ...ESCALATED, check: "order: a > b" }),
    ]);
    expect(report.hotspots).toEqual([{ skill: "catchup", check: "order: a > b", escalations: 2 }]);
  });

  it("states its basis, including the count of records it read", () => {
    const report = routingReport(LOG, { malformedSkipped: 2 });

    expect(report.basis.events).toBe(LOG.length);
    expect(report.basis.routedRuns).toBe(3);
    expect(report.basis.escalations).toBe(3);
    expect(report.basis.malformedSkipped).toBe(2);
    expect(report.basis.costBasis).toContain("nothing ran frontier to compare");
  });

  it("counts a malformed routing record as unknown, naming the rule, and leaves it out of every figure", () => {
    const report = routingReport([
      event(ROUTED_RUN_KIND, ROUTED),
      event(ROUTED_RUN_KIND, { skill: "catchup", tier: "light", tokens: 9_000_000, frontierTokens: 1 }),
    ]);

    expect(report.unknown).toHaveLength(1);
    expect(report.unknown[0].kind).toBe(ROUTED_RUN_KIND);
    expect(report.unknown[0].reasons.join(" ")).toContain("meta.basis");
    // The nine-million-token record contributed nothing.
    expect(report.totals.tokens).toBe(400);
    expect(report.basis.routedRuns).toBe(1);
  });

  it("scopes to a window and reports the window it used", () => {
    const report = routingReport(LOG, { since: "2026-08-18T09:40:00.000Z" });
    expect(report.basis.since).toBe("2026-08-18T09:40:00.000Z");
    expect(report.basis.routedRuns).toBe(1);
    expect(report.bySkill.map((entry) => entry.skill)).toEqual(["catchup", "digest"]);
  });

  it("is empty and says so before any session has logged a run", () => {
    const report = routingReport([]);

    expect(report.bySkill).toEqual([]);
    expect(report.totals.runs).toBe(0);
    expect(report.totals.savedPercent).toBeNull();
    expect(report.limits.join(" ")).toContain("No routed runs recorded, so nothing is measured yet");
  });

  it("says what it does not measure, whether or not the numbers look good", () => {
    const limits = routingReport(LOG).limits.join(" ");
    expect(limits).toContain("a routed run nobody logged is invisible, not free");
    expect(limits).toContain("no frontier run was made to compare against");
    expect(limits).toContain("that is the eval corpus's question");
  });

  it("is pure over the log: the same events always produce the same report", () => {
    expect(routingReport(LOG)).toEqual(routingReport(LOG));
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

    expect(dispatched).toContain("routing-report");
    expect(documented).toContain("routing-report");
    expect(dispatched.filter((command) => !documented.includes(command))).toEqual([]);
    expect(documented.filter((command) => !dispatched.includes(command))).toEqual([]);
  });

  it("reads the log and never writes it", () => {
    const handler = source.slice(
      source.indexOf("async function cmdRoutingReport"),
      source.indexOf("async function cmdSetModelTier"),
    );
    expect(handler).toContain("readActivityEvents");
    expect(handler).not.toContain("appendActivityEvent");
    expect(handler).not.toContain("writeFile");
  });
});

describe("no model in the path", () => {
  it("holds for the routing module too, which lives under src/evals", () => {
    const code = readFileSync(join(__dirname, "..", "evals", "routing.ts"), "utf-8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    for (const forbidden of ["fetch(", "https://", "node:http", "anthropic", "openai", "child_process"]) {
      expect(code).not.toContain(forbidden);
    }
  });
});

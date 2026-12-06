import { join } from "node:path";

/** The deriver reuses parsers that live beside the workflow's IO; nothing here touches a real tree. */
jest.mock("../config.js", () => ({
  config: {
    rootDir: "/nonexistent",
    domain: "it",
    projectsDir: join("/nonexistent", "domains", "it", "projects"),
    codebasesDir: join("/nonexistent", "codebases"),
  },
}));

import { deriveGraph, type GraphSource } from "../graph/derive";
import { entityId } from "../graph/model";
import { graphCounts, openGraphDb, persistGraph, readGraph } from "../graph/store";

/**
 * The two shapes the ledger actually contains, taken from the real record:
 * `fixtures-and-mount-contract` shipped and was reverted on the same day, and
 * `annotation-transport-spike` closed with three tasks superseded before being run.
 */
const LEDGER = `project: ai-integrations
milestones:
  - name: fixtures-and-mount-contract
    started: 2026-08-11
    completed: 2026-08-11
    status: done
    plan: 20260811-fixtures-and-mount-contract.md
    revertedOn: 2026-08-11
    revertedReason: Superseded by the run-the-target-app architecture
    tasks:
      P1.1:
        status: done
        name: Make the TypeScript compiler available at runtime
  - name: annotation-transport-spike
    started: 2026-08-11
    completed: 2026-08-18
    status: done
    outcome: superseded
    plan: 20260811-annotation-transport-spike.md
    tasks:
      P1.1:
        status: done
        name: Write down what would make a mechanism the right one
      P2.1:
        status: superseded
        name: Try the injected overlay
        reason: Superseded before running; a local reverse proxy removes both failure modes
  - name: milestone-outcomes
    started: 2026-08-17
    completed: 2026-08-18
    status: done
    outcome: completed
    plan: 20260817-milestone-outcomes.md
    tasks:
      P1.1:
        status: done
        name: Terminal status
`;

const MILESTONE_YAML = `milestone: knowledge-graph
plan: plans/20260818-knowledge-graph.md
started: 2026-08-18
tasks:
  P1.1:
    status: done
  P1.2:
    status: superseded
    reason: The question changed before it was run
`;

const PLAN = `# knowledge-graph

## Spec
specs/knowledge-graph.md

## Phase 1: Derive

- task: P1.1
  name: The graph model
  files: [src/graph/model.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: []
  action: Define the closed sets.
  verify: npx jest graph-model
  done: Types compile.

- task: P1.2
  name: Parse the sources
  files: [src/graph/derive.ts]
  owner: backend
  parallel: false
  blockedBy: [P1.1]
  implements: []
  action: Project parsed specs.
  verify: npx jest graph-derive
  done: Triples appear.
`;

const ledgerSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/state/history.yaml",
  kind: "ledger",
  content: LEDGER,
  project: "ai-integrations",
};

const milestoneSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/state/milestones/knowledge-graph.yaml",
  kind: "milestone",
  content: MILESTONE_YAML,
  project: "ai-integrations",
};

const planSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/plans/20260818-knowledge-graph.md",
  kind: "plan",
  content: PLAN,
  project: "ai-integrations",
};

const graph = deriveGraph([ledgerSource, milestoneSource, planSource]);

function entity(type: Parameters<typeof entityId>[0], name: string) {
  const id = entityId(type, name);
  return graph.entities.find((candidate) => candidate.id === id);
}

describe("intervals come from the ledger's own fields", () => {
  it("opens a milestone at its started date, and leaves it open", () => {
    expect(entity("milestone", "ai-integrations/milestone-outcomes")?.validFrom).toBe("2026-08-17");
    expect(entity("milestone", "ai-integrations/milestone-outcomes")).not.toHaveProperty("validTo");
  });

  it("closes a reverted milestone at revertedOn, with the revert as the cause", () => {
    expect(entity("milestone", "ai-integrations/fixtures-and-mount-contract")).toMatchObject({
      validFrom: "2026-08-11",
      validTo: "2026-08-11",
      closedBy: "reverted: Superseded by the run-the-target-app architecture",
    });
  });

  it("closes the reverted milestone's edges with it, not only its node", () => {
    const ledgeredAs = graph.relations.find(
      (relation) =>
        relation.predicate === "ledgered-as" &&
        relation.from === entityId("milestone", "ai-integrations/fixtures-and-mount-contract"),
    );
    expect(ledgeredAs).toMatchObject({
      validTo: "2026-08-11",
      closedBy: "reverted: Superseded by the run-the-target-app architecture",
    });
  });

  it("closes a superseded task with the reason the ledger recorded", () => {
    expect(entity("task", "ai-integrations/20260811-annotation-transport-spike#P2.1")).toMatchObject({
      validTo: "2026-08-18",
      closedBy: "superseded: Superseded before running; a local reverse proxy removes both failure modes",
    });
  });

  it("closes a superseded task recorded in a milestone's own state file", () => {
    expect(entity("task", "ai-integrations/20260818-knowledge-graph#P1.2")).toMatchObject({
      validTo: "2026-08-18",
      closedBy: "superseded: The question changed before it was run",
    });
  });

  it("leaves a finished task open — done work's facts stay true", () => {
    const finished = entity("task", "ai-integrations/20260818-knowledge-graph#P1.1");
    expect(finished).not.toHaveProperty("validTo");
    expect(finished).not.toHaveProperty("closedBy");
    // The ledger only mints a task node when it has a supersession to record; a done ledger task is
    // already in the graph from its plan, or not at all when the plan was never read.
    expect(entity("task", "ai-integrations/20260811-annotation-transport-spike#P1.1")).toBeUndefined();
  });

  it("dates a plan from the date its filename records", () => {
    expect(entity("plan", "ai-integrations/20260818-knowledge-graph")?.validFrom).toBe("2026-08-18");
  });
});

describe("as-of queries", () => {
  const revertedMilestone = entityId("milestone", "ai-integrations/fixtures-and-mount-contract");
  const supersededTask = entityId("task", "ai-integrations/20260818-knowledge-graph#P1.2");

  function names(asOf?: string): string[] {
    const db = openGraphDb(":memory:");
    persistGraph(db, graph);
    const read = readGraph(db, asOf === undefined ? {} : { asOf });
    db.close();
    return read.entities.map((entity) => entity.id);
  }

  it("returns a fact as live inside its window", () => {
    // Shipped and reverted the same day: the window is that day, and it was true on it.
    expect(names("2026-08-11")).toContain(revertedMilestone);
  });

  it("excludes it after the window closes", () => {
    expect(names("2026-08-12")).not.toContain(revertedMilestone);
  });

  it("excludes it before the window opens", () => {
    expect(names("2026-08-10")).not.toContain(revertedMilestone);
  });

  it("excludes closed facts by default, which is what now means", () => {
    expect(names()).not.toContain(revertedMilestone);
    expect(names()).not.toContain(supersededTask);
  });

  it("keeps open facts at every date, including ones the sources never dated", () => {
    const undatedSpec = entityId("spec", "ai-integrations/knowledge-graph");
    expect(names("2026-01-01")).toContain(undatedSpec);
    expect(names("2030-01-01")).toContain(undatedSpec);
    expect(names()).toContain(undatedSpec);
  });

  it("drops edges whose endpoints fell out of the window", () => {
    const db = openGraphDb(":memory:");
    persistGraph(db, graph);
    const now = readGraph(db);
    const live = new Set(now.entities.map((entity) => entity.id));
    db.close();

    expect(now.relations.every((relation) => live.has(relation.from) && live.has(relation.to))).toBe(true);
    expect(
      now.relations.some((relation) => relation.from === revertedMilestone || relation.to === revertedMilestone),
    ).toBe(false);
  });
});

describe("closing is annotation, never deletion", () => {
  it("stores every row regardless of whether its interval is closed", () => {
    const db = openGraphDb(":memory:");
    persistGraph(db, graph);
    const stored = graphCounts(db);
    db.close();

    expect(stored.entities).toBe(graph.entities.length);
    expect(stored.relations).toBe(graph.relations.length);
  });

  it("does not shrink the graph when a milestone is reverted", () => {
    const withoutRevert = deriveGraph([
      { ...ledgerSource, content: LEDGER.replace(/\n    revertedOn:.*\n    revertedReason:.*/, "") },
      milestoneSource,
      planSource,
    ]);

    expect(graph.entities).toHaveLength(withoutRevert.entities.length);
    expect(graph.relations).toHaveLength(withoutRevert.relations.length);

    const before = withoutRevert.entities.find(
      (entity) => entity.id === entityId("milestone", "ai-integrations/fixtures-and-mount-contract"),
    );
    expect(before?.validTo).toBeUndefined();
  });
});

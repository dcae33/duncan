import { join } from "node:path";

/**
 * The deriver is pure over supplied content, but it reuses the repo's own parsers, and those live in
 * modules that also carry the workflow's IO. Stubbing the config module keeps this suite off the
 * real repo root — the alternative is a second parser for the same syntax, which is exactly what the
 * reuse exists to prevent.
 */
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

const SPEC = `# knowledge-graph

**Status**: draft

## Objective
Make the graph the repo already stores queryable.

## Functional Requirements

### FR-001: The graph is derived from structured fields, deterministically
A build pass walks the projects tree.

### FR-002: The index is a projection with drift detection
The graph persists as three SQLite tables.
`;

const PLAN = `# knowledge-graph

**Status**: planned
**Posture**: standard

## Overview
Derive the graph the repo already stores.

## Spec
specs/knowledge-graph.md
Spec snapshot: hash=6a30d5add9d0 FRs=[FR-001, FR-002]

## Phase 1: Derive

- task: P1.1
  name: The graph model and computed identity
  files: [mcp-server/src/graph/model.ts]
  owner: backend
  parallel: false
  blockedBy: []
  implements: [FR-001]
  action: Define the closed entity and relation type sets.
  verify: npx jest graph-model
  done: Types compile as a closed set.

- task: P1.2
  name: Parse the workflow sources into triples
  files: [mcp-server/src/graph/derive.ts]
  owner: backend
  parallel: false
  blockedBy: [P1.1]
  implements: [FR-001, FR-002]
  action: Project parsed specs into entities and relations.
  verify: npx jest graph-derive
  done: Fixture sources yield the expected typed triples.
`;

/** The plan's whole spec pointer, removed to make a plan whose `implements:` ids cannot resolve. */
const SPEC_SECTION = `## Spec
specs/knowledge-graph.md
Spec snapshot: hash=6a30d5add9d0 FRs=[FR-001, FR-002]

`;

const MILESTONE = `milestone: knowledge-graph
plan: plans/20260818-knowledge-graph.md
started: '2026-08-18'
tasks:
  P1.1:
    status: done
  P1.2:
    status: in_progress
`;

const LEDGER = `project: ai-integrations
milestones:
  - name: milestone-outcomes
    started: '2026-08-17'
    completed: '2026-08-18'
    status: done
    outcome: completed
    plan: plans/20260817-milestone-outcomes.md
    tasks:
      P1.1:
        status: done
        name: Terminal status
`;

const PROJECT = `# Ai Integrations

## Vision
Token-optimized context management for multi-project software work.
`;

function sources(...extra: GraphSource[]): GraphSource[] {
  return extra;
}

const specSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/specs/knowledge-graph.md",
  kind: "spec",
  content: SPEC,
  project: "ai-integrations",
};

const planSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/plans/20260818-knowledge-graph.md",
  kind: "plan",
  content: PLAN,
  project: "ai-integrations",
};

const milestoneSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/state/milestones/knowledge-graph.yaml",
  kind: "milestone",
  content: MILESTONE,
  project: "ai-integrations",
};

const ledgerSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/state/history.yaml",
  kind: "ledger",
  content: LEDGER,
  project: "ai-integrations",
};

const projectSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/project.md",
  kind: "project",
  content: PROJECT,
  project: "ai-integrations",
};

/** Every relation as `predicate from->to` in entity-name terms, for readable assertions. */
function triples(graph: ReturnType<typeof deriveGraph>): string[] {
  const names = new Map(graph.entities.map((entity) => [entity.id, `${entity.type}:${entity.name}`]));
  return graph.relations.map(
    (relation) =>
      `${names.get(relation.from) ?? relation.from} -${relation.predicate}-> ${names.get(relation.to) ?? relation.to}`,
  );
}

describe("projecting the workflow sources", () => {
  it("declares a project's specs and a spec's FRs", () => {
    const graph = deriveGraph(sources(projectSource, specSource));

    expect(triples(graph)).toEqual([
      "project:ai-integrations -declares-> spec:ai-integrations/knowledge-graph",
      "spec:ai-integrations/knowledge-graph -declares-> fr:ai-integrations/knowledge-graph#FR-001",
      "spec:ai-integrations/knowledge-graph -declares-> fr:ai-integrations/knowledge-graph#FR-002",
    ]);
  });

  it("carries the FR's own headline as its description", () => {
    const graph = deriveGraph(sources(specSource));
    const fr = graph.entities.find((entity) => entity.name.endsWith("#FR-002"));
    expect(fr?.description).toBe("The index is a projection with drift detection");
    expect(fr?.source).toBe(specSource.path);
  });

  it("contains a plan's tasks, its spec reference, its implements and its blockedBy", () => {
    const graph = deriveGraph(sources(planSource));

    expect(triples(graph)).toEqual([
      "task:ai-integrations/20260818-knowledge-graph#P1.2 -blockedBy-> task:ai-integrations/20260818-knowledge-graph#P1.1",
      "plan:ai-integrations/20260818-knowledge-graph -contains-> task:ai-integrations/20260818-knowledge-graph#P1.1",
      "plan:ai-integrations/20260818-knowledge-graph -contains-> task:ai-integrations/20260818-knowledge-graph#P1.2",
      "project:ai-integrations -contains-> plan:ai-integrations/20260818-knowledge-graph",
      "task:ai-integrations/20260818-knowledge-graph#P1.1 -implements-> fr:ai-integrations/knowledge-graph#FR-001",
      "task:ai-integrations/20260818-knowledge-graph#P1.2 -implements-> fr:ai-integrations/knowledge-graph#FR-001",
      "task:ai-integrations/20260818-knowledge-graph#P1.2 -implements-> fr:ai-integrations/knowledge-graph#FR-002",
      "plan:ai-integrations/20260818-knowledge-graph -specRef-> spec:ai-integrations/knowledge-graph",
    ]);
  });

  it("resolves an FR named in a plan and declared in its spec to one node", () => {
    const graph = deriveGraph(sources(specSource, planSource));
    const expected = entityId("fr", "ai-integrations/knowledge-graph#FR-001");

    const matches = graph.entities.filter((entity) => entity.type === "fr" && entity.id === expected);
    expect(matches).toHaveLength(1);
    // The spec is what defines it, so the spec is what the node cites and describes.
    expect(matches[0].source).toBe(specSource.path);
    expect(matches[0].description).toBe(
      "The graph is derived from structured fields, deterministically",
    );
  });

  it("ledgers a milestone with its outcome and its plan", () => {
    const graph = deriveGraph(sources(ledgerSource));

    expect(triples(graph)).toEqual([
      "project:ai-integrations -contains-> milestone:ai-integrations/milestone-outcomes",
      "milestone:ai-integrations/milestone-outcomes -ledgered-as-> plan:ai-integrations/20260817-milestone-outcomes",
    ]);
    expect(graph.entities.find((entity) => entity.type === "milestone")?.description).toBe(
      "ledgered completed",
    );
  });

  it("hangs a milestone's tracked tasks off the milestone, qualified by its plan", () => {
    const graph = deriveGraph(sources(planSource, milestoneSource));

    expect(triples(graph)).toContain(
      "milestone:ai-integrations/knowledge-graph -contains-> task:ai-integrations/20260818-knowledge-graph#P1.1",
    );
    // The same task node the plan produced, not a second one.
    expect(graph.entities.filter((entity) => entity.type === "task")).toHaveLength(2);
  });
});

describe("what cannot be derived is counted, never guessed", () => {
  it("skips a project-scoped source with no owning project", () => {
    const graph = deriveGraph(sources({ ...specSource, project: undefined }));
    expect(graph.entities).toEqual([]);
    expect(graph.skipped).toEqual([
      { path: specSource.path, reason: "no owning project supplied for a spec source" },
    ]);
  });

  it("skips a source kind it does not know", () => {
    const graph = deriveGraph(sources({ ...specSource, kind: "sketch" as never }));
    expect(graph.skipped[0].reason).toBe('unknown source kind "sketch"');
  });

  it("skips unparseable YAML with the parser's own reason", () => {
    const graph = deriveGraph(sources({ ...ledgerSource, content: "milestones:\n  - name: [unclosed\n" }));
    expect(graph.skipped).toHaveLength(1);
    expect(graph.skipped[0].reason).toMatch(/^unparseable YAML: /);
  });

  it("derives a spec-less plan's tasks but records its unresolvable implements", () => {
    const graph = deriveGraph(sources({ ...planSource, content: PLAN.replace(SPEC_SECTION, "") }));

    expect(graph.entities.filter((entity) => entity.type === "task")).toHaveLength(2);
    expect(graph.entities.filter((entity) => entity.type === "fr")).toHaveLength(0);
    expect(graph.skipped.map((skip) => skip.reason)).toEqual([
      "task P1.1 implements FR-001, but the plan references no spec to resolve it against",
      "task P1.2 implements FR-001, but the plan references no spec to resolve it against",
      "task P1.2 implements FR-002, but the plan references no spec to resolve it against",
    ]);
  });

  it("records a blockedBy pointing at a task the plan does not declare", () => {
    const graph = deriveGraph(sources({ ...planSource, content: PLAN.replace("blockedBy: [P1.1]", "blockedBy: [P9.9]") }));
    expect(graph.skipped[0].reason).toBe(
      "task P1.2 is blockedBy P9.9, which the plan does not declare",
    );
  });

  it("records a plan with no task blocks", () => {
    const graph = deriveGraph(sources({ ...planSource, content: "# empty\n\n## Spec\nspecs/knowledge-graph.md\n" }));
    expect(graph.skipped).toEqual([
      { path: planSource.path, reason: "plan declares no parseable task blocks" },
    ]);
  });

  it("records a ledger entry with no plan and one with no name", () => {
    const graph = deriveGraph(
      sources({
        ...ledgerSource,
        content: "project: ai-integrations\nmilestones:\n  - name: nameless-plan\n  - started: '2026-01-01'\n",
      }),
    );
    expect(graph.skipped.map((skip) => skip.reason).sort()).toEqual([
      'ledger entry "nameless-plan" records no plan',
      "ledger entry 1 has no milestone name",
    ]);
  });
});

describe("determinism", () => {
  it("produces deep-equal output on two runs over identical input", () => {
    const input = sources(projectSource, specSource, planSource, milestoneSource, ledgerSource);
    expect(deriveGraph(input)).toEqual(deriveGraph(input));
  });

  it("produces identical output regardless of the order the sources arrive in", () => {
    const forward = deriveGraph(sources(specSource, planSource, ledgerSource));
    const reverse = deriveGraph(sources(ledgerSource, planSource, specSource));
    expect(reverse.relations).toEqual(forward.relations);
    expect(reverse.entities.map((entity) => entity.id)).toEqual(forward.entities.map((entity) => entity.id));
  });
});

// ---------------------------------------------------------------------------
// The knowledge stores
// ---------------------------------------------------------------------------

const MEMORY_A = `---
name: feedback-copy-no-llm-tells
description: ALL task text must avoid machine-generated tells.
metadata:
  type: feedback
---

Operator directive: never use language typically used by LLMs in user-facing copy.

Related: [[feedback_unbiased_responses]] and [[project_ai_integrations_dev_model]].
`;

const MEMORY_B = `---
name: project_ai_integrations_dev_model
description: Tool dev model.
---

Code in codebases/, spec and plan in the parent. See [[feedback-copy-no-llm-tells]].
`;

const DECISION = `# The annotation overlay arrives by local proxy injection

**Date**: 2026-08-11
**Project**: ai-integrations
**Context**: Phase 0 of the revised UI work substrate had to choose a transport.

## Decision

Recorded against \`knowledge-graph\` and the spec at \`specs/knowledge-graph.md\`.
Superseding the earlier \`discard-db\` note, and see \`npm test\` for the check.
`;

const CONVENTIONS = `# IT Domain Conventions

## Code Comments

Comments explain why, not what.

## Naming Conventions

Kebab-case directories.
`;

const memoryA: GraphSource = {
  path: "assistant/memory/feedback_copy_no_llm_tells.md",
  kind: "memory",
  content: MEMORY_A,
};

const memoryB: GraphSource = {
  path: "assistant/memory/project_ai_integrations_dev_model.md",
  kind: "memory",
  content: MEMORY_B,
};

const decisionSource: GraphSource = {
  path: "domains/it/projects/ai-integrations/decisions/2026-08-11-annotation-transport-mechanism.md",
  kind: "decision",
  content: DECISION,
  project: "ai-integrations",
};

const conventionsSource: GraphSource = {
  path: "domains/it/conventions.md",
  kind: "conventions",
  content: CONVENTIONS,
};

/** Aliases as `alias -> type:name`, for readable assertions. */
function aliasPairs(graph: ReturnType<typeof deriveGraph>): string[] {
  const names = new Map(graph.entities.map((entity) => [entity.id, `${entity.type}:${entity.name}`]));
  return graph.aliases.map((alias) => `${alias.alias} -> ${names.get(alias.entityId) ?? alias.entityId}`);
}

describe("the memory store", () => {
  it("names a memory by its frontmatter and describes it by its description", () => {
    const graph = deriveGraph(sources(memoryA));
    const memory = graph.entities.find((entity) => entity.type === "memory");
    expect(memory?.name).toBe("feedback-copy-no-llm-tells");
    expect(memory?.description).toBe("ALL task text must avoid machine-generated tells.");
    expect(memory?.source).toBe(memoryA.path);
  });

  it("turns wikilinks into typed edges between memory entities", () => {
    const graph = deriveGraph(sources(memoryA, memoryB));

    expect(triples(graph)).toEqual([
      "memory:feedback-copy-no-llm-tells -wikilink-> memory:feedback_unbiased_responses",
      "memory:feedback-copy-no-llm-tells -wikilink-> memory:project_ai_integrations_dev_model",
      "memory:project_ai_integrations_dev_model -wikilink-> memory:feedback-copy-no-llm-tells",
    ]);
  });

  it("resolves a kebab frontmatter name and the snake filename that links to it to one node", () => {
    const graph = deriveGraph(sources(memoryA, memoryB));
    // MEMORY_B links to `feedback-copy-no-llm-tells`; the file is `feedback_copy_no_llm_tells.md`.
    expect(graph.entities.filter((entity) => entity.type === "memory")).toHaveLength(3);
    expect(graph.entities.filter((entity) => entity.name === "feedback-copy-no-llm-tells")).toHaveLength(1);
  });

  it("aliases a memory by both the name it declares and the filename wikilinks use", () => {
    const graph = deriveGraph(sources(memoryA));
    expect(aliasPairs(graph)).toEqual([
      "feedback-copy-no-llm-tells -> memory:feedback-copy-no-llm-tells",
      "feedback_copy_no_llm_tells -> memory:feedback-copy-no-llm-tells",
    ]);
  });

  it("counts a memory file whose frontmatter will not parse, and still derives it from its filename", () => {
    const graph = deriveGraph(sources({ ...memoryA, content: "---\nname: [unclosed\n---\n\nbody\n" }));
    expect(graph.entities[0]).toMatchObject({ type: "memory", name: "feedback_copy_no_llm_tells" });
    expect(graph.skipped.map((skip) => skip.reason)).toEqual([
      expect.stringMatching(/^unparseable frontmatter: /),
      expect.stringMatching(/^unparseable frontmatter: /),
    ]);
  });
});

describe("decision records", () => {
  it("links a decision to the spec and the milestone it names", () => {
    const graph = deriveGraph(sources(specSource, ledgerSource, milestoneSource, planSource, decisionSource));

    expect(triples(graph)).toContain(
      "milestone:ai-integrations/knowledge-graph -contains-> decision:ai-integrations/2026-08-11-annotation-transport-mechanism",
    );
    expect(triples(graph)).toContain(
      "decision:ai-integrations/2026-08-11-annotation-transport-mechanism -specRef-> spec:ai-integrations/knowledge-graph",
    );
  });

  it("carries the decision's date as the date the fact became true", () => {
    const graph = deriveGraph(sources(decisionSource));
    const decision = graph.entities.find((entity) => entity.type === "decision");
    expect(decision?.validFrom).toBe("2026-08-11");
    expect(decision?.description).toBe("The annotation overlay arrives by local proxy injection");
  });

  it("aliases a decision with and without its date prefix", () => {
    const graph = deriveGraph(sources(decisionSource));
    expect(aliasPairs(graph)).toEqual([
      "2026-08-11-annotation-transport-mechanism -> decision:ai-integrations/2026-08-11-annotation-transport-mechanism",
      "annotation-transport-mechanism -> decision:ai-integrations/2026-08-11-annotation-transport-mechanism",
    ]);
  });

  it("counts a spec reference that does not resolve, and stays quiet about code spans that are not references", () => {
    const graph = deriveGraph(sources(decisionSource));
    // `npm test` and `discard-db` are code spans naming no milestone: prose, not edges, not skips.
    expect(graph.skipped).toEqual([
      {
        path: decisionSource.path,
        reason: "references specs/knowledge-graph.md, which the project does not declare",
      },
    ]);
    expect(graph.relations.filter((relation) => relation.predicate === "specRef")).toHaveLength(0);
  });
});

describe("the conventions file", () => {
  it("makes one entity per section, aliased by its heading", () => {
    const graph = deriveGraph(sources(conventionsSource));
    expect(graph.entities.map((entity) => `${entity.type}:${entity.name}`)).toEqual([
      "convention:Code Comments",
      "convention:Naming Conventions",
    ]);
    expect(aliasPairs(graph)).toEqual([
      "Code Comments -> convention:Code Comments",
      "Naming Conventions -> convention:Naming Conventions",
    ]);
  });

  it("counts a conventions file with no sections", () => {
    const graph = deriveGraph(sources({ ...conventionsSource, content: "# Conventions\n\nnothing yet\n" }));
    expect(graph.skipped).toEqual([
      { path: conventionsSource.path, reason: "conventions file declares no `## ` sections" },
    ]);
  });
});

describe("aliases across the workflow sources", () => {
  it("records the short forms the operator actually writes", () => {
    const graph = deriveGraph(sources(specSource, planSource, ledgerSource));
    // The ledger names a plan but does not declare it, so no alias is minted from a reference — only
    // the plan file itself mints the short forms the plan is spoken about by.
    expect(aliasPairs(graph)).toEqual([
      "20260818-knowledge-graph -> plan:ai-integrations/20260818-knowledge-graph",
      "FR-001 -> fr:ai-integrations/knowledge-graph#FR-001",
      "FR-002 -> fr:ai-integrations/knowledge-graph#FR-002",
      "knowledge-graph -> plan:ai-integrations/20260818-knowledge-graph",
      "knowledge-graph -> spec:ai-integrations/knowledge-graph",
      "milestone-outcomes -> milestone:ai-integrations/milestone-outcomes",
      "P1.1 -> task:ai-integrations/20260818-knowledge-graph#P1.1",
      "P1.2 -> task:ai-integrations/20260818-knowledge-graph#P1.2",
    ]);
  });
});

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  QUESTIONS_SCHEMA_VERSION,
  appendQuestion,
  readQuestions,
} from "../activity/questions";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "questions-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function storePath(): string {
  return join(home, "assistant", "activity", "questions.jsonl");
}

describe("the questions store", () => {
  it("round-trips what was asked, verbatim and stamped", async () => {
    const ok = await appendQuestion(storePath(), {
      ts: "2026-08-19T13:00:00.000Z",
      question: "which tasks implement FR-004 of the milestone-outcomes spec?",
      source: "query-graph",
      matched: 6,
      total: 3240,
    });
    expect(ok).toBe(true);

    const { questions, skipped } = await readQuestions(storePath());
    expect(skipped).toBe(0);
    expect(questions).toEqual([
      {
        v: QUESTIONS_SCHEMA_VERSION,
        ts: "2026-08-19T13:00:00.000Z",
        question: "which tasks implement FR-004 of the milestone-outcomes spec?",
        source: "query-graph",
        matched: 6,
        total: 3240,
      },
    ]);
  });

  it("skips and counts a malformed line without poisoning the read", async () => {
    await appendQuestion(storePath(), {
      ts: "2026-08-19T13:00:00.000Z",
      question: "what shipped last week?",
      source: "wrap-up",
      answeredBy: "digest",
      quality: "good",
    });
    const raw = await readFile(storePath(), "utf-8");
    await writeFile(storePath(), `${raw}not json\n{"ts":"x","question":42,"source":"wrap-up"}\n`, "utf-8");

    const { questions, skipped } = await readQuestions(storePath());
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toBe("what shipped last week?");
    expect(skipped).toBe(2);
  });
});

/**
 * Exactly what the query-graph command composes, capture included: answer, render, then append —
 * with the render settled before the capture is attempted, so a capture failure cannot reach it.
 */
describe("what query-graph composes: answer first, capture after", () => {
  it("captures the question verbatim with its counts; the answer never depends on the capture", async () => {
    const { openGraphDb, persistGraph } = await import("../graph/store");
    const { entityId, makeEntity, makeRelation } = await import("../graph/model");
    const { queryGraph, renderFacts } = await import("../graph/query");

    const db = openGraphDb(":memory:");
    persistGraph(db, {
      entities: [
        makeEntity({ type: "task", name: "demo/20260819-demo#P1.1", source: "plans/p.md" }),
        makeEntity({ type: "fr", name: "demo/demo#FR-001", source: "specs/s.md" }),
      ],
      relations: [
        makeRelation({
          from: entityId("task", "demo/20260819-demo#P1.1"),
          to: entityId("fr", "demo/demo#FR-001"),
          predicate: "implements",
          source: "plans/p.md",
        }),
      ],
      aliases: [{ alias: "P1.1", entityId: entityId("task", "demo/20260819-demo#P1.1"), source: "plans/p.md" }],
    });

    const question = "what does P1.1 implement?";
    const answer = queryGraph(db, question, {});
    const rendered = renderFacts(answer);
    db.close();

    const record = {
      ts: "2026-08-19T14:00:00.000Z",
      question,
      source: "query-graph" as const,
      matched: answer.facts.length,
      total: answer.total,
    };
    expect(await appendQuestion(storePath(), record)).toBe(true);
    const blocked = join(home, "blocked-file");
    await writeFile(blocked, "occupied", "utf-8");
    expect(await appendQuestion(join(blocked, "questions.jsonl"), record)).toBe(false);

    // The answer was settled before either capture ran, and neither outcome touched it.
    expect(renderFacts(answer)).toBe(rendered);

    const { questions } = await readQuestions(storePath());
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ question, source: "query-graph", matched: 1, total: 1 });
  });
});

describe("wrap-up records", () => {
  it("round-trips the full judgement shape record-question writes", async () => {
    await appendQuestion(storePath(), {
      ts: "2026-08-19T00:00:00Z",
      question: "what did I work on in shop the last two weeks?",
      source: "wrap-up",
      project: "shop",
      answeredBy: "digest",
      quality: "partial",
      note: "needed a manual git-log pass on top",
    });

    const { questions, skipped } = await readQuestions(storePath());
    expect(skipped).toBe(0);
    expect(questions[0]).toMatchObject({
      source: "wrap-up",
      project: "shop",
      answeredBy: "digest",
      quality: "partial",
    });
  });
});

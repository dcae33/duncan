import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  QUESTIONS_PATH,
  appendQuestion,
  gapsByProject,
  openGaps,
  readQuestions,
  type QuestionRecordInput,
} from "../activity/questions";
import { runCli } from "./helpers/knowledge-fixture";

let root: string;
const store = (): string => join(root, QUESTIONS_PATH);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "knowledge-gaps-"));
  // The root marker the override requires; without it the CLI would fall back to the real tree.
  await mkdir(join(root, "domains"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const ask = (ts: string, question: string, extra: Partial<QuestionRecordInput> = {}): QuestionRecordInput => ({
  ts,
  question,
  source: "wrap-up",
  project: "demo",
  answeredBy: "steward",
  ...extra,
});

async function seed(records: QuestionRecordInput[]): Promise<void> {
  for (const record of records) await appendQuestion(store(), record);
}

const SEEDED: QuestionRecordInput[] = [
  ask("2026-10-01T09:00:00Z", "who approves a record?", { sourceKind: "knowledge", quality: "good" }),
  ask("2026-10-02T09:00:00Z", "where is the export built?", { sourceKind: "code", quality: "good", gap: true }),
  ask("2026-10-03T09:00:00Z", "which env sets the mail host?", { sourceKind: "code", quality: "partial" }),
  ask("2026-10-04T09:00:00Z", "what does archived mean?", { quality: "unanswered", note: "no page, no code hit" }),
  ask("2026-10-05T09:00:00Z", "who hosts the app?", { project: "other", sourceKind: "none", gap: true }),
  { ts: "2026-10-05T10:00:00Z", question: "what shipped?", source: "wrap-up", quality: "unanswered" },
];

describe("record-question's knowledge fields in the store", () => {
  it("round-trip sourceKind, gap and closesGap as given", async () => {
    await seed([ask("2026-10-06T09:00:00Z", "where is the export built?", { sourceKind: "knowledge", closesGap: "2026-10-02T09:00:00Z" })]);
    const { questions, skipped } = await readQuestions(store());
    expect(skipped).toBe(0);
    expect(questions[0]).toMatchObject({ sourceKind: "knowledge", closesGap: "2026-10-02T09:00:00Z", answeredBy: "steward", source: "wrap-up" });
  });

  it("leave a store written in the old shape parsing with no skips", async () => {
    await mkdir(join(root, "assistant", "activity"), { recursive: true });
    await writeFile(
      store(),
      [
        '{"v":1,"ts":"2026-08-19T13:00:00.000Z","question":"which tasks implement FR-004?","source":"query-graph","matched":6,"total":3240}',
        '{"v":1,"ts":"2026-08-19T00:00:00Z","question":"what did I work on?","source":"wrap-up","project":"shop","answeredBy":"digest","quality":"partial"}',
        "",
      ].join("\n"),
      "utf-8",
    );
    const { questions, skipped } = await readQuestions(store());
    expect(skipped).toBe(0);
    expect(questions).toHaveLength(2);
    expect(openGaps(questions)).toEqual([]);
  });
});

describe("the open gaps", () => {
  it("are the code-sourced, gap-flagged and unanswered asks of a project, not a knowledge-sourced good one", async () => {
    await seed(SEEDED);
    const gaps = openGaps((await readQuestions(store())).questions);
    expect(gaps.map((gap) => gap.question)).toEqual([
      "where is the export built?",
      "which env sets the mail host?",
      "what does archived mean?",
      "who hosts the app?",
    ]);
  });

  it("close when a later record of the same project names the gap's ts", async () => {
    await seed([
      ...SEEDED,
      ask("2026-10-07T09:00:00Z", "where is the export built?", { sourceKind: "knowledge", closesGap: "2026-10-02T09:00:00Z" }),
      ask("2026-10-07T10:00:00Z", "who hosts the app?", { sourceKind: "knowledge", closesGap: "2026-10-05T09:00:00Z" }),
    ]);
    const gaps = openGaps((await readQuestions(store())).questions);
    expect(gaps.map((gap) => gap.ts)).toEqual(["2026-10-03T09:00:00Z", "2026-10-04T09:00:00Z", "2026-10-05T09:00:00Z"]);
  });

  it("narrow by project and since", async () => {
    await seed(SEEDED);
    const { questions } = await readQuestions(store());
    expect(openGaps(questions, { project: "other" }).map((gap) => gap.project)).toEqual(["other"]);
    expect(openGaps(questions, { project: "demo", since: "2026-10-03" }).map((gap) => gap.ts)).toEqual([
      "2026-10-03T09:00:00Z",
      "2026-10-04T09:00:00Z",
    ]);
  });

  it("group by project with a count each", async () => {
    await seed(SEEDED);
    const grouped = gapsByProject(openGaps((await readQuestions(store())).questions));
    expect(grouped.map((entry) => [entry.project, entry.count])).toEqual([
      ["demo", 3],
      ["other", 1],
    ]);
    expect(grouped[0].gaps[2]).toEqual({
      ts: "2026-10-04T09:00:00Z",
      question: "what does archived mean?",
      quality: "unanswered",
      note: "no page, no code hit",
    });
  });
});

describe("in the CLI", () => {
  it("record-question stores the fields and rejects an unknown sourceKind naming the field", () => {
    const recorded = runCli(root, "record-question", {
      question: "where is the export built?",
      date: "2026-10-22",
      timestamp: "2026-10-22T08:15:00Z",
      project: "demo",
      answeredBy: "steward",
      quality: "good",
      sourceKind: "code",
      gap: true,
    });
    expect(recorded.status).toBe(0);
    expect(JSON.parse(recorded.stdout).recorded).toMatchObject({ source: "wrap-up", sourceKind: "code", gap: true });

    const closing = runCli(root, "record-question", {
      question: "where is the export built?",
      date: "2026-10-22",
      project: "demo",
      sourceKind: "knowledge",
      closesGap: "2026-10-22T08:15:00Z",
    });
    expect(JSON.parse(closing.stdout).recorded.closesGap).toBe("2026-10-22T08:15:00Z");

    const bad = runCli(root, "record-question", { question: "q", date: "2026-10-22", sourceKind: "docs" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("Invalid sourceKind");
    const badGap = runCli(root, "record-question", { question: "q", date: "2026-10-22", gap: "yes" });
    expect(badGap.stderr).toContain("Invalid gap");
  });

  it("record-question stamps two asks recorded today without a timestamp with distinct instants", () => {
    const today = new Date().toISOString().slice(0, 10);
    const first = runCli(root, "record-question", { question: "who approves?", date: today, project: "demo", gap: true });
    const second = runCli(root, "record-question", { question: "who approves?", date: today, project: "demo", gap: true });
    const [a, b] = [first, second].map((run) => JSON.parse(run.stdout).recorded.ts as string);
    expect(a.startsWith(`${today}T`)).toBe(true);
    expect(a).not.toBe(`${today}T00:00:00Z`);
    expect(b).not.toBe(a);
    // A backdated record keeps midnight of its date.
    const backdated = runCli(root, "record-question", { question: "q", date: "2026-01-05" });
    expect(JSON.parse(backdated.stdout).recorded.ts).toBe("2026-01-05T00:00:00Z");
  });

  it("knowledge-gaps lists open gaps per project, and nothing with exit 0 for a missing store", async () => {
    const empty = runCli(root, "knowledge-gaps", {});
    expect(empty.status).toBe(0);
    expect(JSON.parse(empty.stdout)).toMatchObject({ total: 0, projects: [] });

    await seed(SEEDED);
    const listed = runCli(root, "knowledge-gaps", { project: "demo" });
    expect(listed.status).toBe(0);
    expect(JSON.parse(listed.stdout)).toMatchObject({ total: 3, projects: [{ project: "demo", count: 3 }] });
  });

  it("appears in help and in dispatch", () => {
    const cli = readFileSync(join(__dirname, "..", "cli.ts"), "utf-8");
    const usage = cli.slice(cli.indexOf("function printUsage"), cli.indexOf("function succeed"));
    expect(usage).toMatch(/^ {2}knowledge-gaps .*optional project, since YYYY-MM-DD/m);
    expect(usage).toMatch(/^ {2}record-question .*sourceKind knowledge\|code\|none, gap true\|false, closesGap/m);
    expect(cli).toContain('"knowledge-gaps": cmdKnowledgeGaps,');
  });
});

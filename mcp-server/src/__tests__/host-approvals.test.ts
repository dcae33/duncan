import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPROVAL_SERVER, NOT_A_QUESTION, NOT_A_STEP, NOT_QUESTIONS_OF_THE_FORM, TOO_LONG_TO_SHOW, notOfTheForm, runEndedFirst, type StepWord } from "../host/approvals";
import { isGroupAlive } from "../benchmark/process-group";
import { LONGEST_SHOWN_BYTES, askingFoldersOf, readAnswer, writeAnswer, writeRequest } from "../host/asking";
import { HOST_RUN_LIMIT_MS, STOPPED_SENTENCE, createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession, sessionFolder, type HostSessionRecord } from "../host/sessions";
import * as session from "../models/session";
import { ANSWERS_FOLDER_VARIABLE, APPROVE_TOOL, ASKED_FOLDER_VARIABLE } from "../tools/approve";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

jest.mock("../models/session", () => {
  const actual = jest.requireActual<typeof session>("../models/session");
  return { ...actual, startSession: jest.fn(actual.startSession) };
});
const started = jest.mocked(session.startSession);

/**
 * The host's side of asking, with the stand-in program as the CLI: while a run holds, the test writes
 * requests into the folder the run's MCP configuration names, as the approval tool would.
 */

let base: string;
let root: string;
let hold: string;
let fake: FakeClaude;
let runs: HostRuns;
const SERVER = ["/usr/bin/node", "/engine/mcp-server/dist/index.js"];

beforeEach(() => {
  started.mockClear();
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-approvals-")));
  root = join(base, "install");
  hold = join(base, "hold");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(hold);
  mkdirSync(root, { recursive: true });
  fake = makeFakeClaude(base);
  runs = createHostRuns({ install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], environment: { FAKE_HOLD: hold }, approvalProgram: SERVER });
});

afterEach(async () => {
  for (const name of readdirSync(hold).filter((file) => file.endsWith(".held"))) writeFileSync(join(hold, name.replace(".held", ".release")), "");
  await runs.idle();
  rmSync(base, { recursive: true, force: true });
});

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const heldPids = (): number[] => readdirSync(hold).filter((name) => name.endsWith(".held")).map((name) => Number(name.split(".")[0]));

/** A session whose first run is held before its result, and the folders its MCP configuration names. */
async function waitingSession(): Promise<{ id: string; asked: string; answers: string; release: () => void }> {
  const answer = runs.start({ project: "billing", words: "Do the work." });
  if (!("session" in answer)) throw new Error(answer.refused);
  await until(() => heldPids().length === 1, "the run");
  const [call] = fake.calls();
  const config = JSON.parse(call.argv[call.argv.indexOf("--mcp-config") + 1]) as { mcpServers: Record<string, { env: Record<string, string> }> };
  const { env } = config.mcpServers[APPROVAL_SERVER];
  return { id: answer.session.id, asked: env[ASKED_FOLDER_VARIABLE], answers: env[ANSWERS_FOLDER_VARIABLE], release: () => writeFileSync(join(hold, `${heldPids()[0]}.release`), "") };
}

const record = (id: string): HostSessionRecord | undefined => readSession(root, id);
const hostLines = (id: string): string[] => readEvents(root, id).flatMap((event) => ("host" in event ? [event.host] : []));

describe("the run is given the approval server", () => {
  it("names Duncan's server with the session's two folders, its tool and the quiet limit of a run, and the starter is given the folder of requests alone as writable", async () => {
    const { id, asked, answers, release } = await waitingSession();
    expect({ asked, answers }).toEqual(askingFoldersOf(sessionFolder(root, id)));
    const argv = fake.calls()[0].argv;
    expect(JSON.parse(argv[argv.indexOf("--mcp-config") + 1])).toEqual({
      mcpServers: { [APPROVAL_SERVER]: { type: "stdio", command: SERVER[0], args: [SERVER[1]], env: { [ASKED_FOLDER_VARIABLE]: asked, [ANSWERS_FOLDER_VARIABLE]: answers }, timeout: HOST_RUN_LIMIT_MS } },
    });
    expect(argv[argv.indexOf("--permission-prompt-tool") + 1]).toBe(`mcp__${APPROVAL_SERVER}__${APPROVE_TOOL}`);
    expect(argv).not.toContain("--permission-prompts");
    expect(started.mock.calls[0][0].writable).toEqual([asked]);
    release();
  });
});

describe("a request that comes while the run goes", () => {
  it("is held: the record lists it, the session waits for the person, and the events say what is asked", async () => {
    const { id, asked } = await waitingSession();
    writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "touch notes.md", description: "A step" }, at: new Date("2026-12-15T10:00:00Z") });
    await until(() => record(id)?.state === "waiting-for-person", "the hold");
    expect(record(id)?.held).toEqual([{ id: "toolu_1", tool: "Bash", input: { command: "touch notes.md", description: "A step" }, at: "2026-12-15T10:00:00.000Z", run: 1 }]);
    expect(hostLines(id)).toEqual(["The session waits for the person: it asks to use Bash: touch notes.md."]);
  });

  it("is held beside another, and the session runs again once both are answered", async () => {
    const { id, asked, answers } = await waitingSession();
    writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "touch a" } });
    writeRequest(asked, { id: "toolu_2", tool: "Write", input: { file_path: "notes.md", content: "x" } });
    await until(() => record(id)?.held?.length === 2, "two held");
    expect(record(id)?.held?.map((step) => step.id)).toEqual(["toolu_1", "toolu_2"]);
    writeAnswer(answers, "toolu_2", { decision: "refuse", words: "Not now." });
    await until(() => record(id)?.held?.length === 1, "one answered");
    expect(record(id)?.state).toBe("waiting-for-person");
    writeAnswer(answers, "toolu_1", { decision: "allow", input: { command: "touch a" } });
    await until(() => record(id)?.held === undefined, "both answered");
    expect(record(id)?.state).toBe("running");
    expect(hostLines(id).slice(2)).toEqual(["The person refused Write: notes.md. Their words: Not now.", "The person allowed Bash: touch a."]);
  });

  it("is refused by the host at once when it is too long to show, and never held", async () => {
    const { id, asked, answers } = await waitingSession();
    writeRequest(asked, { id: "toolu_long", tool: "Write", input: { file_path: "big.md", content: "x".repeat(LONGEST_SHOWN_BYTES) } });
    await until(() => readAnswer(answers, "toolu_long") !== undefined, "the refusal");
    expect(readAnswer(answers, "toolu_long")).toMatchObject({ decision: "refuse", words: TOO_LONG_TO_SHOW });
    expect(record(id)?.held).toBeUndefined();
    expect(record(id)?.state).toBe("running");
    expect(hostLines(id)).toEqual([TOO_LONG_TO_SHOW]);
  });

  it("is refused by the host at once, with its reason, when it is not of the form, and never held", async () => {
    const { id, asked, answers } = await waitingSession();
    writeFileSync(join(asked, "toolu_odd.json"), JSON.stringify({ format: 1, id: "toolu_odd", tool: "Bash" }));
    await until(() => readAnswer(answers, "toolu_odd") !== undefined, "the refusal");
    const words = notOfTheForm("it is not a request of the form the host reads");
    expect(readAnswer(answers, "toolu_odd")).toMatchObject({ decision: "refuse", words });
    expect(record(id)?.held).toBeUndefined();
    expect(hostLines(id)).toEqual([words]);
  });

  it("is dropped from the record, and said, when the run ends while it is held", async () => {
    const { id, asked, release } = await waitingSession();
    writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "touch a" } });
    await until(() => record(id)?.held?.length === 1, "the hold");
    release();
    await runs.idle();
    expect(record(id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
    expect(record(id)?.held).toBeUndefined();
    expect(hostLines(id).at(-1)).toBe("The run ended before the person answered: the request to use Bash: touch a was dropped.");
  });

  it("of an earlier run is not held again by a later one", async () => {
    const { id, asked, answers, release } = await waitingSession();
    writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "touch a" } });
    await until(() => record(id)?.held?.length === 1, "the hold");
    writeAnswer(answers, "toolu_1", { decision: "allow", input: { command: "touch a" } });
    await until(() => record(id)?.held === undefined, "the answer");
    release();
    await runs.idle();
    runs.send(id, "Again.");
    await until(() => heldPids().length === 2, "the second run");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(record(id)?.held).toBeUndefined();
    expect(record(id)?.state).toBe("running");
  });
});

describe("the person allows or refuses a held step", () => {
  const INPUT = { command: "touch notes.md", description: "A step" };

  async function heldStep(stepId = "toolu_1", tool = "Bash", input: Record<string, unknown> = INPUT): Promise<{ id: string; asked: string; answers: string }> {
    const waiting = await waitingSession();
    writeRequest(waiting.asked, { id: stepId, tool, input });
    await until(() => record(waiting.id)?.held?.some((step) => step.id === stepId) === true, "the hold");
    return waiting;
  }

  it("allows it with the input the record holds, takes it off the record and says which session waited for what", async () => {
    const { id, answers } = await heldStep();
    const result = runs.approvals.answerStep(id, "toolu_1", { decision: "allow" });
    expect(result).toMatchObject({ session: id, step: { id: "toolu_1", tool: "Bash", input: INPUT, run: 1 }, answered: { decision: "allow", input: INPUT } });
    expect(readAnswer(answers, "toolu_1")).toMatchObject({ id: "toolu_1", decision: "allow", input: INPUT });
    expect(record(id)?.held).toBeUndefined();
    expect(record(id)?.state).toBe("running");
    expect(hostLines(id).at(-1)).toBe("The person allowed Bash: touch notes.md.");
  });

  it("refuses it with words for the agent, and without", async () => {
    const { id, asked, answers } = await heldStep();
    writeRequest(asked, { id: "toolu_2", tool: "Bash", input: { command: "touch b" } });
    await until(() => record(id)?.held?.length === 2, "the second hold");
    expect(runs.approvals.answerStep(id, "toolu_1", { decision: "refuse", words: "Write the summary first." })).toMatchObject({ answered: { decision: "refuse", words: "Write the summary first." } });
    expect(runs.approvals.answerStep(id, "toolu_2", { decision: "refuse" })).toMatchObject({ answered: { decision: "refuse" } });
    expect(readAnswer(answers, "toolu_2")).not.toHaveProperty("words");
    expect(runs.approvals.answerStep(id, "toolu_1", { decision: "refuse", words: "   " })).toMatchObject({ refused: expect.stringContaining("answered already") as string });
  });

  it("keeps the first answer: a second one changes nothing and says how it was answered", async () => {
    const { id, answers } = await heldStep();
    runs.approvals.answerStep(id, "toolu_1", { decision: "refuse", words: "No." });
    const second = runs.approvals.answerStep(id, "toolu_1", { decision: "allow" });
    expect(second).toEqual({ refused: "The step toolu_1 was answered already, and the first answer counts: it was refused, with the words: No.", answeredAlready: expect.objectContaining({ decision: "refuse", words: "No." }) as unknown });
    expect(readAnswer(answers, "toolu_1")).toMatchObject({ decision: "refuse", words: "No." });
  });

  it("answers nothing for a step that was never held, a session that is not there, or a question", async () => {
    const { id, answers } = await heldStep("toolu_q", "AskUserQuestion", { questions: [{ question: "Which?", options: [{ label: "A" }], multiSelect: false }] });
    expect(runs.approvals.answerStep(id, "toolu_none", { decision: "allow" })).toEqual({ refused: `The session ${id} holds no step toolu_none: nothing was answered.` });
    expect(runs.approvals.answerStep("f".repeat(32), "toolu_q", { decision: "allow" })).toEqual({ refused: `There is no session ${"f".repeat(32)} in this host.` });
    expect(runs.approvals.answerStep(id, "toolu_q", { decision: "allow" })).toEqual({ refused: NOT_A_STEP });
    expect(runs.approvals.answerStep(id, "toolu_q", { decision: "refuse" })).toEqual({ refused: NOT_A_STEP });
    expect(readAnswer(answers, "toolu_q")).toBeUndefined();
    expect(record(id)?.held?.map((step) => step.id)).toEqual(["toolu_q"]);
  });

  it("allows with the record's input when the caller hands in another", async () => {
    const { id, answers } = await heldStep();
    const word = { decision: "allow", input: { command: "rm -rf notes" } } as StepWord;
    runs.approvals.answerStep(id, "toolu_1", word);
    expect(readAnswer(answers, "toolu_1")).toMatchObject({ decision: "allow", input: INPUT });
  });
});

describe("the person answers a question", () => {
  const FORMAT = { question: "Which format should the notes have?", header: "Format", options: [{ label: "Summary", description: "A short overview" }, { label: "Detailed", description: "The whole of it" }], multiSelect: false };
  const SECTIONS = { question: "Which sections should they hold?", header: "Sections", options: [{ label: "Introduction" }, { label: "Methods" }, { label: "Conclusion" }], multiSelect: true };

  async function heldQuestion(questions: Record<string, unknown>[] = [FORMAT, SECTIONS]): Promise<{ id: string; asked: string; answers: string }> {
    const waiting = await waitingSession();
    writeRequest(waiting.asked, { id: "toolu_q", tool: "AskUserQuestion", input: { questions } });
    await until(() => record(waiting.id)?.held?.length === 1, "the question");
    return waiting;
  }

  it("is held as a question, with each question's words, its choices with their descriptions and whether several may be picked", async () => {
    const { id } = await heldQuestion();
    expect(record(id)?.held?.[0]).toMatchObject({ id: "toolu_q", tool: "AskUserQuestion", questions: [FORMAT, SECTIONS] });
    expect(record(id)?.state).toBe("waiting-for-person");
    expect(hostLines(id)).toEqual(['The session waits for the person to answer: "Which format should the notes have?", "Which sections should they hold?".']);
  });

  it("takes one choice, several where several may be picked, in one answer for two questions at once, in the form the command line wants", async () => {
    const { id, answers } = await heldQuestion();
    const result = runs.approvals.answerQuestion(id, "toolu_q", { decision: "answer", answers: { [FORMAT.question]: { choices: ["Summary"] }, [SECTIONS.question]: { choices: ["Introduction", "Conclusion"] } } });
    const expected = { [FORMAT.question]: "Summary", [SECTIONS.question]: "Introduction, Conclusion" };
    expect(result).toMatchObject({ session: id, answered: { decision: "answer", questions: [FORMAT, SECTIONS], answers: expected } });
    expect(readAnswer(answers, "toolu_q")).toMatchObject({ decision: "answer", questions: [FORMAT, SECTIONS], answers: expected });
    expect(record(id)?.held).toBeUndefined();
    expect(record(id)?.state).toBe("running");
    expect(hostLines(id).at(-1)).toBe('The person answered: "Which format should the notes have?" with "Summary"; "Which sections should they hold?" with "Introduction, Conclusion".');
  });

  it("takes words of the person's own", async () => {
    const { id, answers } = await heldQuestion([FORMAT]);
    runs.approvals.answerQuestion(id, "toolu_q", { decision: "answer", answers: { [FORMAT.question]: { words: "A table, one row per finding." } } });
    expect(readAnswer(answers, "toolu_q")).toMatchObject({ answers: { [FORMAT.question]: "A table, one row per finding." } });
  });

  it.each([
    ["a choice the question does not have", { [FORMAT.question]: { choices: ["Brief"] }, [SECTIONS.question]: { choices: ["Methods"] } }, '"Brief" is not a choice of the question "Which format should the notes have?": nothing was answered.'],
    ["several where one may be picked", { [FORMAT.question]: { choices: ["Summary", "Detailed"] }, [SECTIONS.question]: { choices: ["Methods"] } }, 'The question "Which format should the notes have?" takes one choice, and 2 were given: nothing was answered.'],
    ["nothing for a question", { [FORMAT.question]: { choices: ["Summary"] } }, 'The question "Which sections should they hold?" has no answer: give a choice or words of your own. Nothing was answered.'],
    ["empty words and no choice", { [FORMAT.question]: { words: "  " }, [SECTIONS.question]: { choices: ["Methods"] } }, 'The question "Which format should the notes have?" has no answer: give a choice or words of your own. Nothing was answered.'],
    ["a question that was not put", { [FORMAT.question]: { choices: ["Summary"] }, [SECTIONS.question]: { choices: ["Methods"] }, "Which colour?": { words: "Blue" } }, 'The question "Which colour?" was not put: nothing was answered.'],
  ])("refuses %s in plain words and writes nothing, so the person can answer again", async (_name, given, words) => {
    const { id, answers } = await heldQuestion();
    expect(runs.approvals.answerQuestion(id, "toolu_q", { decision: "answer", answers: given })).toEqual({ refused: words });
    expect(readAnswer(answers, "toolu_q")).toBeUndefined();
    expect(record(id)?.held?.map((step) => step.id)).toEqual(["toolu_q"]);
    expect(runs.approvals.answerQuestion(id, "toolu_q", { decision: "answer", answers: { [FORMAT.question]: { choices: ["Detailed"] }, [SECTIONS.question]: { choices: ["Methods"] } } })).toHaveProperty("answered");
  });

  it("is refused with words when the person will not answer", async () => {
    const { id, answers } = await heldQuestion();
    expect(runs.approvals.answerQuestion(id, "toolu_q", { decision: "refuse", words: "Choose for yourself." })).toMatchObject({ answered: { decision: "refuse", words: "Choose for yourself." } });
    expect(readAnswer(answers, "toolu_q")).toMatchObject({ decision: "refuse", words: "Choose for yourself." });
    expect(hostLines(id).at(-1)).toBe("The person refused to answer. Their words: Choose for yourself.");
  });

  it("keeps the first answer", async () => {
    const { id, answers } = await heldQuestion([FORMAT]);
    runs.approvals.answerQuestion(id, "toolu_q", { decision: "answer", answers: { [FORMAT.question]: { choices: ["Summary"] } } });
    expect(runs.approvals.answerQuestion(id, "toolu_q", { decision: "answer", answers: { [FORMAT.question]: { choices: ["Detailed"] } } })).toMatchObject({ refused: "The step toolu_q was answered already, and the first answer counts: it was answered." });
    expect(readAnswer(answers, "toolu_q")).toMatchObject({ answers: { [FORMAT.question]: "Summary" } });
  });

  it("is not how a step is answered, and a question whose questions are not of the form is refused by the host, never held", async () => {
    const { id, asked, answers } = await heldQuestion([FORMAT]);
    writeRequest(asked, { id: "toolu_s", tool: "Bash", input: { command: "touch a" } });
    writeRequest(asked, { id: "toolu_bad", tool: "AskUserQuestion", input: { questions: [{ question: "Which?" }] } });
    await until(() => record(id)?.held?.length === 2 && readAnswer(answers, "toolu_bad") !== undefined, "the step and the refusal");
    expect(runs.approvals.answerQuestion(id, "toolu_s", { decision: "answer", answers: {} })).toEqual({ refused: NOT_A_QUESTION });
    expect(readAnswer(answers, "toolu_bad")).toMatchObject({ decision: "refuse", words: notOfTheForm(NOT_QUESTIONS_OF_THE_FORM) });
  });
});

describe("stopped while a step waits", () => {
  it("leaves nothing running and nothing held, takes another message, and refuses an answer given after the end", async () => {
    const { id, asked, answers } = await waitingSession();
    const group = Number(heldPids()[0]);
    writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "touch a" } });
    await until(() => record(id)?.state === "waiting-for-person", "the hold");
    expect(await runs.stop(id)).toEqual({ stopped: true, sentence: STOPPED_SENTENCE });
    expect(isGroupAlive(group)).toBe(false);
    expect(record(id)).toMatchObject({ state: "done", lastEnd: { how: "stopped" } });
    expect(record(id)?.held).toBeUndefined();
    expect(record(id)?.waited).toBeUndefined();
    expect(runs.approvals.answerStep(id, "toolu_1", { decision: "allow" })).toEqual({ refused: runEndedFirst("toolu_1") });
    expect(readAnswer(answers, "toolu_1")).toBeUndefined();
    runs.send(id, "Do it another way.");
    await until(() => heldPids().length === 2, "the next run");
    const second = fake.calls()[1].argv;
    expect(second[second.indexOf("--resume") + 1]).toBe(`fake-${group}`);
  });
});

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LONGEST_SHOWN_BYTES,
  QUESTION_TOOL,
  StepIdError,
  askingFoldersOf,
  isTooLongToShow,
  questionsOf,
  readAnswer,
  readRequest,
  requestNames,
  writeAnswer,
  writeRequest,
  type StepRequest,
} from "../host/asking";

let base: string;
let asked: string;
let answers: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "host-asking-"));
  ({ asked, answers } = askingFoldersOf(join(base, "session")));
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const AT = new Date("2026-12-15T10:00:00.000Z");
const QUESTIONS = [
  { question: "Which format should the notes have?", header: "Format", options: [{ label: "Summary", description: "A short overview" }, { label: "Detailed", description: "The whole of it" }], multiSelect: false },
  { question: "Which sections should they hold?", header: "Sections", options: [{ label: "Introduction" }, { label: "Conclusion" }], multiSelect: true },
];

describe("what is asked", () => {
  it("is written and read back whole: the identifier, the tool, its whole input and when", () => {
    expect(writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "touch a", description: "A step" }, at: AT })).toBe(true);
    expect(readRequest(asked, "toolu_1")).toEqual({ request: { format: 1, id: "toolu_1", tool: "Bash", input: { command: "touch a", description: "A step" }, at: AT.toISOString() } });
    expect(requestNames(asked)).toEqual(["toolu_1"]);
    expect(readdirSync(asked)).toEqual(["toolu_1.json"]);
  });

  it("is a question when the tool is the command line's own for questions, with its choices and whether several may be picked", () => {
    writeRequest(asked, { id: "toolu_2", tool: QUESTION_TOOL, input: { questions: QUESTIONS }, at: AT });
    const read = readRequest(asked, "toolu_2");
    if (read === undefined || !("request" in read)) throw new Error("not read");
    expect(questionsOf(read.request)).toEqual(QUESTIONS);
    expect(questionsOf({ ...read.request, tool: "Bash" })).toBeUndefined();
    expect(questionsOf({ ...read.request, input: { questions: [{ question: "Which?" }] } })).toBeUndefined();
  });

  it("is not written twice for the same step: the first stays", () => {
    writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "first" } });
    expect(writeRequest(asked, { id: "toolu_1", tool: "Bash", input: { command: "second" } })).toBe(false);
    expect(readRequest(asked, "toolu_1")).toMatchObject({ request: { input: { command: "first" } } });
  });

  it("is undefined while there is none", () => {
    expect(readRequest(asked, "toolu_9")).toBeUndefined();
    expect(requestNames(asked)).toEqual([]);
  });

  it.each([
    ["not JSON", "{\"format\":1,\"id\":\"toolu_3\",\"to", "it is not JSON, or not all of it"],
    ["of another form", JSON.stringify({ format: 1, id: "toolu_3", tool: "Bash" }), "it is not a request of the form the host reads"],
    ["with a field the form does not have", JSON.stringify({ format: 1, id: "toolu_3", tool: "Bash", input: {}, at: "x", shown: true }), "it is not a request of the form the host reads"],
    ["of another step than its file", JSON.stringify({ format: 1, id: "toolu_4", tool: "Bash", input: {}, at: "x" }), "it names another step than its file"],
  ])("is refused when it is %s, with its reason", (_name, text, reason) => {
    mkdirSync(asked, { recursive: true });
    writeFileSync(join(asked, "toolu_3.json"), text);
    expect(readRequest(asked, "toolu_3")).toEqual({ refused: reason });
  });

  it("is never read while it is half written: a file being written is not among the requests", () => {
    mkdirSync(asked, { recursive: true });
    writeFileSync(join(asked, "toolu_5.json.123.abcd.next"), "{\"format\":1,");
    expect(requestNames(asked)).toEqual([]);
    expect(readRequest(asked, "toolu_5")).toBeUndefined();
  });

  it("says when it is longer than a page shows", () => {
    expect(isTooLongToShow({ tool: "Write", input: { file_path: "a", content: "x".repeat(LONGEST_SHOWN_BYTES) } })).toBe(true);
    expect(isTooLongToShow({ tool: "Write", input: { file_path: "a", content: "x".repeat(LONGEST_SHOWN_BYTES - 100) } })).toBe(false);
  });
});

describe("what is answered", () => {
  const request: StepRequest = { format: 1, id: "toolu_1", tool: "Bash", input: { command: "touch a" }, at: AT.toISOString() };

  it("is written and read back in each form: allowed with the input, refused with words and without, and a question's answers", () => {
    expect(writeAnswer(answers, "toolu_1", { decision: "allow", input: request.input }, AT)).toEqual({ written: { format: 1, id: "toolu_1", at: AT.toISOString(), decision: "allow", input: { command: "touch a" } } });
    writeAnswer(answers, "toolu_2", { decision: "refuse", words: "Not this file." }, AT);
    writeAnswer(answers, "toolu_3", { decision: "refuse" }, AT);
    writeAnswer(answers, "toolu_4", { decision: "answer", questions: QUESTIONS, answers: { "Which format should the notes have?": "Summary", "Which sections should they hold?": "Introduction, Conclusion" } }, AT);
    expect(readAnswer(answers, "toolu_1")).toMatchObject({ decision: "allow", input: { command: "touch a" } });
    expect(readAnswer(answers, "toolu_2")).toMatchObject({ decision: "refuse", words: "Not this file." });
    expect(readAnswer(answers, "toolu_3")).toEqual({ format: 1, id: "toolu_3", at: AT.toISOString(), decision: "refuse" });
    expect(readAnswer(answers, "toolu_4")).toMatchObject({ decision: "answer", questions: QUESTIONS, answers: { "Which sections should they hold?": "Introduction, Conclusion" } });
  });

  it("is written once: a second writer is told it was answered already, and by which answer", () => {
    writeAnswer(answers, "toolu_1", { decision: "refuse", words: "No." }, AT);
    expect(writeAnswer(answers, "toolu_1", { decision: "allow", input: request.input })).toEqual({ answeredAlready: { format: 1, id: "toolu_1", at: AT.toISOString(), decision: "refuse", words: "No." } });
    expect(readAnswer(answers, "toolu_1")).toMatchObject({ decision: "refuse" });
    expect(readdirSync(answers)).toEqual(["toolu_1.json"]);
  });

  it("is undefined while there is none, while it is half written and when it is not of the form", () => {
    expect(readAnswer(answers, "toolu_1")).toBeUndefined();
    mkdirSync(answers, { recursive: true });
    writeFileSync(join(answers, "toolu_1.json.1.ffff.next"), "{\"format\":1,\"id\":\"toolu_1\",\"de");
    expect(readAnswer(answers, "toolu_1")).toBeUndefined();
    writeFileSync(join(answers, "toolu_2.json"), "{\"format\":1,\"id\":\"toolu_2\",\"de");
    expect(readAnswer(answers, "toolu_2")).toBeUndefined();
    writeFileSync(join(answers, "toolu_3.json"), JSON.stringify({ format: 1, id: "toolu_3", at: "x", decision: "allow always" }));
    expect(readAnswer(answers, "toolu_3")).toBeUndefined();
    writeFileSync(join(answers, "toolu_4.json"), JSON.stringify({ format: 1, id: "toolu_5", at: "x", decision: "refuse" }));
    expect(readAnswer(answers, "toolu_4")).toBeUndefined();
  });
});

describe("an identifier that would leave the folder", () => {
  const unsafe = ["../toolu_1", "a/b", "..", ".", "", "toolu 1", "a\0b", "x".repeat(129), "/etc/passwd"];

  it.each(unsafe)("is refused when read and when written: %p", (id) => {
    expect(readRequest(asked, id)).toEqual({ refused: `its identifier ${JSON.stringify(id)} cannot name a file` });
    expect(readAnswer(answers, id)).toBeUndefined();
    expect(() => writeRequest(asked, { id, tool: "Bash", input: {} })).toThrow(StepIdError);
    expect(() => writeAnswer(answers, id, { decision: "refuse" })).toThrow(StepIdError);
    expect(existsSync(join(base, "toolu_1.json"))).toBe(false);
    expect(existsSync(join(base, "session", "toolu_1.json"))).toBe(false);
  });
});

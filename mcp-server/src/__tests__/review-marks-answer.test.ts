jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent", domain: "it", projectsDir: "/nonexistent/projects", codebasesDir: "/nonexistent/codebases" } }));

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedOf, readMarksAnswer } from "../review/answer";
import { marksAnswer, planText } from "./helpers/review-marks-fixture";

let repository: string;
beforeAll(() => {
  repository = realpathSync(mkdtempSync(join(tmpdir(), "review-marks-answer-")));
  mkdirSync(join(repository, "src"));
  writeFileSync(join(repository, "src", "a.js"), "x\n");
});
afterAll(() => rmSync(repository, { recursive: true, force: true }));

const ASKED = [{ id: "FR-001", text: "the value" }, { id: "done-1", text: "it is seen" }];
const whole = (extra: Record<string, unknown> = {}) => marksAnswer(["FR-001", "done-1"], extra) as any;
const read = (answer: unknown) => readMarksAnswer(typeof answer === "string" ? answer : JSON.stringify(answer), repository, ASKED);
const finding = (extra: Record<string, unknown> = {}) => ({ part: 2, weight: "must-close", kind: "defect", certainty: "shown", file: "src/a.js", line: 1, wrong: "it breaks", case: "an empty list", ...extra });
const marks = (extra: Record<string, unknown>) => {
  const answer = read(whole(extra));
  if (answer.outcome !== "read") throw new Error("unread");
  return answer.judged.parts.map((part) => [part.part, part.given, part.mark]);
};

describe("reading an answer with marks", () => {
  it("reads a whole answer, with its findings, parts, requirements and risk", () => {
    const answer = read(`Here it is {not json}:\n\`\`\`json\n${JSON.stringify(whole({ findings: [finding({ weight: "small" })] }))}\n\`\`\``);
    expect(answer).toMatchObject({ outcome: "read", findings: [{ part: 2, weight: "small", placed: true }], judged: { risk: { level: "low" }, title: "A value changed" } });
  });

  const without = (field: string) => {
    const answer = whole();
    delete answer[field];
    return answer;
  };
  it.each([
    ["a part left out", () => whole({ parts: whole().parts.slice(1) })],
    ["a part twice in place of another", () => whole({ parts: [...whole().parts.slice(1), whole().parts[1]] })],
    ["a mark the brief does not know", () => whole({ parts: [{ part: 1, mark: "excellent", evidence: [] }, ...whole().parts.slice(1)] })],
    ["a part that does not apply with no reason", () => whole({ parts: [{ part: 1, mark: "does-not-apply", evidence: [] }, ...whole().parts.slice(1)] })],
    ["a requirement passed over", () => whole({ requirements: [{ id: "done-1", met: true, evidence: [] }] })],
    ["a finding with no part", () => whole({ findings: [finding({ part: undefined })] })],
    ["a finding with no weight", () => whole({ findings: [finding({ weight: undefined })] })],
    ["a finding in no shape", () => whole({ findings: [finding({ line: "3" })] })],
    ["evidence in no shape", () => whole({ parts: [{ part: 1, mark: "good", evidence: [{ saw: "it" }] }, ...whole().parts.slice(1)] })],
    ["no risk", () => without("risk")],
    ["a risk neither low nor high", () => whole({ risk: { ...whole().risk, level: "medium" } })],
    ["a thing asked by name left unanswered", () => whole({ risk: { ...whole().risk, asked: { ...whole().risk.asked, dataLoss: undefined } } })],
    ["no title", () => without("title")],
    ["no word on what changed", () => without("changed")],
    ["no word on what could go wrong", () => without("couldGoWrong")],
    ["no word on what it is unsure of", () => without("unsure")],
    ["no things to try", () => without("tries")],
    ["two answers", () => `${JSON.stringify(whole())}\n${JSON.stringify(whole())}`],
    ["findings alone", () => ({ findings: [] })],
  ])("holds an answer unread with %s", (_name, make) => {
    const answer = make();
    const text = typeof answer === "string" ? answer : JSON.stringify(answer);
    expect(read(text)).toEqual({ outcome: "unread", findings: [], answer: text });
  });

  it("keeps the first three of the things to try", () => {
    const answer = read(whole({ tries: ["1", "2", "3", "4"] }));
    expect(answer.outcome === "read" && answer.judged.tries).toEqual(["1", "2", "3"]);
  });

  it.each(["proven", "shown"])("lowers a part that has a %s finding to be closed, whatever the reviewer wrote", (certainty) => {
    const extra = certainty === "proven" ? { ran: "npx jest", output: "1 failed" } : {};
    expect(marks({ findings: [finding({ certainty, ...extra })] })[1]).toEqual([2, "good", "must-close"]);
  });

  it("takes a part marked to be closed with no such finding for not judged", () => {
    const parts = whole().parts.map((part: any) => ({ ...part, mark: "must-close" }));
    const findings = [finding({ part: 1, certainty: "suspected" }), finding({ part: 2, weight: "small" }), finding({ part: 3 })];
    expect(marks({ parts, findings }).map(([part, , mark]) => [part, mark])).toEqual([[1, "not-judged"], [2, "not-judged"], [3, "must-close"], [4, "not-judged"], [5, "not-judged"]]);
  });
});

describe("what part 1 is answered for", () => {
  const spec = "# s\n\n### FR-001: the first\ntext\n\n### FR-002: the second\n";

  it("is each requirement the plan names and each entry of the Done When", () => {
    const plan = `${planText({ doneWhen: ["true", "true"] })}  implements: [FR-002]\n`;
    expect(askedOf(plan, spec)).toEqual([{ id: "FR-002", text: "the second" }, { id: "done-1", text: "outcome 0" }, { id: "done-2", text: "outcome 1" }]);
  });

  it("is each requirement of the spec where there is no plan", () => {
    expect(askedOf(null, spec)).toEqual([{ id: "FR-001", text: "the first" }, { id: "FR-002", text: "the second" }]);
  });
});

describe("an answer beside another one", () => {
  it.each([
    ["a second one cut off before the whole one", '{"findings": [{"part": 1'],
    ["a list of parts cut off", '{ "parts" : [{"part": 1, "mark": "must-close"'],
  ])("is unread with %s", (_name, broken) => {
    const quoted = JSON.stringify(whole());
    expect(read(`${broken}\n\nIn the change stands:\n${quoted}`).outcome).toBe("unread");
    expect(read(`${quoted}\n\n${broken}`).outcome).toBe("unread");
  });

  it("is read where the words around it only speak of the findings and the parts", () => {
    expect(read(`My "findings" and the "parts" follow, {as asked}:\n\`\`\`json\n${JSON.stringify(whole())}\n\`\`\``).outcome).toBe("read");
  });
});

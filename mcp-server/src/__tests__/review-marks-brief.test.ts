let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: `${TEST_ROOT}/domains/it/projects`, codebasesDir: `${TEST_ROOT}/codebases`, heavyJobsDir: `${TEST_ROOT}/heavy-jobs` };
  },
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildReviewRequest, readBrief, readMarksBrief } from "../review/brief";
import { Install } from "./helpers/review-marks-fixture";

const engineDir = join(__dirname, "..", "..", "..");
const brief = readMarksBrief(engineDir);

describe("the second half of the brief", () => {
  it("adds its text after the brief of today, which stays as it is", () => {
    expect(brief.startsWith(readBrief(engineDir))).toBe(true);
    expect(brief).toMatch(/Look for faults first/);
    expect(brief).toMatch(/nothing else of the project/);
  });

  it("names the five parts", () => {
    for (const part of [/1\. It does what was asked/, /2\. What worked before still works/, /3\. The proofs would notice if it broke/, /4\. It is safe: access, secrets, personal data, data that could be lost/, /5\. It stays within what was asked and fits the code around it/]) expect(brief).toMatch(part);
  });

  it("says what each mark means", () => {
    expect(brief).toMatch(/`good`: you looked and found nothing that matters/);
    expect(brief).toMatch(/`small-gaps`: there are small gaps, and the work can go on/);
    expect(brief).toMatch(/`must-close`: something must be closed\. Name it in a finding of this part/);
    expect(brief).toMatch(/`not-judged`: you could not tell/);
    expect(brief).toMatch(/`does-not-apply`: the part says nothing about this change\. Say why/);
  });

  it("says what the evidence is, how the trial goes and what the risk asks", () => {
    expect(brief).toMatch(/A command you ran: the command as you gave it, whether it failed, and the lines that came back/);
    expect(brief).toMatch(/A file and a line you read/);
    expect(brief).toMatch(/break the changed behaviour in your copy: run a test that passes, change the file[^.]*, run the same command again and see it fail/);
    for (const name of ["signInAccess", "keysSecrets", "personalData", "changedDefault", "dataLoss", "irreversible"]) expect(brief).toContain(`\`${name}\``);
  });

  it("says how earlier findings are settled and asks no test for a rare case that nothing names", () => {
    expect(brief).toMatch(/settle each: `gone`, with evidence, or `still-there`/);
    expect(brief).toMatch(/Do not ask for a test of a rare case unless you name what would break without anyone seeing it/);
  });

  it("lists what part 1 is answered for in the request", () => {
    const request = buildReviewRequest({ brief, changeFile: "/given/change.diff", documents: [], cliPath: "/c.js", workingFolder: "/copy", asked: [{ id: "FR-001", text: "the value" }, { id: "done-1", text: "it is seen" }] });
    expect(request).toContain("- FR-001: the value\n- done-1: it is seen");
  });
});

describe("a review with marks", () => {
  let install: Install;
  beforeEach(() => {
    install = new Install("review-marks-brief");
    TEST_ROOT = install.root;
    install.make();
  });
  afterEach(() => install.remove());

  it("starts its session without the install, with copies of the documents, and keeps the brief's fingerprint and the marks", async () => {
    let documents: string[] = [];
    let texts: string[] = [];
    const answer = install.answer;
    install.answer = (request) => {
      const argv = request.argv({});
      documents = [...argv[argv.indexOf("-p") + 1].matchAll(/^- (\/.*\.md)$/gm)].map((match) => match[1]);
      texts = documents.map((path) => readFileSync(path, "utf-8"));
      return answer(request);
    };
    await install.review();
    const [request] = install.requests;
    expect(request.withoutInstall).toBe(true);
    expect(documents.map((path) => path.startsWith(install.copies))).toEqual([true, true]);
    expect(texts[0]).toBe("# feature\n");
    expect(request.readable).toEqual(expect.arrayContaining([join(engineDir, "mcp-server", "node_modules")]));
    expect(request.readable?.every((path) => path !== install.root && path !== install.repository && path !== install.projectDir)).toBe(true);
    const [record] = install.records();
    expect(record).toMatchObject({ brief: expect.stringMatching(/^[0-9a-f]{12}$/), asked: [{ id: "done-1", text: "outcome 0" }], status: "read", judged: { title: "A value changed", parts: [{ part: 1, given: "good", mark: "good" }, {}, {}, {}, {}] } });
  });

  it("leaves the findings-only review the view and the brief it has", async () => {
    const { marks: _marks, ...input } = install.input();
    install.answer = () => ({ stdout: "", stderr: "", exitCode: 0, timedOut: false, interrupted: false, signInFound: "proven", sandbox: "sandboxed" });
    await install.review(input);
    const [request] = install.requests;
    expect(request.withoutInstall).toBeUndefined();
    expect(request.readable).toBeUndefined();
    const argv = request.argv({});
    expect(argv[argv.indexOf("-p") + 1]).not.toContain("This review has marks");
  });
});

it("tells the reviewer to run a command by itself, since a line that goes on has no exit of its own", () => {
  const brief = readFileSync(join(__dirname, "..", "..", "..", "domains", "it", "review", "brief-marks.md"), "utf-8");
  expect(brief).toContain("Run each command by itself");
  expect(brief).toContain("`cat` or `tail -n 20`");
  expect(brief).not.toContain("`head`");
  expect(brief).toContain("good or small gaps");
});

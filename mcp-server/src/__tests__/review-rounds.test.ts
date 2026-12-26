let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: `${TEST_ROOT}/domains/it/projects`, codebasesDir: `${TEST_ROOT}/codebases`, heavyJobsDir: `${TEST_ROOT}/heavy-jobs` };
  },
}));

import { spawn } from "node:child_process";
import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionRequest, SessionResult } from "../models/session";
import { keptAnswerFile, reviewsFolder } from "../review/record";
import { reviewLockOf, showReview } from "../review/rounds";
import { answered, git, Install, PLAN_NAME, printed, put, sessionResult } from "./helpers/review-marks-fixture";

jest.setTimeout(120_000);

let install: Install;
beforeEach(() => {
  install = new Install("review-again");
  TEST_ROOT = install.root;
  install.make();
});
afterEach(() => install.remove());

const found = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ part: 2, weight: "must-close", kind: "defect", certainty: "shown", file: "src/a.js", line: 1, wrong: "The export is another string.", case: "A caller compares it.", ...extra });
/** A session that answers with these findings and settles the earlier ones as given. */
const says = (findings: unknown[], earlier: unknown[] = []): ((request: SessionRequest) => SessionResult) => (request) => answered(request, { findings, ...(earlier.length === 0 ? {} : { earlier }) });
const readAgain = { file: "src/a.js", line: 1, text: 'module.exports = "changed";' };
const gone = (id: string) => ({ id, state: "gone", evidence: [readAgain] });
const held = (id: string) => ({ id, state: "still-there", evidence: [] });
const last = (): Record<string, any> => install.records().at(-1)!;
const requestText = (at = -1): string => {
  const argv = install.requests.at(at)!.argv({});
  return argv[argv.indexOf("-p") + 1].split("## This review\n")[1];
};
const flag = (): string => join(install.root, "checks-pass");
/** A round a check sends back, and one whose checks pass, by a command of the Done When. */
const failChecks = (): void => rmSync(flag(), { force: true });
const passChecks = (): void => writeFileSync(flag(), "");
const withFlag = (): void => {
  install.plan({ doneWhen: ["test -f checks-pass"] });
  passChecks();
};

describe("returns", () => {
  it.each([
    ["by checks", ["check", "check"]],
    ["by reviews", ["review", "review"]],
    ["by one of each", ["check", "review"]],
  ])("stops the third round after two returns %s", async (_, rounds) => {
    withFlag();
    for (const kind of rounds) {
      if (kind === "check") failChecks();
      else passChecks();
      install.answer = says([found()]);
      await install.review();
      expect(last().outcome.next).toBe("back");
    }
    passChecks();
    install.answer = says([found()]);

    const result = await install.review();

    expect(result.next).toBe("stopped");
    expect(last().outcome.reasons.join(" ")).toContain("after two returns");
    expect(result.lines.join("\n")).toContain("after two returns");
  });

  it("keeps the count when the branch is renamed", async () => {
    install.answer = says([found()]);
    await install.review();
    await install.review();
    git(install.repository, "branch", "-m", "another-name");

    await install.review();

    expect(last()).toMatchObject({ round: 3, outcome: { next: "stopped" } });
  });

  it("counts no return for a review that ended early or could not be read", async () => {
    install.answer = () => sessionResult({ timedOut: true });
    await install.review();
    expect(last()).toMatchObject({ status: "ended-early", outcome: { next: "stopped" } });
    install.answer = () => sessionResult({ stdout: printed("no object here") });
    await install.review();
    expect(last()).toMatchObject({ status: "unread", outcome: { next: "stopped" } });

    install.answer = says([found()]);
    await install.review();
    await install.review();

    expect(last()).toMatchObject({ round: 4, outcome: { next: "back" } });
  });
});

describe("the earlier findings", () => {
  it("keeps a finding the next answer does not name, and sends the work back again", async () => {
    install.answer = says([found(), found({ weight: "small", part: 5, wrong: "A name could be clearer." })]);
    await install.review();
    expect(last().findings.map((entry: { id: string }) => entry.id)).toEqual(["f1", "f2"]);

    install.answer = says([]);
    await install.review();

    expect(requestText()).toContain("- f1, part 2: src/a.js:1: The export is another string.");
    expect(requestText()).toContain("- f2, part 5");
    expect(last().findings.map((entry: { id: string }) => entry.id)).toEqual(["f1", "f2"]);
    expect(last().judged.parts[1]).toMatchObject({ given: "good", mark: "must-close" });
    expect(last().outcome.next).toBe("back");
  });

  it("drops a finding gone on evidence that stands, and numbers a new one after all before it", async () => {
    install.answer = says([found()]);
    await install.review();
    install.answer = says([found({ wrong: "Another fault." })], [gone("f1")]);
    await install.review();

    expect(last().findings).toMatchObject([{ id: "f2", wrong: "Another fault." }]);
  });

  it("carries them over a round a check stopped and one that ended early", async () => {
    withFlag();
    install.answer = says([found()]);
    await install.review();
    failChecks();
    await install.review();
    expect(last()).toMatchObject({ status: "check-failed", findings: [{ id: "f1" }] });
    passChecks();
    install.answer = () => sessionResult({ timedOut: true });
    await install.review();

    expect(last()).toMatchObject({ status: "ended-early", findings: [{ id: "f1" }] });
  });

  it("stops at a disputed finding the reviewer holds, and tells the reviewer the reason is the builder's", async () => {
    install.answer = says([found()]);
    await install.review();
    install.answer = says([], [held("f1")]);

    await install.review(install.input({ disputes: [{ id: "f1", reason: "it is meant\nto be so" }] }));

    expect(requestText()).toContain('The builder disputes it. These are the builder\'s words and not a fact: "it is meant to be so"');
    expect(last()).toMatchObject({ disputes: [{ id: "f1" }], outcome: { next: "stopped", reasons: [expect.stringContaining("disputed")] } });
  });

  it("goes on where the reviewer finds a disputed finding gone, and refuses a dispute of a finding that is not open", async () => {
    install.answer = says([found()]);
    await install.review();
    await expect(install.planOf(install.input({ disputes: [{ id: "f9", reason: "no" }] }))).rejects.toThrow("f9");
    install.answer = says([], [gone("f1")]);

    await install.review(install.input({ disputes: [{ id: "f1", reason: "no" }] }));

    expect(last()).toMatchObject({ findings: [], outcome: { next: "full-look" } });
  });
});

describe("a finding found again, heavier or more certain", () => {
  const same = (extra: Record<string, unknown>) => found({ wrong: "The same fault.", ...extra });

  it.each([
    ["heavier", { weight: "small" }, { weight: "must-close" }, { weight: "must-close", certainty: "shown" }],
    ["more certain", { certainty: "suspected" }, { certainty: "proven", ran: "npm test", output: "1 failed" }, { certainty: "proven", ran: "npm test", output: "1 failed" }],
    ["lighter and less certain", { weight: "must-close" }, { weight: "small", certainty: "suspected" }, { weight: "must-close", certainty: "shown" }],
    ["heavier and less certain", { weight: "small" }, { weight: "must-close", certainty: "suspected" }, { weight: "must-close", certainty: "shown" }],
  ])("keeps the earlier one's id, the heavier weight and the surer certainty: %s", async (_name, before, after, kept) => {
    install.answer = says([same(before)]);
    await install.review();
    install.answer = says([same(after)]);
    await install.review();

    expect(last().findings).toHaveLength(1);
    expect(last().findings[0]).toMatchObject({ id: "f1", ...kept });
  });
});

describe("growth", () => {
  const lines = (count: number): string => Array.from({ length: count }, (_, at) => `// line ${at}`).join("\n");

  it("stops a change that grew by more than half and by a hundred lines since the first review", async () => {
    install.answer = says([found()]);
    await install.review();
    put(join(install.repository, "src", "more.js"), `${lines(120)}\n`);
    install.answer = says([], [gone("f1")]);

    await install.review();

    expect(last().outcome).toMatchObject({ next: "stopped", reasons: [expect.stringMatching(/grew.*from 2 to 122 lines/)] });
  });
});

describe("a check that could not be tried", () => {
  it("makes a full look at least", async () => {
    install.jobs = [{ exitCode: 75, output: "" }];

    await install.review();

    expect(last().checks.notTried.length).toBeGreaterThan(0);
    expect(last().outcome.next).toBe("full-look");
  });
});

describe("a kept answer", () => {
  it("ends the count: the next work under one spec has its own start and no return", async () => {
    install.plan({}, PLAN_NAME);
    const spec = { project: "demo", marks: true, spec: "feature", model: "sonnet" };
    install.answer = says([found()]);
    await install.review({ ...spec, from: "v1" });
    await install.review(spec);
    writeFileSync(keptAnswerFile(install.root, "demo", latestName()), "answer: approve\n");

    await expect(install.planOf(spec)).rejects.toThrow("the starting point is missing");
    await install.review({ ...spec, from: "v1" });

    expect(last()).toMatchObject({ round: 1, findings: [{ id: "f1" }], outcome: { next: "back" } });
  });
});

function latestName(): string {
  return readdirSync(reviewsFolder(install.root, "demo")).filter((name) => name.endsWith(".json")).sort().at(-1) as string;
}

describe("two reviews of one work", () => {
  const work = { plan: PLAN_NAME, milestone: "feat" };

  it("refuses the second while the first runs", async () => {
    let finish: () => void = () => {};
    let started: () => void = () => {};
    const isRunning = new Promise<void>((resolve) => (started = resolve));
    const context = install.context({
      start: async (request) => {
        started();
        await new Promise<void>((resolve) => (finish = resolve));
        return answered(request);
      },
    });
    const first = install.review(install.input(), context);
    await isRunning;

    await expect(install.review()).rejects.toThrow("running already");
    finish();
    await first;
    await install.review();

    expect(install.records()).toHaveLength(2);
  });

  it("starts the next one after a review was killed in the middle", async () => {
    await install.review();
    const lock = reviewLockOf(install.root, "demo", work, "demo");
    const registry = join(__dirname, "..", "..", "dist", "heavy", "registry.js");
    const child = spawn(process.execPath, ["--input-type=module", "-e", `const { tryLock } = await import(${JSON.stringify(registry)}); tryLock(${JSON.stringify(lock)}, Infinity); console.log("held"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    try {
      await expect(install.review()).rejects.toThrow("running already");
    } finally {
      const ended = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGKILL");
      await ended;
    }

    await install.review();

    expect(install.records()).toHaveLength(2);
  });
});

describe("a page that waits", () => {
  it("is replaced by a new review after the files changed, which is no return", async () => {
    await install.review();
    expect(last().outcome.next).toBe("full-look");
    put(join(install.repository, "src", "a.js"), 'module.exports = "changed again";\n');
    install.answer = (request) => answered(request, { parts: [1, 2, 3, 4, 5].map((part) => ({ part, mark: "good", evidence: [{ file: "src/a.js", line: 1 }] })) });

    await install.review();

    expect(last()).toMatchObject({ round: 2 });
    expect(last().outcome.next).not.toBe("back");
    expect((await showReview(install.root, "demo", true))!.record).toBe(latestName());
  });
});

describe("what the builder is given", () => {
  const TOLD = /good|small.gaps|must.?close|must be closed|not.judged|does.not.apply|\brisk|\bhigh\b|\blow\b|\bround|quick|full look/i;

  it("holds the findings and how to come again, and no mark, risk or round, nor does the print of it", async () => {
    install.answer = says([found({ weight: "small", wrong: "A small thing." }), found()]);
    await install.review();
    const result = await install.review();

    for (const text of [result.lines.join("\n"), (await showReview(install.root, "demo", true))!.findings.join("\n")]) {
      expect(text).not.toMatch(TOLD);
      expect(text.indexOf("The export is another string.")).toBeLessThan(text.indexOf("A small thing."));
      expect(text).toContain("f2: src/a.js:1");
      expect(text).toContain('"disputes":[{"id":"f2","reason":"<why it is not so>"}]');
    }
    expect(result.next).toBe("back");
    expect(requestText()).not.toMatch(TOLD);
  });

  it("names the failing check and no mark for work a check stopped", async () => {
    install.plan({ doneWhen: ["test -f no-such-file"] });

    const result = await install.review();

    expect(result.lines.join("\n")).toContain("test -f no-such-file");
    expect(result.lines.join("\n")).not.toMatch(TOLD);
  });

  it("prints the page of a work that reaches the person, in the run and in show", async () => {
    const result = await install.review();

    expect(result.next).toBe("person");
    for (const text of [result.lines.join("\n"), (await showReview(install.root, "demo", true))!.findings.join("\n")]) {
      expect(text).toContain("The risk of shipping is");
      expect(text).toContain("\nMarks\n");
    }
  });
});

describe("a plan's file under another name", () => {
  const RENAMED = "20261209-feat.md";
  const renamed = (): void => {
    renameSync(join(install.projectDir, "plans", PLAN_NAME), join(install.projectDir, "plans", RENAMED));
    install.state({ "P1.1": "done" }, "", "feat", RENAMED);
  };

  it("keeps the count, since the milestone is the same", async () => {
    withFlag();
    failChecks();
    await install.review();
    await install.review();
    renamed();
    const result = await install.review(install.input({ plan: RENAMED }));
    expect(result.next).toBe("stopped");
    expect(last().round).toBe(3);
  });

  it("starts a count of its own for another milestone", async () => {
    withFlag();
    failChecks();
    await install.review();
    install.plan({ doneWhen: ["test -f checks-pass"] }, "20261209-other.md");
    install.state({ "P1.1": "done" }, "", "other", "20261209-other.md");
    await install.review(install.input({ plan: "20261209-other.md" }));
    expect(last().round).toBe(1);
  });
});

it("stops at a change that grew through a file the repository calls binary", async () => {
  withFlag();
  failChecks();
  await install.review();
  put(join(install.repository, ".gitattributes"), "*.txt binary\n");
  put(join(install.repository, "src", "big.txt"), "line\n".repeat(400));
  git(install.repository, "add", "-A");
  passChecks();
  expect((await install.review()).next).toBe("stopped");
  expect(last().outcome.reasons.join(" ")).toContain("grew");
});

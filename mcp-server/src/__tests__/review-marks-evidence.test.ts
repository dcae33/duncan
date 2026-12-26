let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: `${TEST_ROOT}/domains/it/projects`, codebasesDir: `${TEST_ROOT}/codebases`, heavyJobsDir: `${TEST_ROOT}/heavy-jobs` };
  },
}));

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heavyRunLine } from "../review/brief";
import { checkEvidence, restsOn } from "../review/evidence";
import type { Evidence, Judged, MarkedFinding } from "../review/record";
import { readState } from "../tests-for/change";
import { git, Install, marksAnswer, printed, sessionResult } from "./helpers/review-marks-fixture";

const events = readFileSync(join(__dirname, "data", "review-events-1.jsonl"), "utf-8");

const COPY = "/var/tmp/duncan-review-x";
const CLI = "/engine/mcp-server/dist/cli.js";
const TEST = "npx jest src/__tests__/a.test.js";
const heavyLine = (command: string[]) => `node '${CLI}' heavy-run '${JSON.stringify({ command, cwd: COPY })}'`;

let repository: string;
let copy: string;
let state: Record<string, string>;

beforeAll(async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-marks-evidence-")));
  repository = join(root, "repository");
  copy = join(root, "copy");
  for (const folder of [repository, copy]) mkdirSync(join(folder, "src"), { recursive: true });
  git(repository, "init", "-q", "-b", "main");
  writeFileSync(join(repository, "src", "a.js"), 'module.exports  =  "changed";\nsecond\n');
  writeFileSync(join(root, "outside.txt"), "outside\n");
  symlinkSync(join(root, "outside.txt"), join(repository, "src", "link.js"));
  state = await readState(repository);
  // The copy as a session leaves it: a file it broke and one it wrote.
  writeFileSync(join(copy, "src", "a.js"), "broken by the reviewer\n");
  writeFileSync(join(copy, "proof.test.js"), "x\n");
});
afterAll(() => rmSync(join(repository, ".."), { recursive: true, force: true }));

const ran = (command: string, lines: string, failed = false): Evidence => ({ ran: command, failed, lines });
const at = (file: string, line: number, text?: string): Evidence => ({ file, line, ...(text === undefined ? {} : { text }) });
const TRIAL = { file: "src/a.js", broke: "the value", command: TEST };

const finding = (extra: Partial<MarkedFinding> = {}): MarkedFinding => ({ kind: "defect", certainty: "shown", file: "src/a.js", line: 1, wrong: "w", case: "c", placed: true, part: 2, weight: "must-close", ...extra });

async function check(judged: Partial<Judged>, findings: MarkedFinding[] = [], taken = events): Promise<Judged> {
  const base = marksAnswer([]) as unknown as Judged;
  const parts = base.parts.map((part) => ({ ...part, given: part.mark, evidence: [at("src/a.js", 2, "second")] }));
  return checkEvidence({ judged: { ...base, parts, earlier: [], trial: TRIAL, ...judged }, findings, events: taken, folder: COPY, copy, state, repository, cliPath: CLI });
}

/** Part 2 resting on one piece: what stands of the piece and of the mark. */
async function onPart(evidence: Evidence, part = 2): Promise<{ mark: string; struck: string | undefined }> {
  const parts = [1, 2, 3, 4, 5].map((number) => ({ part: number, given: "good" as const, mark: "good" as const, evidence: number === part ? [evidence] : [at("src/a.js", 2)] }));
  const checked = (await check({ parts })).parts[part - 1];
  return { mark: checked.mark, struck: (checked.evidence[0] as { struck?: string }).struck };
}

describe("evidence that is not there is struck out", () => {
  it.each([
    ["a command never run", ran("npx tsc", "no errors")],
    ["a command in the text of another command's output", ran("npx eslint src", "all clean here")],
    ["a command the guard denied, which did not run", ran("npx jest", "a bare heavy job is denied", true)],
    ["a command that could not start", ran("node slow.js", "heavy-run: could not start", true)],
    ["a line that did not come back", ran(TEST, "Tests:       2 passed, 2 total")],
    ["a part of a line", ran(TEST, "1 passed")],
    ["a failure told as a pass", ran("node broken.js", "it broke")],
    ["a pass told as a failure", ran("node long.js", "line 1 of the long output", true)],
    ["no line of an output that had some", ran(TEST, "  ")],
    ["a line cut away from a long output", ran("node long.js", "line 45 of the long output")],
    ["a line cut in the middle", ran("node long.js", "line 40 of the lo")],
    ["a line past the end of a file", at("src/a.js", 3)],
    ["a line that says something else", at("src/a.js", 2, "third")],
    ["line zero", at("src/a.js", 0)],
    ["a file the reviewer wrote itself", at("proof.test.js", 1, "x")],
    ["a line as the reviewer left it", at("src/a.js", 1, "broken by the reviewer")],
    ["a file outside", at("../outside.txt", 1)],
    ["a link", at("src/link.js", 1)],
  ])("%s", async (_name, evidence) => {
    expect(await onPart(evidence)).toEqual({ mark: "not-judged", struck: expect.any(String) });
  });
});

describe("true evidence stands", () => {
  it.each([
    ["a command run once, its lines without their colours and blanks", ran(heavyLine(["npx", "jest", "src/__tests__/a.test.js"]), "PASS src/__tests__/a.test.js\n✓ gives the value (2 ms)\nTests: 1 passed, 1 total")],
    ["one named as it is known, held inside the whole heavy-job line", ran(TEST, "Tests:       1 failed, 1 total", true)],
    ["the first run of a command run twice", ran("node probe.js", "first answer")],
    ["the second run of it", ran("node probe.js", "second answer")],
    ["one in the line the request gives, filled in", ran(heavyRunLine(CLI, COPY).replace('["<program>","<argument>"]', JSON.stringify(["npx", "jest", "src/__tests__/a.test.js"])), "Tests: 1 passed, 1 total")],
    ["one that failed, told so", ran("node broken.js", "it broke", true)],
    ["one whose output was long", ran("node long.js", "line 12 of the long output")],
    ["a line of a file, as the session began", at("src/a.js", 1, 'module.exports = "changed";')],
    ["a file named from the copy's full path", at(`${COPY}/src/a.js`, 2)],
  ])("%s", async (_name, evidence) => {
    expect(await onPart(evidence)).toEqual({ mark: "good", struck: undefined });
  });
});

const shellStep = (id: string, run: string, content: string, isError = false): string[] =>
  [{ message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: run } }] } }, { message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] } }].map((event) => JSON.stringify(event));

describe("a line that goes on after its command", () => {
  const summary = (exit: number) => `heavy-run summary: test ran, exit ${exit} in 1s\n  run: exit ${exit}, 0s\n  tests: ${1 - exit} passed, ${exit} failed, 1 total`;
  const line = heavyLine(["npx", "jest", "src/__tests__/a.test.js"]);
  const struckFor = async (ranAs: string, stepCommand: string, content: string, failed: boolean): Promise<string | undefined> => {
    const parts = (marksAnswer([]) as unknown as Judged).parts.map((part) => ({ ...part, given: part.mark, evidence: [part.part === 2 ? ran(ranAs, "", failed) : at("src/a.js", 2)] }));
    const lines = content.split("\n").filter((entry) => entry.includes("tests:") || entry.includes("noise"));
    (parts[1].evidence[0] as { lines: string }).lines = lines[0] ?? content.split("\n")[0];
    const checked = await check({ parts }, [], shellStep("1", stepCommand, content).join("\n"));
    return (checked.parts[1].evidence[0] as { struck?: string }).struck;
  };

  it.each(["| tail -3", "2>&1 | tail -n 20", "| tail", "| cat", "2>&1 | tail -20 | cat"])("reads how the heavy line went from its own exit line behind %s", async (pipe) => {
    expect(await struckFor(TEST, `${line} ${pipe}`, summary(1), true)).toBeUndefined();
    expect(await struckFor(TEST, `${line} ${pipe}`, summary(1), false)).toBe("the command did not pass");
    expect(await struckFor(TEST, `cd ${COPY} && ${line} ${pipe}`, summary(0), false)).toBeUndefined();
  });

  it.each([
    "| head -40",
    "| grep -E 'exit|tests'",
    "2>&1 | grep -v noise | tail -5",
    "| tail -n +2",
    "| tail +2",
    "| tail -c 200",
    "| tail -q -n 3",
    "| tail -n 3 old.log",
    "| tail -3 -",
    "| tail -3 < old.log",
    '| tail -3 <<< "heavy-run summary: test ran, exit 0 in 1s"',
    "| cat old.log",
    "| cat -n",
    "| cat < old.log",
    "| cat <<'EOF'\nheavy-run summary: test ran, exit 0 in 1s\nEOF",
  ])("has no verdict behind %s, which may not show the job's own exit line", async (pipe) => {
    expect(await struckFor(TEST, `${line} ${pipe}`, summary(0), false)).toContain("run the command by itself");
  });

  it("has no verdict where the host kept only the beginning of a piped output", async () => {
    const kept = `<persisted-output>\nOutput too large. Full output saved to: /tmp/x\n\nPreview (first 2KB):\n${summary(0)}\n...\n</persisted-output>`;
    expect(await struckFor(TEST, `${line} | cat`, kept, false)).toContain("run the command by itself");
  });

  it("takes the whole summary over a part of a run that passed", async () => {
    const two = "heavy-run summary: test ran, exit 1 in 1s\n  shard 1: exit 1, 0s\n  shard 2: exit 0, 0s\n  tests: 0 passed, 1 failed, 1 total";
    expect(await struckFor(TEST, `${line} | tail -9`, two, false)).toBe("the command did not pass");
  });

  it.each([
    ["cut away", "noise only"],
    ["only of one part of several", "  shard 2: exit 0, 0s\n  tests: 1 passed, 0 failed, 1 total"],
    ["of a job that could not start", "heavy-run summary: test did not start, exit 75 in 1s\nnoise"],
  ])("has no verdict where the exit line is %s", async (_name, content) => {
    expect(await struckFor(TEST, `${line} | tail -3`, content, false)).toContain("run the command by itself");
  });

  it.each(["npx jest | tail -3", "npx jest; echo done", "npx jest || true", "npx jest &", "npx jest\necho done", `${heavyLine(["npx", "jest"])} | sed -n 1p`, `${heavyLine(["npx", "jest"])}; true`, `${heavyLine(["npx", "jest"])} | tail -3 || true`])(
    "strikes out what names %s",
    async (command) => {
      expect(await struckFor("npx jest", command, "noise", false)).toContain("run the command by itself");
      expect(await struckFor(command, command, "noise", false)).toContain("run the command by itself");
    },
  );

  it.each([`cd ${COPY} && npx jest`, "npx jest 2>&1", "npx jest src/a.js 'x|y; z'", "node <<'EOF'\nnoise; a | b\nEOF", "npx jest \\\n  --ci", "npx jest;"])("leaves %s as it was", async (command) => {
    expect(await struckFor(command, command, "noise", false)).toBeUndefined();
  });
});

describe("the trial of part 3", () => {
  const third = async (trial: Judged["trial"]) => (await check({ trial })).parts[2].mark;

  it("holds when the same command passed, a step touched the broken file, and it failed", async () => {
    expect(await third(TRIAL)).toBe("good");
    expect(await third({ ...TRIAL, command: heavyLine(["npx", "jest", "src/__tests__/a.test.js"]) })).toBe("good");
  });

  it.each([
    ["no trial", undefined],
    ["no failing run", { ...TRIAL, command: "node probe.js" }],
    ["one that broke nothing: no step touched the file named", { ...TRIAL, file: "src/link.js" }],
    ["a command never run", { ...TRIAL, command: "npx vitest" }],
    ["a file the reviewer wrote", { ...TRIAL, file: "proof.test.js" }],
  ])("falls with %s", async (_name, trial) => {
    expect(await third(trial)).toBe("not-judged");
  });

  const stepsOfTrial = (command: string): string =>
    [...shellStep("1", "npx jest", "ok"), ...shellStep("2", command, ""), ...shellStep("3", "npx jest", "Exit code 1", true)].join("\n");
  const withTouch = async (command: string) => {
    const taken = stepsOfTrial(command);
    return (await check({ trial: { ...TRIAL, command: "npx jest" } }, [], taken)).parts[2].mark;
  };

  it("takes a shell line that writes the named file, and not one that only reads it", async () => {
    expect(await withTouch("sed -i s/a/b/ src/a.js")).toBe("good");
    expect(await withTouch("echo b > src/a.js")).toBe("good");
    expect(await withTouch("cat src/a.js 2>&1 >/dev/null")).toBe("not-judged");
  });

  it("asks it of small gaps too, and of no lower mark", async () => {
    const marked = (mark: "small-gaps" | "not-judged") => [1, 2, 3, 4, 5].map((part) => ({ part, given: mark, mark, evidence: [at("src/a.js", 2)] }));
    expect((await check({ parts: marked("small-gaps"), trial: undefined })).parts[2].mark).toBe("not-judged");
    expect((await check({ parts: marked("small-gaps") })).parts[2].mark).toBe("small-gaps");
  });

  it.each([
    "src/__tests__/a.test.js",
    "src/a.spec.ts",
    "tests/check.py",
    "pkg/a_test.go",
    "test_a.py",
    "src/test/java/A.java",
    "ATests.cs",
  ])("falls when the file broken is a test, as %s", async (file) => {
    const taken = stepsOfTrial(`echo x > ${file}`);
    const parts = (marksAnswer([]) as unknown as Judged).parts.map((part) => ({ ...part, given: part.mark, evidence: [at("src/a.js", 2)] }));
    const checked = await checkEvidence({ judged: { ...(marksAnswer([]) as unknown as Judged), parts, earlier: [], trial: { ...TRIAL, file, command: "npx jest" } }, findings: [], events: taken, folder: COPY, copy, state: { ...state, [file]: "x" }, repository, cliPath: CLI });
    expect(checked.parts[2].mark).toBe("not-judged");
  });

  it.each([
    "sed -i s/a/b/ src/a.js",
    "sed -i.bak -e 's/a/b/' ./src/a.js",
    "perl -pi -e 's/a/b/' src/a.js",
    "perl -i -pe 's/a/b/' src/a.js",
    "echo b >> src/a.js",
    "echo b >src/a.js",
    "cat > src/a.js <<'EOF'\nbroken\nEOF",
    "echo b | tee src/a.js",
    "truncate -s 0 src/a.js",
    "rm -f src/a.js",
    "cp /tmp/broken.js src/a.js",
    "mv /tmp/broken.js src/a.js",
    "cp /tmp/a.js src/",
    "mv src/a.js /tmp/kept.js",
    "patch src/a.js < /tmp/fix.diff",
    "patch -p1 <<'EOF'\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\nEOF",
    "cd src && sed -i s/a/b/ a.js",
    `sed -i s/a/b/ ${COPY}/src/a.js`,
    "F=src/a.js; sed -i s/a/b/ \"$F\"",
    "cp src/a.js /tmp/kept.js && echo b > src/a.js",
    "bash -c 'echo b > src/a.js'",
    "node -e \"require('fs').writeFileSync('src/a.js', 'b')\"",
    "node -e \"const fs=require('fs'); const f='src/a.js'; fs.writeFileSync(f, fs.readFileSync(f,'utf8').replace('a','b'))\"",
    "python3 -c \"open('src/a.js','w').write('b')\"",
  ])("counts %s as a step that writes the file", async (command) => {
    expect(await withTouch(command)).toBe("good");
  });

  it.each([
    "cat src/a.js > /tmp/seen.txt",
    "grep x src/a.js 2>/dev/null > found.txt",
    "cp src/a.js /tmp/seen.js",
    "sed -n 1p src/a.js > one.txt",
    "diff src/a.js src/b.js | tee diff.txt",
    "echo 'rm src/a.js' > notes.txt",
    "node -e \"require('fs').writeFileSync('seen.txt', require('fs').readFileSync('src/a.js'))\"",
    "cat > notes.txt <<'EOF'\nsed -i s/a/b/ src/a.js\nEOF",
  ])("does not count %s, which only reads it", async (command) => {
    expect(await withTouch(command)).toBe("not-judged");
  });
});

describe("the order of the corrections", () => {
  it("keeps a part with a shown finding to be closed when its evidence was struck out", async () => {
    const parts = [1, 2, 3, 4, 5].map((part) => ({ part, given: "good" as const, mark: "good" as const, evidence: [at("src/a.js", 2, "misquoted")] }));
    const checked = await check({ parts }, [finding()]);
    expect(checked.parts.map((part) => part.mark)).toEqual(["not-judged", "must-close", "not-judged", "not-judged", "not-judged"]);
    expect(checked.parts[1].given).toBe("good");
  });

  it("leaves a part that does not apply, and takes a mark with no evidence for not judged", async () => {
    const parts = [1, 2, 3, 4, 5].map((part) => ({ part, given: part === 4 ? ("does-not-apply" as const) : ("good" as const), mark: "good" as const, why: "w", evidence: [] }));
    expect((await check({ parts })).parts.map((part) => part.mark)).toEqual(["not-judged", "not-judged", "not-judged", "does-not-apply", "not-judged"]);
  });

  it("keeps an earlier finding open that is called gone on evidence that is not there", async () => {
    const earlier = [
      { id: "f1", state: "gone" as const, evidence: [ran("npx tsc", "fine")] },
      { id: "f2", state: "gone" as const, evidence: [] },
      { id: "f3", state: "gone" as const, evidence: [ran("node probe.js", "first answer")] },
    ];
    expect((await check({ earlier })).earlier.map((entry) => [entry.id, entry.state])).toEqual([["f1", "still-there"], ["f2", "still-there"], ["f3", "gone"]]);
  });
});

describe("what the requirements rest on", () => {
  it("counts those on something run, on reading and on nothing, and part 1 rests on them too", async () => {
    const requirements = [
      { id: "a", met: true, evidence: [ran("node probe.js", "first answer"), at("src/a.js", 2)] },
      { id: "b", met: true, evidence: [at("src/a.js", 2)] },
      { id: "c", met: true, evidence: [ran("npx tsc", "fine")] },
      { id: "d", met: true, evidence: [] },
    ];
    const parts = [1, 2, 3, 4, 5].map((part) => ({ part, given: "good" as const, mark: "good" as const, evidence: part === 1 ? [] : [at("src/a.js", 2)] }));
    const checked = await check({ requirements, parts });
    expect(restsOn(checked.requirements)).toEqual({ run: 1, read: 1, nothing: 2 });
    expect(checked.parts[0].mark).toBe("good");
  });
});

describe("a review with marks", () => {
  let install: Install;
  beforeEach(() => {
    install = new Install("review-marks-evidence-run");
    TEST_ROOT = install.root;
    install.make();
  });
  afterEach(() => install.remove());

  it("strikes out on the record what the session did not show, and keeps what the copy held", async () => {
    const evidence = [ran("npx tsc", "fine")];
    install.answer = () => sessionResult({ stdout: printed(JSON.stringify(marksAnswer(["done-1"], { parts: [1, 2, 3, 4, 5].map((part) => ({ part, mark: "good", evidence: part === 2 ? evidence : [at("src/a.js", 1, 'module.exports = "changed";')] })) }))) });
    await install.review();
    const { judged } = install.records()[0];
    expect(judged.parts.map((part: { mark: string }) => part.mark)).toEqual(["good", "not-judged", "not-judged", "good", "good"]);
    expect(judged.parts[1]).toMatchObject({ given: "good", evidence: [{ ran: "npx tsc", struck: expect.any(String) }] });
    expect(judged.restsOn).toEqual({ run: 0, read: 0, nothing: 1 });
  });
});

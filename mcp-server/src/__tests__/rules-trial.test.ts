import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMPTY_MOMENT, type Check, type Moment, type Rule } from "../rules/record";
import { trialText, tryRule, type Outcome, type Trial, type Tried, type TrialOptions } from "../rules/trial";
import { bash, message, prompt, sessionPath, text, toolUse, usage, writeLines, writeSubagent, type Block, type Line } from "./helpers/claude-transcript";

const NOW = new Date("2026-12-16T12:00:00.000Z");
/** A day in each of the four weeks before, the oldest first. */
const WEEKS = ["2026-11-20", "2026-11-27", "2026-12-04", "2026-12-15"];

let root: string;
let records: string;
let lines: Map<string, Line[]>;
let steps: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "trial-root-"));
  records = await mkdtemp(join(tmpdir(), "trial-records-"));
  lines = new Map();
  steps = 0;
});

afterEach(async () => {
  for (const folder of [root, records]) await rm(folder, { recursive: true, force: true });
});

const add = (session: string, made: Line[]): void => void lines.set(session, [...(lines.get(session) ?? []), ...made]);
const time = (day: string): string => `${day}T09:00:${String(steps).padStart(2, "0")}.000Z`;

/** A step of a session on a day, in the shape the host records. */
function step(session: string, day: string, block: (id: string) => Block): void {
  steps++;
  add(session, message({ sessionId: session, cwd: root }, time(day), `m${steps}`, usage(1, 0, 0, 1), [block(`t${steps}`)]));
}
const run = (session: string, day: string, command: string): void => step(session, day, (id) => bash(id, command));
const write = (session: string, day: string, path: string, content: string): void => step(session, day, (id) => toolUse(id, "Write", { file_path: join(root, path), content }));
function say(session: string, day: string, words: string): void {
  steps++;
  add(session, [prompt({ sessionId: session, cwd: root }, time(day), words)]);
}

const base = { name: "tried", rule: "The line of the rule.", letsThrough: [], givenBy: "operator", givenOn: "2026-12-16", reason: "Why." };
const checked = (check: Check, acts: "refuse" | "ask" = "refuse"): Rule => ({ ...base, level: "checked", check, acts });
const moment = (when: Partial<Moment>): Rule => ({ ...base, level: "moment", when: { ...EMPTY_MOMENT, ...when } });

async function trial(rule: Rule | { before: Rule; after: Rule | null }, more: Partial<TrialOptions> = {}): Promise<Trial> {
  for (const [session, made] of lines) await writeLines(sessionPath(records, root.replace(/[^A-Za-z0-9]/g, "-"), session), made);
  return tryRule(rule, { rootDir: root, engineDir: root, transcriptRoot: records, now: NOW, environment: {}, ...more });
}
async function outcome(rule: Rule, more?: Partial<TrialOptions>): Promise<Tried> {
  const tried = await trial(rule, more);
  if (!("outcome" in tried) || tried.outcome.level === "always") throw new Error(JSON.stringify(tried));
  return tried.outcome;
}

describe("a checked rule on what past sessions did", () => {
  it("counts by week every commit it would have stopped, and shows the last ones without their words", async () => {
    for (const [index, day] of WEEKS.entries()) for (let commit = 0; commit <= index; commit++) run(`s${index}`, day, `git -C ${root} commit -m "secret-${commit}" --no-verify`);
    run("s0", WEEKS[0], "git status");
    const rule = checked({ kind: "command", program: "git", subcommands: ["commit"], options: ["--no-verify"] });
    const tried = await outcome(rule);
    expect(tried).toMatchObject({ count: 10, weeks: [1, 2, 3, 4], sessions: 4, cannotJudge: 0, acts: "refuse" });
    expect(tried.hits).toHaveLength(5);
    expect(tried.hits[0]).toMatchObject({ day: "2026-12-15", step: "Bash", on: "git commit with the option --no-verify" });
    const words = trialText(await trial(rule));
    expect(words).toContain("4 sessions, 11 steps");
    expect(words).toContain("It would have refused 10 steps, in 4 sessions, by week from the oldest: 1, 2, 3, 4.");
    expect(words).not.toContain("secret");
  });

  it.each<[string, Check, () => void, string]>([
    ["path", { kind: "path", paths: ["notes/*"] }, () => run("s", WEEKS[3], 'echo "token-x y" | tee notes/a.md'), "notes/a.md"],
    ["message", { kind: "message", words: ["wip"] }, () => run("s", WEEKS[3], 'git commit -m "wip of mine"'), 'the message holds "wip"'],
    ["text", { kind: "text", files: ["*.md"], signs: ["!"] }, () => write("s", WEEKS[3], "a.md", "Hello!"), "the sign ! in"],
    ["agent-order", { kind: "agent-order", "must-hold": ["budget"] }, () => step("s", WEEKS[3], (id) => toolUse(id, "Agent", { prompt: "go" })), 'the order does not hold "budget"'],
  ])("tries a check on a %s", async (_kind, check, take, on) => {
    run("s", WEEKS[3], "ls");
    take();
    const { count, hits } = await outcome(checked(check, "ask"));
    expect(count).toBe(1);
    expect(hits[0].on).toContain(on);
    expect(JSON.stringify(hits)).not.toContain("token-x");
  });

  it("judges a past write by what the weeks' writes held before it, and not by the file as it is now", async () => {
    write("s", WEEKS[0], "a.md", "clean");
    write("s", WEEKS[1], "a.md", "now!");
    write("s", WEEKS[2], "a.md", "now! still");
    await writeFile(join(root, "a.md"), "now! still");
    expect(await outcome(checked({ kind: "text", files: ["*.md"], signs: ["!"] }))).toMatchObject({ count: 1, weeks: [0, 1, 0, 0] });
  });

  it("says how many steps it could not judge", async () => {
    run("s", WEEKS[3], "python3 make.py notes.md");
    const rule = checked({ kind: "text", files: ["*.md"], words: ["x"] });
    expect(await outcome(rule)).toMatchObject({ count: 0, cannotJudge: 1 });
    expect(trialText(await trial(rule))).toContain("It could not judge 1 step, which it would have let through.");
  });

  it("counts of a step before another only the second, and says so", async () => {
    await mkdir(join(root, "reviews"));
    await writeFile(join(root, "reviews", "r.md"), "");
    run("s", WEEKS[3], "npm publish");
    const rule = checked({ kind: "step-before", program: "npm", subcommand: "publish", needs: "reviews/*.md" });
    expect(await outcome(rule)).toMatchObject({ count: 1, secondStep: "npm publish" });
    expect(trialText(await trial(rule))).toContain("npm publish was run once, in 1 session, by week from the oldest: 0, 0, 0, 1. Whether the step before it had been taken then cannot be known");
  });

  it("cuts off a check that takes too long, and says how far it got", async () => {
    for (let index = 0; index < 20; index++) run("s", WEEKS[3], `npm install ${"a".repeat(index)}`);
    let now = 0;
    const rule = checked({ kind: "command", program: "n*p*m", arguments: ["*a*a*a*b"] });
    const tried = await outcome(rule, { limitMs: 100, clock: () => (now += 10) });
    expect(tried.cutOff).toEqual({ tried: 9, of: 20 });
    expect(trialText({ span: { from: "2026-11-18", weeks: 4, sessions: 1, steps: 20, unread: 0 }, outcome: tried })).toContain("It was cut off after the time a trial has: only the last 9 of 20 steps were tried.");
  });
});

describe("a rule said at a moment", () => {
  it("shows one that would be called at every step", async () => {
    for (const day of WEEKS) for (const command of ["git status", "git log"]) run(day, day, command);
    const rule = moment({ commands: ["git"] });
    expect(await outcome(rule)).toMatchObject({ level: "moment", count: 8, weeks: [2, 2, 2, 2], sessions: 4 });
    expect(trialText(await trial(rule))).toContain("It would have been called 8 times, in 4 sessions");
  });

  it("counts a file that was read and a word of a prompt, and shows only the word", async () => {
    step("s", WEEKS[3], (id) => toolUse(id, "Read", { file_path: join(root, "pages/a.html") }));
    say("s", WEEKS[3], "the banner of the private thing is late");
    add("s", message({ sessionId: "s", cwd: root }, time(WEEKS[3]), "said", usage(1, 0, 0, 1), [text("the banner is done")]));
    const { count, hits } = await outcome(moment({ reads: ["*.html"], prompts: ["footer", "banner"] }));
    expect(count).toBe(2);
    expect(hits).toEqual([
      { day: "2026-12-15", step: "prompt", about: "", on: 'the word "banner"' },
      { day: "2026-12-15", step: "Read", about: "pages/a.html", on: "" },
    ]);
  });
});

it("gives for a rule always present only what it adds to every session", async () => {
  run("s", WEEKS[3], "ls");
  const tried = await trial({ ...base, level: "always" });
  expect("outcome" in tried && tried.outcome).toEqual<Outcome>({ level: "always", characters: 24 });
  expect(trialText(tried)).toBe("It adds 24 characters to what every session carries; it speaks at no step, so there is nothing to try.");
});

describe("a rule that names the conversation", () => {
  const onBoth: Check = { kind: "text", files: ["*.md"], conversation: true, signs: ["—"], words: ["delve"] };
  const tell = (session: string, day: string, words: string): void => step(session, day, () => text(words));
  beforeEach(() => {
    for (const [index, day] of WEEKS.entries()) tell(`s${index}`, day, "The private plan works — and we delve — on.");
    tell("s3", WEEKS[3], "It works.");
    write("s3", WEEKS[3], "a.md", "One — more.");
  });

  it("on the conversation alone, is tried on the messages and on no step", async () => {
    const rule = checked({ ...onBoth, files: undefined });
    expect(await outcome(rule)).toMatchObject({ count: 0, isOnMessagesAlone: true, messages: { count: 4, of: 5, weeks: [1, 1, 1, 1], sessions: 4 } });
    const words = trialText(await trial(rule));
    expect(words).toContain("Of 5 messages to you it would have recorded 4, in 4 sessions, by week from the oldest: 1, 1, 1, 1;");
    expect(words).toContain('- 2026-12-15, message: "delve", the sign —');
    expect(words).not.toMatch(/private|would have refused/);
  });

  it("on both, has the two figures apart", async () => {
    expect(await outcome(checked(onBoth))).toMatchObject({ count: 1, hits: [{ step: "Write" }], messages: { count: 4 } });
    const words = trialText(await trial(checked(onBoth)));
    expect(words).toContain("It would have refused 1 step, in 1 session");
    expect(words).toContain("Of 5 messages to you it would have recorded 4");
  });

  it("leaves out what a subagent reported, and a rule on files alone is not tried on a message", async () => {
    await writeSubagent(records, root.replace(/[^A-Za-z0-9]/g, "-"), "s3", "a1", message({ sessionId: "s3", agentId: "a1", cwd: root }, time(WEEKS[3]), "r1", usage(1, 0, 0, 1), [text("Done — all of it.")]), {});
    expect(await outcome(checked(onBoth))).toMatchObject({ messages: { count: 4, of: 5 } });
    const onFiles = await outcome(checked({ ...onBoth, conversation: undefined }));
    expect(onFiles).toMatchObject({ count: 1 });
    expect(onFiles.messages).toBeUndefined();
  });

  it("shows in a change what naming the conversation newly catches", async () => {
    const tried = await trial({ before: checked({ ...onBoth, conversation: undefined }), after: checked(onBoth) });
    expect(tried).toMatchObject({ caughtOnlyAfter: { count: 4 }, caughtOnlyBefore: { count: 0 } });
  });
});

describe("a change, in both versions", () => {
  const install = (options: string[]): Rule => checked({ kind: "command", program: "npm", subcommands: ["install"], options });

  it("shows what it newly catches and what it lets through", async () => {
    run("s", WEEKS[2], "npm install --force");
    run("s", WEEKS[3], "npm install --global");
    const tried = await trial({ before: install(["--force"]), after: install(["--global"]) });
    expect(tried).toMatchObject({ before: { count: 1 }, after: { count: 1 }, caughtOnlyAfter: { count: 1, hits: [{ on: "npm install with the option --global" }] }, caughtOnlyBefore: { count: 1, hits: [{ on: "npm install with the option --force" }] } });
    const words = trialText(tried);
    for (const part of ["As the rule is now:", "As it would be:", "Newly caught by the change: 1.", "No longer caught: 1."]) expect(words).toContain(part);
  });

  it("gives both figures and no comparison when the level changes, and only the old ones when the rule goes", async () => {
    run("s", WEEKS[3], "npm install --force");
    expect(await trial({ before: moment({ commands: ["npm install"] }), after: install(["--force"]) })).not.toHaveProperty("caughtOnlyAfter");
    expect(await trial({ before: install(["--force"]), after: null })).toMatchObject({ before: { count: 1 } });
  });
});

it("says that it was not tried, and why, where the past cannot be seen or holds nothing", async () => {
  const rule = moment({ commands: ["git"] });
  expect(trialText(await trial(rule))).toBe("Not tried on past sessions: no session of the past 4 weeks is recorded here.");
  expect(trialText(await trial(rule, { transcriptRoot: join(records, "missing") }))).toMatch(/^Not tried on past sessions: the host's records of sessions cannot be read/);
  expect(trialText(await trial(rule, { environment: { DUNCAN_STARTED_SESSION: "1" } }))).toMatch(/started by Duncan/);
});

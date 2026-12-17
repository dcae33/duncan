import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EMPTY_MOMENT, type Check, type Moment, type Rule } from "../rules/record";
import { countAskedSigns, trialText, tryRule, type Outcome, type OwnUse, type Trial, type SignsCounted, type Tried, type TrialOptions } from "../rules/trial";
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
/** A prompt as the host records one a person typed; what it writes beside another is given. */
function say(session: string, day: string, words: string, beside: Record<string, unknown> = { origin: { kind: "human" }, turnOrigin: "human", entrypoint: "cli" }): void {
  steps++;
  add(session, [{ ...prompt({ sessionId: session, cwd: root }, time(day), words), ...beside }]);
}
function answer(session: string, day: string, words: string): void {
  steps++;
  add(session, message({ sessionId: session, cwd: root }, time(day), `a${steps}`, usage(1, 0, 0, 1), [text(words)]));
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
  expect(trialText(await trial({ ...base, level: "always", for: "main-session" }))).toBe("It adds 24 characters to what every main session carries; it speaks at no step, so there is nothing to try.");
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

describe("a rule on texts, counted in the person's own words", () => {
  const rule = checked({ kind: "text", files: ["*.md"], words: ["heretofore"], patterns: ["chat-markup"], weak: { together: 2, words: ["whilst", "thereof"] } });
  const own = async (of: Rule = rule, more?: Partial<TrialOptions>): Promise<OwnUse> => {
    const tried = await trial(of, more);
    if ("notTried" in tried || tried.own === undefined) throw new Error(JSON.stringify(tried));
    return tried.own;
  };

  it("counts each sign by message and by day, and how often the number of weak signs was reached in one", async () => {
    say("s1", WEEKS[1], "Heretofore, and heretofore again, whilst it rained.");
    say("s1", WEEKS[1], "The door thereof, heretofore.");
    say("s2", WEEKS[3], "Wait whilst it opens, and the door thereof.");
    expect(await own()).toEqual({
      messages: 3,
      read: 3,
      leftOut: 0,
      refused: [{ shown: '"heretofore"', messages: 2, days: 1, last: WEEKS[1] }, { shown: "the pattern chat-markup", messages: 0, days: 0 }],
      weak: [{ shown: '"whilst"', messages: 2, days: 2, last: WEEKS[3] }, { shown: '"thereof"', messages: 2, days: 2, last: WEEKS[3] }],
      together: 1,
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["a program's, in a session of its own", { turnOrigin: "sdk", promptSource: "sdk", entrypoint: "sdk-cli" }],
    ["a program's, under the name of the person's app", { turnOrigin: "sdk", promptSource: "sdk", entrypoint: "claude-desktop" }],
    ["one whose origin is not the person", { origin: { kind: "task-notification" }, turnOrigin: "human", entrypoint: "cli" }],
    ["a program's, as an older host records it", { entrypoint: "sdk-ts" }],
    ["one of which nothing says who wrote it", {}],
  ])("leaves out a prompt that is not told to be the person's: %s", async (_name, beside) => {
    say("s1", WEEKS[3], "Heretofore it rained.", beside);
    say("s2", WEEKS[3], "It rains.");
    expect(await own()).toMatchObject({ messages: 1, leftOut: 1, refused: [{ messages: 0 }, { messages: 0 }] });
  });

  it("takes a prompt of an older host that names the person's program", async () => {
    say("s1", WEEKS[3], "Heretofore it rained.", { entrypoint: "claude-desktop" });
    expect(await own()).toMatchObject({ messages: 1, refused: [{ messages: 1 }, {}] });
  });

  it("leaves out what in a prompt is not the person's: a block, a quoted line, a line an agent wrote before in the session", async () => {
    answer("s1", WEEKS[3], "The gate is shut.\n\n- It was open heretofore.");
    say("s1", WEEKS[3], "Look:\n```\nheretofore\n```\n> heretofore\n  - It was open heretofore.\nWhy?");
    say("s1", WEEKS[3], "- It was open heretofore.");
    expect(await own()).toMatchObject({ messages: 1, refused: [{ messages: 0 }, {}] });
    say("s2", WEEKS[3], "- It was open heretofore.");
    expect(await own()).toMatchObject({ messages: 2, refused: [{ messages: 1 }, {}] });
  });

  it("leaves out what the host marks as pasted into a prompt or added to it, and keeps the words around it", async () => {
    say("s1", WEEKS[3], 'Read this: <pasted_content id="a1">\nheretofore\n</pasted_content id="a1"> Whilst it lasts?');
    say("s1", WEEKS[3], '<artifact-view-context artifact="b2">heretofore</artifact-view-context>\n\nHeretofore it rained.');
    say("s1", WEEKS[3], '<pasted_content id="c3">\nheretofore');
    expect(await own()).toMatchObject({ messages: 2, refused: [{ messages: 1 }, {}] });
  });

  it("leaves out what the host writes as a prompt and what a subagent was told, and takes a command as it was typed", async () => {
    for (const words of ["<task-notification>heretofore</task-notification>", "<local-command-stdout>heretofore</local-command-stdout>", "[Request interrupted by user] heretofore"]) say("s1", WEEKS[3], words);
    const human = { origin: { kind: "human" } };
    say("s1", WEEKS[3], "heretofore, the whole text of the command", { ...human, isMeta: true });
    say("s1", WEEKS[3], "<command-message>wrap-up</command-message>\n<command-name>/wrap-up</command-name>\n<command-args>as heretofore</command-args>");
    await writeSubagent(records, root.replace(/[^A-Za-z0-9]/g, "-"), "s1", "a1", [{ ...prompt({ sessionId: "s1", agentId: "a1", cwd: root }, time(WEEKS[3]), "heretofore"), ...human }], {});
    expect(await own()).toMatchObject({ messages: 1, leftOut: 0, refused: [{ messages: 1 }, {}] });
  });

  it("opens with a sign the rule would refuse and the person writes, and gives no word of theirs", async () => {
    say("s1", WEEKS[3], "Heretofore the secret gate was shut, whilst it rained.");
    const words = trialText(await trial(rule)).split("\n");
    expect(words[0]).toBe('You write yourself what this rule would refuse: "heretofore" in 1 of your 1 message, on 1 day, last on 2026-12-15.');
    expect(words[1]).toContain("proposed as one that counts only with others, or left out; which of the two, or neither, is yours to decide");
    expect(words[2]).toMatch(/^Tried on this machine's sessions/);
    expect(words).toContain("Its signs were counted in your own words, 1 message.");
    expect(words).toContain('Of the signs that count only together, "whilst" in 1 of your 1 message, on 1 day, last on 2026-12-15. Their number was reached in none of them.');
    expect(words.join()).not.toContain("secret");
  });

  it("says so when none of it stands in their words, and when none of their messages was found", async () => {
    say("s1", WEEKS[3], "It rained.");
    expect(trialText(await trial(rule))).toMatch(/^Tried on[^]*\nIts signs were counted in your own words, 1 message\.\nNothing it would refuse stands in them\.\nOf the signs that count only together, none stands in them\./);
    lines.clear();
    say("s1", WEEKS[3], "It rained.", {});
    expect(trialText(await trial(rule))).toContain("None of your own messages was found in these weeks, so its signs were not counted in your words. 1 prompt was left out, since a program wrote it or nothing says who did.");
  });

  it("counts the rule as it would be in a change, and nothing for a rule of another check or one that goes", async () => {
    say("s1", WEEKS[3], "Heretofore it rained.");
    const milder = checked({ kind: "text", files: ["*.md"], words: ["whilst"] });
    expect(trialText(await trial({ before: rule, after: milder }))).toContain("Nothing it would refuse stands in them.");
    expect(await trial({ before: rule, after: null })).not.toHaveProperty("own");
    expect(await trial(checked({ kind: "command", program: "git" }))).not.toHaveProperty("own");
  });

  it("stops with the time a trial has and says how many messages were read", async () => {
    for (let index = 0; index < 5; index++) say("s1", WEEKS[3], "Heretofore it rained.");
    let now = 0;
    const tried = await trial(checked({ kind: "text", conversation: true, words: ["heretofore"] }), { limitMs: 5, clock: () => now++ });
    expect(tried).toMatchObject({ own: { messages: 5, read: 4, refused: [{ messages: 4 }] } });
    expect(trialText(tried)).toContain("counted in your own words, 4 messages of 5, since the time was up.");
  });
});

it("says of a rule on messages alone what was tried: messages, and no step", async () => {
  run("s1", WEEKS[3], "git status");
  answer("s1", WEEKS[3], "Done.");
  answer("s1", WEEKS[3], "Heretofore it rained.");
  const onMessages = checked({ kind: "text", conversation: true, words: ["heretofore"] });
  expect(trialText(await trial(onMessages)).split("\n")[0]).toBe("Tried on this machine's sessions of the past 4 weeks, since 2026-11-18: 1 session, 2 messages to you.");
  const onBoth = checked({ kind: "text", files: ["*.md"], conversation: true, words: ["heretofore"] });
  expect(trialText(await trial({ before: onMessages, after: onBoth })).split("\n")[0]).toContain("1 session, 1 step, reads and prompts counted.");
});

it("says of weak signs that they refuse nothing, and how often their number would have been reached", async () => {
  write("s1", WEEKS[2], "one.md", "Heretofore it rained.");
  write("s1", WEEKS[3], "both.md", "Heretofore it rained, and thereupon it stopped.");
  answer("s2", WEEKS[3], "Heretofore it rained, and thereupon it stopped.");
  const weak = { together: 2, words: ["heretofore", "thereupon"] };
  const alone = checked({ kind: "text", files: ["*.md"], conversation: true, weak });
  const words = trialText(await trial(alone)).split("\n");
  expect(words[1]).toBe("It refuses nothing. The number from which its signs count would have been reached at 1 step that writes a text, in 1 session, by week from the oldest: 0, 0, 0, 1, and in 1 message to you, in 1 session, by week from the oldest: 0, 0, 0, 1. The agent is shown them then and asked to read the text again.");
  expect(words.slice(2, 4)).toEqual(["Each of them:", "- 2026-12-15, Write both.md"]);
  expect(words.join("\n")).not.toMatch(/would have (refused|recorded)/);

  const beside = trialText(await trial(checked({ kind: "text", files: ["*.md"], words: ["rained"], weak })));
  expect(beside).toContain("It would have refused 2 steps");
  expect(beside).toContain("The number from which its weak signs count, which refuse nothing, would have been reached at 1 step that writes a text");
});

describe("signs counted by themselves, before a rule names one", () => {
  async function count(input: unknown, more: Partial<TrialOptions> = {}): Promise<SignsCounted> {
    for (const [session, made] of lines) await writeLines(sessionPath(records, root.replace(/[^A-Za-z0-9]/g, "-"), session), made);
    return countAskedSigns(input, { rootDir: root, engineDir: root, transcriptRoot: records, now: NOW, environment: {}, ...more });
  }

  beforeEach(() => {
    say("s1", WEEKS[0], "Heretofore it rained.");
    answer("s1", WEEKS[0], "It rained heretofore, whilst the gate was shut.");
    say("s1", WEEKS[3], "Heretofore the secret gate was shut, and the door thereof.");
    answer("s1", WEEKS[3], "In summary, whilst it rains.");
    say("s2", WEEKS[3], "Heretofore, a program writes.", { turnOrigin: "sdk" });
  });

  it("gives for each sign the messages and days of the person and of the agent, one in both, in one and in none", async () => {
    expect(await count({ words: ["heretofore", "whilst", "whereupon"], phrases: ["door thereof"], signs: ["!"], patterns: ["closing-words"] })).toEqual({
      from: "2026-11-18",
      weeks: 4,
      person: { messages: 2, read: 2, leftOut: 1 },
      agent: { messages: 2, read: 2 },
      signs: [
        { sign: '"heretofore"', person: { messages: 2, days: 2 }, agent: { messages: 1, days: 1 } },
        { sign: '"whilst"', person: { messages: 0, days: 0 }, agent: { messages: 2, days: 2 } },
        { sign: '"whereupon"', person: { messages: 0, days: 0 }, agent: { messages: 0, days: 0 } },
        { sign: '"door thereof"', person: { messages: 1, days: 1 }, agent: { messages: 0, days: 0 } },
        { sign: "the sign !", person: { messages: 0, days: 0 }, agent: { messages: 0, days: 0 } },
        { sign: "the pattern closing-words", person: { messages: 0, days: 0 }, agent: { messages: 1, days: 1 } },
      ],
      unread: 0,
    });
  });

  it("looks back as many weeks as asked", async () => {
    expect(await count({ words: ["heretofore"], weeks: 1 })).toMatchObject({ weeks: 1, person: { messages: 1 }, agent: { messages: 1 } });
  });

  it("reads the records at the place it is given, and says where none can be read", async () => {
    expect(await count({ words: ["heretofore"], records }, { transcriptRoot: join(records, "another") })).toMatchObject({ person: { messages: 2 } });
    await expect(count({ words: ["heretofore"], records: join(records, "missing") })).rejects.toThrow(/^Nothing was counted: the host's records of sessions cannot be read from here/);
  });

  it("gives the places of a sample when asked, by session, day and line, and no word", async () => {
    const answered = await count({ words: ["heretofore"], sample: 5 });
    expect(answered.sample).toEqual([{ session: "s1", day: WEEKS[0], line: 1 }, { session: "s1", day: WEEKS[3], line: 3 }]);
    expect(JSON.stringify(answered)).not.toContain("secret");
    expect((await count({ words: ["heretofore"], sample: 1 })).sample).toHaveLength(1);
  });

  it("says what could not be read, and how far it got when the time was up", async () => {
    add("s1", ["{ not a record"]);
    let now = 0;
    expect(await count({ words: ["heretofore"] }, { limitMs: 4, clock: () => now++ })).toMatchObject({ unread: 1, person: { messages: 2, read: 2 }, agent: { messages: 2, read: 1 } });
  });

  it.each([
    ["no sign", {}, "No sign is given: name at least one under words, phrases, signs, patterns."],
    ["a pattern that is none", { patterns: ["long-sentences"] }, "patterns.0 is not one of chat-markup"],
    ["a word too long", { words: ["x".repeat(201)] }, "words.0 is longer than 200 characters"],
    ["too many words", { words: Array.from({ length: 101 }, (_, index) => `w${index}`) }, "words holds more than 100 values"],
    ["an unknown field", { expression: "x.*" }, "rules-signs does not take expression"],
    ["weeks that are none", { words: ["x"], weeks: 0 }, "weeks is not a whole number from 1 to 52"],
    ["a sample that is none", { words: ["x"], sample: 1.5 }, "sample is not a whole number from 1 to 50"],
    ["records that are no path", { words: ["x"], records: 3 }, "records is not the path of a folder"],
  ])("refuses %s, naming the field", async (_name, input, reason) => {
    await expect(count(input)).rejects.toThrow(reason);
  });
});

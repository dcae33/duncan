import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { moveCheck, moveGroupOf, MoveRefusal, type MoveAnswer } from "../rules/move";
import { contentOf, proposalText, saveProposal } from "../rules/proposals";
import { loadMemoryMoments, loadRules } from "../rules/load";
import { UNDERWAY_FILE, type Underway } from "../rules/move-changes";
import type { MoveBack, MoveGroup } from "../rules/move-group";
import { keepMoveGroup, moveBackOf, takeMoveBack } from "../rules/move-keep";
import { SHEET_FILE, sheetOf } from "../rules/sheet";
import { loadInstance } from "../workspaces/instance";
import { bash, message, sessionPath, usage, writeLines } from "./helpers/claude-transcript";
import { makeInstallFixture } from "./helpers/install-fixture";

/** The move of invented rules of a made workspace. */

const NOW = new Date("2026-12-16T12:00:00.000Z");
const DOOR = "Shut the gate before you leave.";
const PAINT = "Paint with the red brush and wash it after.";
const FORCE = "Install packages without forcing.";
const CORE = `# Core\n\n- ${DOOR}\n- ${PAINT}\n- ${FORCE}\n`;
const REMINDER = "---\nname: Deliveries\nmetadata:\n  rule: Sign for a delivery at the desk.\n  triggers:\n    commands: [deliver]\n    prompts: [delivery]\n---\n\n- The desk is by the door.\n- Never leave a parcel in the rain.\n";

let root: string;
let records: string;
const workspace = (...parts: string[]): string => join(root, "workspaces", "home", ...parts);

const record = (name: string, rule: string, fields: Record<string, unknown> = { level: "always" }): string =>
  `---\n${stringify({ name, rule, ...fields, "given-by": "operator", "given-on": "2026-12-16" }, { lineWidth: 0 })}---\n\nMoved from the core rules.\n`;
const onInstall = { level: "checked", check: { kind: "command", program: "npm", subcommands: ["install"], options: ["--force"] }, acts: "refuse", instead: "Run it plainly." };

type Entry = Record<string, unknown>;
const core = (line: string): { file: string; line: string } => ({ file: "memory/CORE.md", line });
const door: Entry = { from: core(DOOR), group: "doors", records: [record("shut-the-gate", DOOR)] };
const paint: Entry = { from: core(PAINT), group: "paint", records: [record("red-brush", "Paint with the red brush.", { level: "moment", when: { changes: ["*.paint"] } }), record("wash-the-brush", "Wash the brush after use.")], rewording: { from: PAINT, to: ["Paint with the red brush.", "Wash the brush after use."] } };
const force: Entry = { from: core(FORCE), group: "installs", records: [record("no-forced-install", FORCE, onInstall)], marks: ["doubtful"] };
const delivery: Entry = { from: { file: "memory/topic_deliveries.md" }, group: "doors", stays: "Its reminder says it well." };
const ALL = [door, paint, force, delivery];

function writePlan(rules: Entry[], more: Record<string, unknown> = {}): string {
  const path = join(root, "plan.yaml");
  writeFileSync(path, stringify({ workspace: "home", rules, ...more }));
  return path;
}
async function check(rules: Entry[], more?: Record<string, unknown>): Promise<MoveAnswer> {
  return moveCheck(writePlan(rules, more), loadInstance(root, "it"), { rootDir: root, engineDir: join(root, "engine"), transcriptRoot: records, now: NOW, environment: {} });
}
const refusalsOf = (rules: Entry[], more?: Record<string, unknown>): Promise<string[]> => refusalsIn(check(rules, more));
async function refusalsIn(answer: Promise<unknown>): Promise<string[]> {
  const refused = await answer.then(() => undefined, (error: unknown) => error);
  if (!(refused instanceof MoveRefusal)) throw new Error(`not refused: ${String(refused)}`);
  return refused.refusals;
}

const git = (...args: string[]): string => execFileSync("git", args, { cwd: workspace(), encoding: "utf-8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
/** The workspace as a repository of its own with everything in it committed. */
function makeRepository(): void {
  git("init", "-q");
  git("config", "user.name", "Sample");
  git("config", "user.email", "sample@example.com");
  git("add", "-A");
  git("commit", "-q", "-m", "As it is");
}
const places = () => ({ rootDir: root, engineDir: join(root, "engine"), instance: loadInstance(root, "it") });
/** A proposal as its file gives it back. */
const saved = (kind: string, input: unknown): ReturnType<typeof contentOf> => contentOf(kind, JSON.parse(JSON.stringify(input)));
const savedGroup = async (rules: Entry[], group: string): Promise<MoveGroup> => saved("rules-move", await moveGroupOf(writePlan(rules), group, places().instance, places())).input as MoveGroup;
const savedBack = async (group: string): Promise<MoveBack> => saved("rules-move-back", await moveBackOf(group, undefined, places())).input as MoveBack;
/** A group as rules-move-save saves it and the question shows it. */
async function save(rules: Entry[], group: string): Promise<{ name: string; text: string }> {
  const content = { kind: "rules-move" as const, input: await savedGroup(rules, group) };
  return { name: saveProposal(root, content).name, text: proposalText(content, places()) };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-move-"));
  records = mkdtempSync(join(tmpdir(), "rules-move-records-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: team\n    path: workspaces/team\n");
  for (const name of ["home", "team"]) {
    mkdirSync(join(root, "workspaces", name, "memory", "rules"), { recursive: true });
    writeFileSync(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: never-leaves\n`);
  }
  writeFileSync(workspace("memory", "CORE.md"), CORE);
  writeFileSync(workspace("memory", "MEMORY.md"), "# Index\n\n- [Deliveries](topic_deliveries.md)\n");
  writeFileSync(workspace("memory", "topic_deliveries.md"), REMINDER);
  writeFileSync(workspace("conventions.md"), "# Conventions\n\n- Name a gate by its side of the house.\n");
  writeFileSync(join(root, "workspaces", "team", "memory", "CORE.md"), "- Ring the bell.\n");
});
afterEach(() => {
  for (const folder of [root, records]) rmSync(folder, { recursive: true, force: true });
});

describe("a plan that can be kept", () => {
  it("is counted before and after by where each rule comes from and goes, with each bullet it lists nowhere, and writes nothing", async () => {
    const files = (): string[] => (readdirSync(join(root, "workspaces"), { recursive: true }) as string[]).sort();
    const before = files();
    const answer = await check([
      ...ALL,
      { from: { file: "conventions.md", line: "- Name a gate by its side of the house." }, group: "doors", "same-as": "shut-the-gate" },
    ]);
    expect(answer).toEqual({
      workspace: "home",
      groups: [
        { group: "doors", rules: 3, marks: [] },
        { group: "paint", rules: 1, marks: [] },
        { group: "installs", rules: 1, marks: ["doubtful"] },
      ],
      before: { core: 3, reminder: 1, statement: 1, all: 5 },
      after: { stays: 1, same: 1, gone: 0, records: { checked: 1, moment: 1, always: 2 }, all: 5 },
      parted: [{ line: PAINT, into: 2 }],
      unlisted: [{ file: "memory/topic_deliveries.md", line: "The desk is by the door." }, { file: "memory/topic_deliveries.md", line: "Never leave a parcel in the rain." }],
      trials: [{ rule: "no-forced-install", trial: "Not tried on past sessions: no session of the past 4 weeks is recorded here." }],
    });
    expect(files()).toEqual(before);
    expect(readFileSync(workspace("memory", "CORE.md"), "utf-8")).toBe(CORE);
  });

  it("says what a record that a check holds would have done, and answers the same when checked twice", async () => {
    await writeLines(sessionPath(records, root.replace(/[^A-Za-z0-9]/g, "-"), "past"), message({ sessionId: "past", cwd: root }, "2026-12-15T09:00:00.000Z", "m1", usage(1, 0, 0, 1), [bash("t1", "npm install --force")]));
    const first = await check(ALL);
    expect(first.trials).toEqual([{ rule: "no-forced-install", trial: expect.stringContaining("It would have refused 1 step, in 1 session") }]);
    expect(await check(ALL)).toEqual(first);
  });

  it("may say that a rule is the same as a line the plan keeps", async () => {
    expect((await check([{ ...door, records: undefined, "same-as": FORCE }, paint, force, delivery])).after).toMatchObject({ same: 1, all: 4 });
  });
});

describe("a rule that is let go", () => {
  const letGo = (entry: Entry, why = "No shop of mine has a gate.") => ({ ...entry, records: undefined, stays: undefined, "let-go": why });

  it("is counted apart, and is shown with its reason and where its words stay", async () => {
    const rules = [letGo(door), paint, force, letGo(delivery, "Nothing is delivered here.")];
    expect((await check(rules)).after).toMatchObject({ stays: 0, same: 0, gone: 2, all: 3 });
    makeRepository();
    const { text } = await save(rules, "doors");
    expect(text).toContain("From now on: 2 go, with nothing in their place.");
    expect(text).toContain(`1. ${DOOR}\n   Today: a core rule, which every session is given at its start.\n   It goes, and no rule holds it from now on: No shop of mine has a gate.\n   Its words stay in the report of this move.`);
    expect(text).toContain("It goes, and no rule holds it from now on: Nothing is delivered here.\n   That file stays, without its trigger.");
  });

  it("holds no more once it is kept, stands in the report, and comes back whole", async () => {
    makeRepository();
    const rules = [letGo(door), paint, force, letGo(delivery, "Nothing is delivered here.")];
    const kept = (await keepMoveGroup(await savedGroup(rules, "doors"), places(), NOW)) as { before: { all: number }; after: { all: number }; report: string };
    expect([kept.before.all, kept.after.all]).toEqual([4, 2]);
    expect(readFileSync(workspace("memory", "CORE.md"), "utf-8")).toBe(CORE.replace(`- ${DOOR}\n`, ""));
    expect(readFileSync(workspace("memory", "topic_deliveries.md"), "utf-8")).not.toContain("triggers:");
    expect(readFileSync(workspace("memory", "topic_deliveries.md"), "utf-8")).toContain("Never leave a parcel in the rain.");
    const report = readFileSync(workspace(kept.report), "utf-8");
    expect(report).toContain("The difference: 2 fewer since you let them go.");
    expect(report).toContain(`1. ${DOOR}\n   - stood as: a core rule, which every session is given at its start\n   - now: let go, held by nothing: No shop of mine has a gate.`);
    await takeMoveBack(await savedBack("doors"), places(), new Date(NOW.getTime() + 60_000));
    expect(readFileSync(workspace("memory", "CORE.md"), "utf-8")).toBe(CORE);
    expect(readFileSync(workspace("memory", "topic_deliveries.md"), "utf-8")).toBe(REMINDER);
  });

  it("holds no other, and is no note that is read only when looked up", async () => {
    expect(await refusalsOf([letGo(door), { ...paint, records: undefined, rewording: undefined, "same-as": DOOR }, force, delivery])).toEqual([expect.stringContaining(`is the same as "${DOOR}", which is no rule that is there`)]);
    expect(await refusalsOf([...ALL, { from: { file: "memory/topic_deliveries.md", line: "The desk is by the door." }, group: "doors", "let-go": "No desk." }])).toEqual([expect.stringContaining("is only a note")]);
    expect(await refusalsOf([{ ...door, "let-go": "Both." }, paint, force, delivery])).toEqual(expect.arrayContaining([expect.stringContaining("goes to records and let-go")]));
  });
});

describe("a plan that is refused, naming the line", () => {
  it.each<[string, () => Entry[], string]>([
    ["a core line left out", () => [door, force, delivery], `"${PAINT}" (memory/CORE.md) is not listed.`],
    ["a reminder left out", () => [door, paint, force], "the reminder of memory/topic_deliveries.md is not listed."],
    ["a line listed twice", () => [...ALL, { from: core(`- ${DOOR}`), group: "doors", stays: "Once more." }], `"${DOOR}" (memory/CORE.md) is listed 2 times.`],
    ["a line that does not stand there", () => [...ALL, { from: core("Open the gate."), group: "doors", stays: "Invented." }], '"Open the gate." (memory/CORE.md) does not stand in the file.'],
    ["a file with no trigger as a reminder", () => [...ALL, { from: { file: "conventions.md" }, group: "doors", stays: "None." }], "the reminder of conventions.md is none: that file has no trigger."],
    ["a record that does not read", () => [{ ...door, records: [record("shut-the-gate", DOOR, { level: "checked" })] }, paint, force, delivery], `"${DOOR}" (memory/CORE.md) has a record that does not read: check is missing`],
    ["other words with no rewording", () => [{ ...door, records: [record("shut-the-gate", "Shut the gate.")] }, paint, force, delivery], `"${DOOR}" (memory/CORE.md) becomes "Shut the gate." and the plan does not give both versions as a rewording.`],
    ["a line parted with no rewording", () => [door, { ...paint, rewording: undefined }, force, delivery], `"${PAINT}" (memory/CORE.md) is parted into 2 records and the plan does not give both versions as a rewording.`],
    ["a rewording that is not what its records say", () => [door, { ...paint, rewording: { from: PAINT, to: ["Paint with the red brush."] } }, force, delivery], `"${PAINT}" (memory/CORE.md) has a rewording that is not the line as it stands`],
    ["a name two records take", () => [door, paint, { ...force, records: [record("red-brush", FORCE, onInstall)] }, delivery], `"${FORCE}" (memory/CORE.md) would take the name red-brush, which the record for`],
    ["a rule that goes nowhere", () => [{ from: core(DOOR), group: "doors" }, paint, force, delivery], `"${DOOR}" (memory/CORE.md) goes nowhere`],
    ["a rule that goes to two", () => [{ ...door, stays: "Both." }, paint, force, delivery], `"${DOOR}" (memory/CORE.md) goes to records and stays`],
    ["the same as a rule that is not there", () => [{ ...door, records: undefined, "same-as": "no-such-rule" }, paint, force, delivery], `"${DOOR}" (memory/CORE.md) is the same as "no-such-rule", which is no rule that is there`],
    ["a doubtful rule among others", () => [door, paint, { ...force, group: "doors" }, delivery], `"${FORCE}" (memory/CORE.md) is doubtful and shares the group doors`],
    ["a file of another workspace", () => [...ALL, { from: { file: "../team/memory/CORE.md", line: "Ring the bell." }, group: "doors", stays: "Theirs." }], '"Ring the bell." (../team/memory/CORE.md) names a file that is not one of this workspace'],
    ["a file that holds no rule of today", () => [...ALL, { from: { file: "memory/rules/old.md", line: "Ring the bell." }, group: "doors", stays: "A record." }], '"Ring the bell." (memory/rules/old.md) names a file that holds no rule of today'],
  ])("for %s", async (_name, rules, reason) => {
    expect(await refusalsOf(rules())).toEqual(expect.arrayContaining([expect.stringContaining(reason)]));
  });

  it("for a name a rule has already", async () => {
    writeFileSync(workspace("memory", "rules", "shut-the-gate.md"), record("shut-the-gate", "Shut it."));
    expect(await refusalsOf(ALL)).toEqual([`"${DOOR}" (memory/CORE.md) would take the name shut-the-gate, which workspaces/home/memory/rules/shut-the-gate.md has already.`]);
  });

  it("for every fault at once, for a workspace that is none, and for a field it does not know", async () => {
    expect(await refusalsOf([force])).toHaveLength(3);
    expect(await refusalsOf(ALL, { workspace: "garden" })).toEqual(["No workspace is named garden: the mounted ones are home, team."]);
    expect(await refusalsOf([{ ...door, whither: "x" }])).toEqual(['rules.0 has an unknown field "whither"']);
  });
});

describe("a line that cannot be taken out of its file", () => {
  const below: Entry = { from: { file: "conventions.md", line: "Name a gate by its side of the house." }, group: "names", records: [record("name-a-gate", "Name a gate by its side of the house.")] };
  it("for lines below a convention that no record holds, and passes when one does", async () => {
    writeFileSync(workspace("conventions.md"), "# Conventions\n\n- Name a gate by its side of the house.\n  North comes first.\n\n  - And then east.\n- Paint it.\n");
    expect(await refusalsOf([...ALL, below])).toEqual([expect.stringContaining('has lines below it that would go with it: no record holds "North comes first."')]);
    const whole = `${record("name-a-gate", "Name a gate by its side of the house.")}\nNorth comes first.\n- And then east.\n`;
    expect((await check([...ALL, { ...below, records: [whole] }])).before.all).toBe(5);
  });

  it("for a heading, and for a trigger that shares its line with the rest", async () => {
    expect(await refusalsOf([...ALL, { ...below, from: { file: "conventions.md", line: "# Conventions" }, records: undefined, "same-as": DOOR }])).toEqual([expect.stringContaining("is a heading")]);
    writeFileSync(workspace("memory", "topic_deliveries.md"), "---\nname: Deliveries\nmetadata: { rule: Sign for a delivery at the desk., triggers: { prompts: [delivery] } }\n---\n\nText.\n");
    expect(await refusalsOf([door, paint, force, { ...delivery, stays: undefined, "same-as": DOOR }])).toEqual([expect.stringContaining("has to stand on lines of its own")]);
  });

  it("for a rule in force that is the same as a line only read when looked up", async () => {
    const desk: Entry = { from: { file: "memory/topic_deliveries.md", line: "The desk is by the door." }, group: "doors", stays: "A fact." };
    expect(await refusalsOf([{ ...door, records: undefined, "same-as": "The desk is by the door." }, paint, force, delivery, desk])).toEqual([expect.stringContaining("the rule would hold nowhere")]);
  });

  it("for a rule of a workspace that may leave the machine, the same as one that another workspace holds", async () => {
    writeFileSync(join(root, "workspaces", "team", "memory", "rules", "old-gate.md"), record("old-gate", "The gate is shut at night."));
    const same = [{ ...door, records: undefined, "same-as": "old-gate" }, paint, force, delivery];
    expect((await check(same)).after.same).toBe(1);
    writeFileSync(workspace("workspace.yaml"), "name: home\nsphere: home\nboundary: may-sync\n");
    const refused = await refusalsOf(same);
    expect(refused).toEqual([expect.stringContaining("is the same as old-gate, a rule of team: home may leave this machine")]);
    expect(refused.join()).not.toContain("The gate is shut at night.");
  });

  it("for a rule that is the same as one turned off here", async () => {
    writeFileSync(workspace("memory", "rules", "old-gate.md"), record("old-gate", "The gate is shut at night."));
    const same = [{ ...door, records: undefined, "same-as": "old-gate" }, paint, force, delivery];
    expect((await check(same)).after.same).toBe(1);
    writeFileSync(join(root, "rules-settings.yaml"), "off: [old-gate]\n");
    expect(await refusalsOf(same)).toEqual([expect.stringContaining("is the same as old-gate, which is turned off")]);
  });
});

describe("a group saved for the person's yes", () => {
  const reminder: Entry = { from: { file: "memory/topic_deliveries.md" }, group: "doors", records: [record("sign-at-the-desk", "Sign for a delivery at the desk.", { level: "moment", when: { prompts: ["delivery"] } })] };
  const parcel: Entry = { from: { file: "memory/topic_deliveries.md", line: "Never leave a parcel in the rain." }, group: "doors", records: [record("parcel-dry", "Never leave a parcel in the rain.")] };
  const desk: Entry = { from: { file: "memory/topic_deliveries.md", line: "The desk is by the door." }, group: "doors", stays: "A fact, no rule." };
  const gate: Entry = { from: { file: "conventions.md", line: "Name a gate by its side of the house." }, group: "doors", "same-as": "shut-the-gate" };
  beforeEach(makeRepository);

  it("is plain text with every rule whole, where it stands and where it goes, and what is committed; the workspace stays as it is", async () => {
    writeFileSync(workspace("conventions.md"), "# Conventions\n\n- Name a gate by its side of the house.\n- New.\n");
    const before = git("status", "--porcelain");
    const { name, text } = await save([door, { ...paint, group: "doors" }, force, reminder, parcel, desk, gate], "doors");
    expect(name).toBe("rules-move-home-doors");
    expect(text).toBe(`Move the group doors of the workspace home: 6 rules.
From now on: 2 are said when they apply; 3 are always present; 1 stays where it is; 1 goes, since another rule says the same. 1 rule is parted into 2.

1. Shut the gate before you leave.
   Today: a core rule, which every session is given at its start.
   How it holds: Always present: every session is given it at its start.
   Its name: shut-the-gate
   Noted with it: Moved from the core rules.

2. Until now: Paint with the red brush and wash it after.
   Today: a core rule, which every session is given at its start.
   From now on (1 of 2): Paint with the red brush.
   How it holds: Said when it applies: when *.paint is changed.
   Its name: red-brush
   Noted with it: Moved from the core rules.
   From now on (2 of 2): Wash the brush after use.
   How it holds: Always present: every session is given it at its start.
   Its name: wash-the-brush
   Noted with it: Moved from the core rules.

3. Sign for a delivery at the desk.
   Today: the reminder of the memory file topic_deliveries.md, said before a command its trigger names or when a prompt holds "delivery".
   How it holds: Said when it applies: when a prompt holds "delivery".
   Its name: sign-at-the-desk
   Noted with it: Moved from the core rules.
   That file stays, without its trigger.

4. Never leave a parcel in the rain.
   Today: a line of the memory file topic_deliveries.md, read when an agent looks it up.
   How it holds: Always present: every session is given it at its start.
   Its name: parcel-dry
   Noted with it: Moved from the core rules.
   The line stays in that file as a note.

5. The desk is by the door.
   Today: a line of the memory file topic_deliveries.md, read when an agent looks it up.
   It stays where it is: A fact, no rule.

6. Name a gate by its side of the house.
   Today: a learned convention, read before code is written.
   It goes, since this says the same: the rule shut-the-gate: Shut the gate before you leave. Always present: every session is given it at its start.

With your yes, besides:
- What is not committed yet in the learned conventions is committed first, by itself, in the workspace's own repository: "Snapshot memory before a move of its rules".
- A report of what went where, with the change itself, is committed in the workspace's own repository: "Move the rules of the group doors to records".`);
    expect(text).not.toMatch(/[{}]|\/home|memory\//);
    expect(git("status", "--porcelain")).toBe(before);
    expect(readdirSync(workspace("memory", "rules"))).toEqual([]);
  });

  it("says of a rule for the main session alone that no subagent is given it", async () => {
    const forMainSession: Entry = { ...door, records: [record("shut-the-gate", DOOR, { level: "always", for: "main-session" })] };
    const { text } = await save([forMainSession, paint, force, delivery], "doors");
    expect(text).toContain("1 is always present");
    expect(text).toContain("How it holds: Always present in a main session alone: it is given the rule at its start, and no subagent is given it.");
  });

  it("shows a doubtful one alone, with what a check does", async () => {
    const { text } = await save(ALL, "installs");
    expect(text).toBe(`Move the group installs of the workspace home: 1 rule.
From now on: 1 is checked by code.

1. Install packages without forcing.
   Today: a core rule, which every session is given at its start.
   How it holds: Checked by code: it refuses a run of npm install with --force.
   What the agent is told to do instead: Run it plainly.
   Its name: no-forced-install
   Noted with it: Moved from the core rules.
   In doubt: its level, its meaning or its place could be another, so it is asked alone.

With your yes, besides:
- A report of what went where, with the change itself, is committed in the workspace's own repository: "Move the rules of the group installs to records".`);
  });

  it("is refused when it is too long for one question, with its length, and never cut", async () => {
    const long = { ...door, records: [`${record("shut-the-gate", DOOR)}\n${"And wash the post. ".repeat(600)}\n`] };
    expect(await refusalsIn(save([long, paint, force, delivery], "doors"))).toEqual([expect.stringMatching(/^The group doors is 1\d{4} characters as a text, and one question holds 9000: part it/)]);
  });

  it("in which nothing changes is counted by file when it is too long rule by rule", async () => {
    const statements = Array.from({ length: 200 }, (_, index) => `- A reason of the house, number ${index + 1}.`);
    writeFileSync(workspace("memory", "topic_reasons.md"), `# Reasons\n\n${statements.join("\n")}\n`);
    const staying = statements.map((line) => ({ from: { file: "memory/topic_reasons.md", line }, group: "as-they-are", stays: "A reason beside another rule." }));
    const { text } = await save([...ALL, { ...desk, group: "as-they-are" }, ...staying], "as-they-are");
    expect(text).toContain("201 rules.\nFrom now on: 201 stay where they are.");
    expect(text).toContain("- topic_deliveries.md: 1\n- topic_reasons.md: 200\n");
  });

  it("is refused for a group the plan has not, for a rule that goes before the one that says the same, and outside a repository", async () => {
    expect(await refusalsIn(save(ALL, "garden"))).toEqual(["The plan has no group garden: its groups are doors, paint, installs."]);
    expect(await refusalsIn(save([door, paint, force, { ...gate, group: "names" }, delivery], "names"))).toEqual([expect.stringContaining("a rule of the group doors says the same, and that rule is not kept yet: keep doors first")]);
    rmSync(workspace(".git"), { recursive: true });
    await expect(save(ALL, "doors")).rejects.toThrow("is not in a git repository");
  });
});

describe("a group kept", () => {
  const reminder: Entry = { from: { file: "memory/topic_deliveries.md" }, group: "doors", records: [record("sign-at-the-desk", "Sign for a delivery at the desk.", { level: "moment", when: { prompts: ["delivery"] } })] };
  const gate: Entry = { from: { file: "conventions.md", line: "Name a gate by its side of the house." }, group: "doors", records: [record("name-a-gate", "Name a gate by its side of the house.", { level: "moment", when: { changes: ["*.gate"] } })] };
  const PLAN = [door, paint, force, reminder, gate];
  const LATER = new Date(NOW.getTime() + 120_000);
  const read = (...parts: string[]): string => readFileSync(workspace(...parts), "utf-8");
  const keepGroup = async (group: string, rules = PLAN, now = NOW) => keepMoveGroup(await savedGroup(rules, group), places(), now);
  const takeBack = async (group: string, now = LATER) => takeMoveBack(await savedBack(group), places(), now);
  const log = (): string[] => git("log", "--format=%s").trim().split("\n");
  /** Every file of the workspace but its reports. */
  const files = (): Record<string, string> =>
    Object.fromEntries((readdirSync(workspace(), { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && !join(entry.parentPath, entry.name).includes("/.git/") && !entry.parentPath.endsWith("/reports"))
      .map((entry) => [join(entry.parentPath, entry.name), readFileSync(join(entry.parentPath, entry.name), "utf-8")]));
  /** How often each line is given at a start, said at a moment or held by a check. */
  function held(): Record<string, number> {
    const lines = [
      ...sheetOf(places()).places.filter(({ place }) => place === "home").flatMap((place) => place.lines.filter((line) => !line.startsWith("#")).map((line) => line.replace(/^- /, ""))),
      ...loadMemoryMoments(root).map(({ rule }) => rule),
      ...loadRules(places()).rules.filter(({ level }) => level !== "always").map(({ rule }) => rule),
    ];
    return Object.fromEntries(lines.map((line) => [line, lines.filter((each) => each === line).length]));
  }
  /** Fail every commit from now on, after putting the note of the running move aside. */
  function failCommits(): string {
    const aside = join(root, "note.json");
    writeFileSync(workspace(".git", "hooks", "pre-commit"), `#!/bin/sh\ncp "${join(root, UNDERWAY_FILE)}" "${aside}"\nexit 1\n`, { mode: 0o755 });
    return aside;
  }
  const BEFORE = { [DOOR]: 1, [PAINT]: 1, [FORCE]: 1, "Sign for a delivery at the desk.": 1 };
  beforeEach(() => {
    mkdirSync(workspace(".git", "hooks"), { recursive: true });
    makeRepository();
  });

  it("holds each of its rules once at its new level, leaves every other byte, and is one commit with its report", async () => {
    expect(held()).toEqual(BEFORE);
    const answer = await keepGroup("doors");
    expect(answer).toMatchObject({
      before: { core: 3, reminders: 1, always: 0, moment: 0, checked: 0, all: 4 },
      after: { core: 2, reminders: 0, always: 1, moment: 2, checked: 0, all: 5 },
      report: "reports/2026-12-16-rules-move-doors.md",
      takeBack: './duncan rules-move-back \'{"workspace":"home","group":"doors"}\'',
      olderEngine: expect.stringContaining("before 1.0.16 reads no record"),
    });
    expect(held()).toEqual({ ...BEFORE, "Name a gate by its side of the house.": 1 });
    expect(read("memory", "CORE.md")).toBe(`# Core\n\n- ${PAINT}\n- ${FORCE}\n`);
    expect(read("memory", "topic_deliveries.md")).toBe("---\nname: Deliveries\nmetadata:\n  rule: Sign for a delivery at the desk.\n---\n\n- The desk is by the door.\n- Never leave a parcel in the rain.\n");
    expect(read("conventions.md")).toBe("# Conventions\n\n");
    expect(read("memory", "rules", "shut-the-gate.md")).toBe(record("shut-the-gate", DOOR));
    expect(readFileSync(join(root, SHEET_FILE), "utf-8").split(DOOR)).toHaveLength(2);
    expect(log()).toEqual(["Move the rules of the group doors to records", "As it is"]);
    expect(git("status", "--porcelain")).toBe("");
    expect(read(answer.report)).toContain("| All | 4 | 5 |\n\nThe difference: 1 more since a line that no session was given is a rule now.");
    expect(read(answer.report)).toContain("1. Shut the gate before you leave.\n   - stood as: a core rule, which every session is given at its start\n   - now: shut-the-gate (always): Shut the gate before you leave.\n");
    expect(existsSync(join(root, UNDERWAY_FILE))).toBe(false);
  });

  it("commits by itself what was not committed in the memory and the conventions, and nothing else the person changed or staged", async () => {
    writeFileSync(workspace("memory", "MEMORY.md"), "# Index\n\n- Changed.\n");
    writeFileSync(workspace("staged.md"), "Staged.\n");
    writeFileSync(workspace("workspace.yaml"), `${read("workspace.yaml")}description: changed\n`);
    git("add", "staged.md");
    const other = git("status", "--porcelain", "--", "staged.md", "workspace.yaml");
    await keepGroup("doors");
    expect(log()).toEqual(["Move the rules of the group doors to records", "Snapshot memory before a move of its rules", "As it is"]);
    expect(git("show", "--name-only", "--format=", "HEAD~1").trim()).toBe("memory/MEMORY.md");
    expect(git("show", "--name-only", "--format=", "HEAD").trim().split("\n").sort()).toEqual(["conventions.md", "memory/CORE.md", "memory/rules/name-a-gate.md", "memory/rules/shut-the-gate.md", "memory/rules/sign-at-the-desk.md", "memory/topic_deliveries.md", "reports/2026-12-16-rules-move-doors.md"]);
    expect(git("status", "--porcelain")).toBe(other);
  });

  it("leaves the same plan good for the groups after it, and is kept only once", async () => {
    const all = (await check(PLAN)).after;
    const twice = await savedGroup(PLAN, "doors");
    await keepGroup("doors");
    const answer = await check(PLAN);
    expect(answer).toMatchObject({ before: { core: 3, reminder: 1, statement: 1, all: 5 }, after: all, groups: [{ group: "doors", rules: 3, kept: "2026-12-16" }, { group: "paint" }, { group: "installs" }] });
    expect((await keepGroup("paint")).after).toMatchObject({ core: 1, always: 2, moment: 3, all: 6 });
    expect((await keepGroup("installs")).after).toMatchObject({ core: 0, checked: 1, all: 6 });
    expect(read("memory", "CORE.md")).toBe("# Core\n\n");
    expect(Object.values(held())).toEqual([1, 1, 1, 1, 1, 1]);
    await expect(keepMoveGroup(twice, places(), LATER)).rejects.toThrow("was kept already, on 2026-12-16");
    expect(await refusalsIn(savedGroup(PLAN, "doors"))).toEqual([expect.stringContaining("The group doors was kept on 2026-12-16")]);
    expect(await refusalsOf([...PLAN, { from: { file: "memory/topic_deliveries.md", line: "The desk is by the door." }, group: "doors", stays: "A fact." }])).toEqual([expect.stringContaining("which was kept on 2026-12-16 without it")]);
  });

  it("in which every rule stays changes nothing but its report", async () => {
    const before = files();
    expect((await keepGroup("paint", [door, { ...paint, records: undefined, rewording: undefined, stays: "It is well where it is." }, force, reminder])).after.all).toBe(4);
    expect(files()).toEqual(before);
    expect(log()).toHaveLength(2);
  });

  it.each<[string, () => void, string]>([
    ["a file it would change", () => writeFileSync(workspace("memory", "CORE.md"), `${CORE}- New.\n`), "memory/CORE.md changed since the group was saved"],
    ["a file that is gone", () => rmSync(workspace("conventions.md")), "conventions.md is gone since the group was saved"],
    ["the plan", () => void writePlan([...PLAN, { ...delivery, from: { file: "memory/topic_deliveries.md", line: "The desk is by the door." } }]), "The plan of the move changed since the group was saved"],
    ["a record that stands there now", () => writeFileSync(workspace("memory", "rules", "shut-the-gate.md"), "Another hand."), "shut-the-gate.md is there already"],
    ["another file of the memory", () => writeFileSync(workspace("memory", "note.md"), "New."), "memory changed since the group was saved"],
  ])("is refused whole when %s changed since", async (_name, make, reason) => {
    const input = await savedGroup(PLAN, "doors");
    make();
    const before = files();
    await expect(keepMoveGroup(input, places(), NOW)).rejects.toThrow(reason);
    expect(files()).toEqual(before);
    expect(log()).toEqual(["As it is"]);
  });

  it("leaves nothing half written when the commit fails or a file cannot be written", async () => {
    const before = files();
    failCommits();
    await expect(keepGroup("doors")).rejects.toThrow("Nothing was kept, and every file is as it was");
    expect(files()).toEqual(before);
    rmSync(workspace(".git", "hooks", "pre-commit"));
    rmSync(workspace("reports"), { recursive: true });
    writeFileSync(workspace("reports"), "A file where the folder should be.");
    await expect(keepGroup("doors")).rejects.toThrow("Nothing was kept, and every file is as it was");
    rmSync(workspace("reports"));
    expect(files()).toEqual(before);
    expect(git("status", "--porcelain")).toBe("");
    expect(existsSync(join(root, UNDERWAY_FILE))).toBe(false);
    expect(held()).toEqual(BEFORE);
  });

  /** The state a move leaves that was stopped after so many of its files: the note, and those files written. */
  function stopAfter(note: Underway, count: number): void {
    mkdirSync(join(root, UNDERWAY_FILE, ".."), { recursive: true });
    writeFileSync(join(root, UNDERWAY_FILE), JSON.stringify(note));
    for (const { file, now } of note.changes.slice(0, count)) {
      if (now === undefined) rmSync(workspace(file));
      else {
        mkdirSync(join(workspace(file), ".."), { recursive: true });
        writeFileSync(workspace(file), now);
      }
    }
  }

  it("stopped after any of its files has lost no rule, and its keep command puts them back and keeps it whole", async () => {
    const aside = failCommits();
    const input = await savedGroup(PLAN, "doors");
    await keepMoveGroup(input, places(), NOW).catch(() => undefined);
    rmSync(workspace(".git", "hooks", "pre-commit"));
    const note = JSON.parse(readFileSync(aside, "utf-8")) as Underway;
    const before = files();
    expect(note.changes).toHaveLength(7);
    for (let count = 0; count <= note.changes.length; count += 1) {
      stopAfter(note, count);
      for (const line of Object.keys(BEFORE)) expect({ count, line, times: held()[line] }).toEqual({ count, line, times: expect.any(Number) });
      expect(await refusalsOf(PLAN)).toEqual([expect.stringContaining("The move of the group doors of home stopped halfway")]);
      await expect(keepMoveGroup(input, places(), NOW)).rejects.toThrow("may still be running");
      const back = await savedBack("doors");
      expect(proposalText({ kind: "rules-move-back", input: back }, places())).toContain("its last move stopped halfway");
      expect(await takeMoveBack(back, places(), LATER)).toMatchObject({ putBack: expect.any(String) });
      expect(files()).toEqual(before);
      expect(git("status", "--porcelain")).toBe("");
    }
    stopAfter(note, 4);
    expect(await keepMoveGroup(input, places(), LATER)).toMatchObject({ after: { all: 5 }, putBack: expect.stringContaining("had stopped halfway") });
    expect(held()).toEqual({ ...BEFORE, "Name a gate by its side of the house.": 1 });
    stopAfter(note, 0);
    await expect(keepMoveGroup(input, places(), LATER)).rejects.toThrow("was kept already");
    expect(existsSync(join(root, UNDERWAY_FILE))).toBe(false);
    expect(held()[DOOR]).toBe(1);
  });

  it("stopped halfway and changed by a hand since is not put back, and the file is named", async () => {
    const aside = failCommits();
    const input = await savedGroup(PLAN, "doors");
    await keepMoveGroup(input, places(), NOW).catch(() => undefined);
    rmSync(workspace(".git", "hooks", "pre-commit"));
    stopAfter(JSON.parse(readFileSync(aside, "utf-8")) as Underway, 5);
    writeFileSync(workspace("memory", "CORE.md"), "- By hand.\n");
    const before = files();
    await expect(keepMoveGroup(input, places(), LATER)).rejects.toThrow("memory/CORE.md was changed since");
    expect(files()).toEqual(before);
  });

  describe("and taken back", () => {
    it("is shown as text, and the workspace is as before but for its reports", async () => {
      const before = files();
      const rulesBefore = held();
      await keepGroup("doors");
      const back = await savedBack("doors");
      expect(proposalText({ kind: "rules-move-back", input: back }, places())).toBe(`Take back the group doors of the workspace home, kept on 2026-12-16: 3 rules.

1. Shut the gate before you leave.
   It stands again as it did: a core rule, which every session is given at its start.
   What goes: the rule shut-the-gate.

2. Sign for a delivery at the desk.
   It stands again as it did: the reminder of the memory file topic_deliveries.md, said before a command its trigger names or when a prompt holds "delivery".
   What goes: the rule sign-at-the-desk.

3. Name a gate by its side of the house.
   It stands again as it did: a learned convention, read before code is written.
   What goes: the rule name-a-gate.

With your yes, besides:
- A report, with the change itself, is committed in the workspace's own repository: "Take back the rules of the group doors".`);
      expect(await takeBack("doors")).toMatchObject({ before: { all: 5 }, after: { core: 3, reminders: 1, always: 0, moment: 0, checked: 0, all: 4 }, report: "reports/2026-12-16-rules-move-doors-taken-back.md" });
      expect(files()).toEqual(before);
      expect(held()).toEqual(rulesBefore);
      expect(git("status", "--porcelain")).toBe("");
      expect(log()[0]).toBe("Take back the rules of the group doors");
      expect((await check(PLAN)).groups[0]).not.toHaveProperty("kept");
      expect((await keepGroup("doors")).report).toBe("reports/2026-12-16-rules-move-doors-2.md");
      await expect(takeMoveBack(back, places(), LATER)).rejects.toThrow("was kept again since");
    });

    it("is refused when a file of it changed since, by a hand or by a group kept later, and changes nothing", async () => {
      await keepGroup("doors");
      const input = await savedBack("doors");
      writeFileSync(workspace("memory", "rules", "shut-the-gate.md"), `${record("shut-the-gate", DOOR)}More.\n`);
      const before = files();
      await expect(takeMoveBack(input, places(), LATER)).rejects.toThrow("shut-the-gate.md changed since the group was saved");
      await expect(savedBack("doors")).rejects.toThrow("shut-the-gate.md was changed since the group doors was kept");
      expect(files()).toEqual(before);
      writeFileSync(workspace("memory", "rules", "shut-the-gate.md"), record("shut-the-gate", DOOR));
      await keepGroup("installs");
      await expect(savedBack("doors")).rejects.toThrow("memory/CORE.md was changed since the group doors was kept, so it is not taken back and nothing was written. Kept groups that changed it too: installs.");
      await takeBack("installs");
      await takeBack("doors");
      expect(held()).toEqual(BEFORE);
    });

    it("is refused while a rule of another group went because one of its own says the same", async () => {
      const parcel: Entry = { from: { file: "memory/topic_deliveries.md", line: "Never leave a parcel in the rain." }, group: "parcels", records: [record("parcel-dry", "Never leave a parcel in the rain.")] };
      const plan = [{ ...door, records: undefined, "same-as": "parcel-dry" }, paint, force, { ...delivery, group: "paint" }, parcel];
      expect(await refusalsIn(savedGroup(plan, "doors"))).toEqual([expect.stringContaining("keep parcels first")]);
      await keepGroup("parcels", plan);
      expect((await keepGroup("doors", plan)).after).toMatchObject({ core: 2, always: 1, all: 4 });
      await expect(savedBack("parcels")).rejects.toThrow("take doors back first");
      await takeBack("doors");
      await takeBack("parcels");
      expect(held()).toEqual(BEFORE);
      await expect(savedBack("parcels")).rejects.toThrow("No group parcels is kept: none can be taken back.");
    });
  });
});

it("is a command that stands in the help, and refuses with each line apart", async () => {
  const install = await makeInstallFixture("rules-move-cli-");
  try {
    await install.addBuiltCommand();
    const path = join(install.root, "plan.yaml");
    writeFileSync(path, stringify({ workspace: "nowhere", rules: [door] }));
    expect(install.runBuiltRaw(install.engineDir, "help", {}).stdout).toMatch(/^ {2}rules-move-check /m);
    const { status, stderr } = install.runBuiltRaw(install.engineDir, "rules-move-check", { plan: path });
    expect({ status, answer: JSON.parse(stderr) as unknown }).toMatchObject({ status: 1, answer: { details: { refusals: [expect.stringContaining("No workspace is named nowhere")] } } });
  } finally {
    await install.cleanup();
  }
});

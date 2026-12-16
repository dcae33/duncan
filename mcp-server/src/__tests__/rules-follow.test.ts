import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RULES_EVENTS_FILE, type RuleEvent, type RuleEventKind } from "../rules/events";
import { followRules, NOT_IN_ADVICE, NOTE_KINDS, noteRule, RULES_NOTES_FILE, UNSEEN, type Follow, type FollowedRule } from "../rules/follow";
import { RULES_SETTINGS_FILE } from "../rules/settings";
import { treeRoot } from "./helpers/install-fixture";

const NOW = new Date("2026-12-16T12:00:00.000Z");

const NONE = { applied: 0, said: 0, refused: 0, asked: 0, broken: 0, cannotJudge: 0, failed: 0, refusedAgain: 0, saidInTheWay: 0, saidBroken: 0 };

let root: string;
let lines: string[];

const ruleText = (name: string, level: string, extra: string, givenOn: string): string => `---\nname: ${name}\nrule: The line of ${name}.\nlevel: ${level}\n${extra}given-by: operator\ngiven-on: ${givenOn}\n---\n\nWhy.\n`;
const LEVELS = {
  always: "",
  moment: "when: { changes: [\"*.html\"] }\n",
  checked: "check: { kind: command, program: npm, subcommands: [publish] }\nacts: refuse\ninstead: Ask.\n",
} as const;
function keepRule(name: string, level: keyof typeof LEVELS, { workspace = "home", extra = LEVELS[level], givenOn = "2026-12-01" }: { workspace?: string; extra?: string; givenOn?: string } = {}): void {
  writeFileSync(join(root, "workspaces", workspace, "memory", "rules", `${name}.md`), ruleText(name, level, extra, givenOn));
}

const event = (rule: string, kind: RuleEventKind, at: string, more: Partial<RuleEvent> = {}): void => void lines.push(JSON.stringify({ at, kind, rule, place: "home", step: "Bash", session: "s1", ...more }));
function follow(options: Parameters<typeof followRules>[1] = {}): Follow {
  writeFileSync(join(root, RULES_EVENTS_FILE), `${lines.join("\n")}\n`);
  return followRules({ rootDir: root, engineDir: treeRoot }, { now: NOW, ...options });
}
const of = (followed: Follow, name: string, place = "home"): FollowedRule => followed.rules.find((rule) => rule.name === name && rule.place === place) as FollowedRule;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-follow-"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n  - name: team\n    path: workspaces/team\n");
  for (const workspace of ["home", "team"]) mkdirSync(join(root, "workspaces", workspace, "memory", "rules"), { recursive: true });
  mkdirSync(join(root, "assistant", "rules"), { recursive: true });
  lines = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("what each rule did", () => {
  beforeEach(() => keepRule("no-publish", "checked"));

  it("counts each figure, within the span and in all", () => {
    for (const kind of ["refused", "refused", "asked", "said", "broken", "cannot-judge", "failed"] as const) event("no-publish", kind, "2026-12-10T10:00:00.000Z");
    event("no-publish", "refused", "2026-09-01T10:00:00.000Z");
    const followed = follow();
    expect(of(followed, "no-publish")).toEqual({
      name: "no-publish",
      place: "home",
      level: "checked",
      off: false,
      offAfterRefusal: false,
      span: { ...NONE, applied: 5, said: 1, refused: 2, asked: 1, broken: 1, cannotJudge: 1, failed: 1 },
      all: { ...NONE, applied: 6, said: 1, refused: 3, asked: 1, broken: 1, cannotJudge: 1, failed: 1 },
      lastAt: "2026-12-10T10:00:00.000Z",
    });
    expect(followed).toMatchObject({ weeks: 4, from: "2026-11-18T12:00:00.000Z", recordFrom: "2026-09-01T10:00:00.000Z", brokenLines: 0 });
    expect(of(follow({ weeks: 52 }), "no-publish").span.refused).toBe(3);
  });

  it("gives a rule with no line its zeros, and does not take one it could not judge for one that spoke", () => {
    keepRule("silent", "moment");
    event("silent", "cannot-judge", "2026-12-10T10:00:00.000Z");
    const silent = of(follow(), "silent");
    expect(silent.all).toEqual({ ...NONE, cannotJudge: 1 });
    expect(silent).not.toHaveProperty("lastAt");
  });

  it("keeps two rules of one name in two workspaces apart", () => {
    keepRule("no-publish", "checked", { workspace: "team" });
    event("no-publish", "refused", "2026-12-10T10:00:00.000Z", { place: "team" });
    const followed = follow();
    expect([of(followed, "no-publish").all.refused, of(followed, "no-publish", "team").all.refused]).toEqual([0, 1]);
  });

  it("counts broken lines, and reads on past them and past a rule that is gone", () => {
    lines.push("{cut", JSON.stringify({ kind: "refused" }));
    event("long-gone", "refused", "2026-12-10T10:00:00.000Z");
    event("no-publish", "refused", "2026-12-10T10:00:00.000Z");
    const followed = follow();
    expect(followed.brokenLines).toBe(2);
    expect(of(followed, "no-publish").span.refused).toBe(1);
    expect(of(followed, "long-gone")).toBeUndefined();
  });
});

const place = () => ({ rootDir: root, engineDir: treeRoot });

describe("in the way, by signs in the events", () => {
  beforeEach(() => keepRule("no-publish", "checked"));
  const minute = (count: number, hour = "10"): string => `2026-12-10T${hour}:${String(count).padStart(2, "0")}:00.000Z`;

  it("sees the same session refused three times or more within ten minutes, once for each run of them", () => {
    for (const at of [0, 2, 4, 5]) event("no-publish", "refused", minute(at));
    for (const at of [0, 8, 12, 14]) event("no-publish", "refused", minute(at, "11"));
    for (const at of [0, 20, 40]) event("no-publish", "refused", minute(at, "12"));
    for (const at of [0, 1]) event("no-publish", "refused", minute(at, "14"), { session: "s2" });
    event("no-publish", "refused", minute(2, "14"), { session: "s3" });
    expect(of(follow(), "no-publish").span).toMatchObject({ refused: 14, refusedAgain: 2 });
  });

  it("sees a rule the owner turned off after it had refused, and not one that never had", () => {
    keepRule("silent", "checked");
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [no-publish, silent]\n");
    event("no-publish", "refused", minute(0));
    const followed = follow();
    expect(of(followed, "no-publish")).toMatchObject({ off: true, offAfterRefusal: true });
    expect(of(followed, "silent")).toMatchObject({ off: true, offAfterRefusal: false });
  });
});

describe("what a person said of a rule", () => {
  beforeEach(() => keepRule("plain-page", "moment"));

  it("writes each kind down with the day and the session, and counts it apart from what code saw", () => {
    event("plain-page", "broken", "2026-12-10T10:00:00.000Z");
    for (const what of NOTE_KINDS) noteRule({ rule: "plain-page", what, session: "s1" }, place(), new Date("2026-12-11T10:00:00.000Z"));
    noteRule({ rule: "plain-page", what: "broken" }, place(), new Date("2026-09-11T10:00:00.000Z"));
    expect(readFileSync(join(root, RULES_NOTES_FILE), "utf-8").split("\n")[0]).toBe('{"at":"2026-12-11T10:00:00.000Z","rule":"plain-page","place":"home","what":"in-the-way","session":"s1"}');
    expect(of(follow(), "plain-page")).toMatchObject({ span: { broken: 1, saidBroken: 1, saidInTheWay: 1 }, all: { broken: 1, saidBroken: 2, saidInTheWay: 1 }, lookedAt: "2026-12-11T10:00:00.000Z" });
  });

  it("refuses a rule that is not there, one of two places, another kind and any words", () => {
    keepRule("plain-page", "moment", { workspace: "team" });
    expect(() => noteRule({ rule: "no-such", what: "broken" }, place())).toThrow("No rule is named no-such");
    expect(() => noteRule({ rule: "plain-page", what: "broken" }, place())).toThrow("plain-page is a rule of home and team");
    expect(noteRule({ rule: "plain-page", what: "broken", place: "team" }, place())).toMatchObject({ place: "team", session: null });
    expect(() => noteRule({ rule: "plain-page", what: "annoying", place: "team" }, place())).toThrow("one of in-the-way, broken, looked-at");
    expect(() => noteRule({ rule: "plain-page", what: "broken", place: "team", text: "he said so" }, place())).toThrow("nothing of what was said");
  });

  it("counts a line that cannot be read and reads on", () => {
    writeFileSync(join(root, RULES_NOTES_FILE), '{cut\n{"at":"2026-12-11T10:00:00.000Z","rule":"plain-page","place":"home","what":"broken","session":null}\n');
    const followed = follow();
    expect(followed.brokenNotes).toBe(1);
    expect(of(followed, "plain-page").span.saidBroken).toBe(1);
  });
});

describe("what the figures propose", () => {
  const say = (rule: string, what: (typeof NOTE_KINDS)[number], at: string): void => void noteRule({ rule, what }, place(), new Date(at));
  const day = (date: number): string => `2026-12-${String(date).padStart(2, "0")}T10:00:00.000Z`;
  const advice = () => follow().advice;

  it("a rule said at its moment and then broken twice by the person's word, for the checks that fit the moment", () => {
    keepRule("plain-page", "moment");
    keepRule("ask-first", "moment", { extra: "when: { commands: [npm publish] }\n" });
    for (const rule of ["plain-page", "ask-first"]) {
      say(rule, "broken", day(1));
      event(rule, "said", day(2));
      say(rule, "broken", day(3));
    }
    expect(advice()).toEqual([]);
    for (const rule of ["plain-page", "ask-first"]) say(rule, "broken", day(4));
    expect(advice()).toEqual([
      { name: "ask-first", place: "home", kind: "stronger", checks: ["command", "step-before"], why: "Broken 2 times in the past 4 weeks after it was said. A check could hold it before the step: on the command, or on a step that must come before it." },
      { name: "plain-page", place: "home", kind: "stronger", checks: ["path", "text"], why: expect.stringContaining("on the path, or on the text.") },
    ]);
  });

  it("names a rule that code cannot hold: no check fits its moment, it has none, or it was broken where its check does not reach", () => {
    keepRule("on-a-word", "moment", { extra: "when: { prompts: [banner] }\n" });
    event("on-a-word", "said", day(1));
    keepRule("be-short", "always");
    for (const rule of ["on-a-word", "be-short"]) for (const at of [2, 3]) say(rule, "broken", day(at));
    keepRule("no-dash", "checked", { extra: 'check: { kind: text, files: ["*.md"], signs: ["!"] }\nacts: refuse\ninstead: Write a comma.\n' });
    for (const at of [2, 3]) event("no-dash", "broken", day(at));
    const found = advice();
    expect(found.map(({ name, kind }) => [name, kind])).toEqual([["be-short", "not-held-by-code"], ["no-dash", "not-held-by-code"], ["on-a-word", "not-held-by-code"]]);
    expect(found[1].why).toContain("such as a text a script writes");
    for (const { why } of found) expect(why).toContain("a narrower moment or clearer words");
  });

  it("a rule of ninety silent days, and not a young one, one always present, or any while the record is short", () => {
    keepRule("silent", "checked", { givenOn: "2026-06-01" });
    keepRule("young", "checked", { givenOn: "2026-11-01" });
    keepRule("be-short", "always", { givenOn: "2026-06-01" });
    event("young", "cannot-judge", "2026-11-02T10:00:00.000Z");
    expect(advice()).toEqual([]);
    event("silent", "refused", "2026-07-01T10:00:00.000Z");
    expect(advice()).toEqual([{ name: "silent", place: "home", kind: "silent", why: expect.stringContaining("not spoken in 90 days") }]);
    say("silent", "looked-at", day(1));
    expect(advice()).toEqual([]);
    expect(NOT_IN_ADVICE).toContain("always present");
  });

  it("a rule in the way, by each sign and by the person's word", () => {
    keepRule("no-publish", "checked");
    for (const minute of ["00", "03", "06"]) event("no-publish", "refused", `2026-12-10T10:${minute}:00.000Z`);
    event("no-publish", "failed", day(10));
    for (let step = 0; step < 10; step++) event("no-publish", "cannot-judge", day(10));
    say("no-publish", "in-the-way", day(11));
    writeFileSync(join(root, RULES_SETTINGS_FILE), "off: [no-publish]\n");
    const [{ kind, why }, ...more] = advice();
    expect({ kind, more }).toEqual({ kind: "in-the-way", more: [] });
    for (const part of ["A person called it in the way once", "refused one session three times or more within ten minutes, once", "turned it off after it had refused", "its check failed once", "could not judge 10 steps"]) expect(why).toContain(part);
  });

  it("drops an entry once the person looked, brings it back after a new breach, and changes no rule", () => {
    keepRule("plain-page", "moment");
    event("plain-page", "said", day(1));
    for (const at of [2, 3]) say("plain-page", "broken", day(at));
    const folder = join(root, "workspaces", "home", "memory", "rules");
    const files = (): string[] => readdirSync(folder).map((name) => readFileSync(join(folder, name), "utf-8"));
    const before = files();
    expect(advice()).toHaveLength(1);
    say("plain-page", "looked-at", day(4));
    expect(advice()).toEqual([]);
    say("plain-page", "broken", day(5));
    expect(advice()).toEqual([expect.objectContaining({ kind: "stronger", why: expect.stringContaining("Broken 3 times") })]);
    expect(files()).toEqual(before);
  });
});

it("says for each level what code cannot see", () => {
  expect(UNSEEN.checked).toContain("let through is not counted");
  expect(UNSEEN.checked).toContain("what was answered to its question");
  expect(UNSEEN.moment).toContain("only when a person says so");
  expect(UNSEEN.always).toContain("code counts nothing of it");
});

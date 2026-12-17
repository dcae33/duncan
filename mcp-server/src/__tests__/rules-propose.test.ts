import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROPOSALS_FOLDER } from "../rules/proposals";
import { bash, message, prompt, sessionPath, usage, writeLines } from "./helpers/claude-transcript";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";

let install: InstallFixture;

const GIVEN = { "given-by": "operator", "given-on": "2026-12-16", reason: "Last week two installs broke the lock file." };
const CHECKED = { name: "no-forced-install", rule: "Install packages without forcing.", level: "checked", check: { kind: "command", program: "npm", subcommands: ["install"], options: ["--force"] }, acts: "refuse", instead: "Run npm install and read what it says.", ...GIVEN };
const MOMENT = { name: "look-at-the-page", rule: "Look at the page in a browser after a change.", level: "moment", when: { changes: ["*.html"], prompts: ["banner"] }, ...GIVEN };
const ALWAYS = { name: "say-it-short", rule: "Answer in three sentences or fewer.", level: "always", ...GIVEN };

const rulesFolder = (): string => join(install.root, "workspaces", "main", "memory", "rules");
const saved = (): string[] => {
  const folder = join(install.root, PROPOSALS_FOLDER);
  return existsSync(folder) ? readdirSync(folder) : [];
};

function propose(input: unknown): { status: number | null; answer: Record<string, string> } {
  const { status, stdout, stderr } = install.runBuiltRaw(install.engineDir, "rules-propose", input);
  return { status, answer: JSON.parse(status === 0 ? stdout : stderr) as Record<string, string> };
}

/** A rule that is there, in its file. */
function keepRule(name: string, head: string): void {
  mkdirSync(rulesFolder(), { recursive: true });
  writeFileSync(join(rulesFolder(), `${name}.md`), `---\nname: ${name}\n${head}\ngiven-by: operator\ngiven-on: 2026-12-01\n---\n\nThe reason of then.\n`);
}

beforeEach(async () => {
  install = await makeInstallFixture("rules-propose-");
  await install.addBuiltCommand();
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const session = { sessionId: "past", cwd: install.root };
  await writeLines(sessionPath(join(install.base, "home", ".claude", "projects"), install.root.replace(/[^A-Za-z0-9]/g, "-"), "past"), [
    ...message(session, yesterday, "m1", usage(1, 0, 0, 1), [bash("t1", "npm install --force")]),
    ...message(session, yesterday, "m2", usage(1, 0, 0, 1), [bash("t2", "npm install --global")]),
    { ...prompt(session, yesterday, "It was dry heretofore."), origin: { kind: "human" } },
  ]);
});
afterEach(() => install.cleanup());

describe("a rule the person gave, proposed", () => {
  it("saves a checked rule with its text and its trial, and writes nothing into the memory", () => {
    const { status, answer } = propose(CHECKED);
    expect({ status, answer }).toMatchObject({ status: 0, answer: { name: "rule-no-forced-install" } });
    expect(answer.text.split("\n\n")[0].split("\n")).toEqual([
      "Keep a new rule no-forced-install in the workspace main.",
      "The rule: Install packages without forcing.",
      "How it holds: Checked by code: it refuses a run of npm install with --force.",
      "What the agent is told to do instead: Run npm install and read what it says.",
      "Why: Last week two installs broke the lock file. (given by operator on 2026-12-16)",
      "Its file: workspaces/main/memory/rules/no-forced-install.md",
    ]);
    expect(answer.text).toContain("It would have refused 1 step, in 1 session");
    expect(answer.text).toContain("Bash npm install: npm install with the option --force");
    expect(answer.text).not.toMatch(/[{}]/);
    expect(answer.keep).toBe(`./duncan keep '{"name":"rule-no-forced-install","mark":"${answer.mark}","approved":true}'`);
    expect(saved()).toEqual(["rule-no-forced-install.json"]);
    expect(existsSync(rulesFolder())).toBe(false);
  });

  it("says the moment of a rule as a sentence, and of one always present what it adds", () => {
    expect(propose(MOMENT).answer.text).toContain('How it holds: Said when it applies: when *.html is changed or when a prompt holds "banner".');
    const { text } = propose(ALWAYS).answer;
    expect(text).toContain("How it holds: Always present: every session is given it at its start.");
    expect(text).toContain("It adds 38 characters to what every session carries");
  });

  it("says in the proposal that the person writes a refused sign themselves, and says nothing so of one they do not", () => {
    const onTexts = (word: string): Record<string, unknown> => ({ ...CHECKED, name: `no-${word}`, rule: `Write ${word} nowhere.`, check: { kind: "text", files: ["*.md"], words: [word] }, instead: "Use a plain word." });
    expect(propose(onTexts("heretofore")).answer.text).toMatch(/\n\nYou write yourself what this rule would refuse: "heretofore" in 1 of your 1 message, on 1 day, last on \d{4}-\d\d-\d\d\.\n/);
    const { text } = propose(onTexts("whereupon")).answer;
    expect(text).not.toContain("You write yourself");
    expect(text).toContain("Nothing it would refuse stands in them.");
  });

  it("has a command that counts signs by themselves, named in the help, and writes nothing", () => {
    const { status, stdout } = install.runBuiltRaw(install.engineDir, "rules-signs", { words: ["heretofore"] });
    expect({ status, answer: JSON.parse(stdout) as unknown }).toMatchObject({ status: 0, answer: { person: { messages: 1 }, agent: { messages: 0 }, signs: [{ sign: '"heretofore"', person: { messages: 1, days: 1 } }] } });
    expect(install.runBuiltRaw(install.engineDir, "rules-signs", { word: "x" })).toMatchObject({ status: 1, stderr: expect.stringContaining("does not take word") });
    expect(install.runBuiltRaw(install.engineDir, "help", {}).stdout).toMatch(/^ {2}rules-signs {2}/m);
    expect(existsSync(rulesFolder())).toBe(false);
  });

  it("gives the same proposal the same name and mark, and saves it once", () => {
    const first = propose(CHECKED).answer;
    expect(propose(CHECKED).answer).toEqual(first);
    expect(saved()).toHaveLength(1);
  });

  it("says that the past was not tried where it holds nothing", async () => {
    await writeLines(sessionPath(join(install.base, "home", ".claude", "projects"), install.root.replace(/[^A-Za-z0-9]/g, "-"), "past"), []);
    expect(propose(CHECKED).answer.text).toContain("Not tried on past sessions: no session of the past 4 weeks is recorded here.");
  });

  it("refuses a fault with its field, and saves nothing", () => {
    const { status, answer } = propose({ ...CHECKED, check: { kind: "regex" }, reason: "" });
    expect(status).toBe(1);
    for (const field of ["check.kind is an unknown check", "reason is missing"]) expect(answer.error).toContain(field);
    expect(propose("a rule").status).toBe(1);
    expect(saved()).toEqual([]);
  });

  it("is the only way to save a rule", () => {
    const { status, stderr } = install.runBuiltRaw(install.engineDir, "proposal-save", { kind: "rule", input: { trial: "It would have caught nothing." } });
    expect({ status, stderr }).toEqual({ status: 1, stderr: expect.stringContaining("rules-propose") });
  });
});

describe("a rule much like one that is there", () => {
  beforeEach(() => keepRule("short-answers", "rule: Answer in four sentences or fewer.\nlevel: always"));

  it("is refused with the rule's name, and taken with how it differs, which the person is shown", () => {
    const refused = propose(ALWAYS);
    expect(refused.status).toBe(1);
    expect(refused.answer.error).toContain("short-answers");
    const { text } = propose({ ...ALWAYS, "how-it-differs": "This one is for the phone." }).answer;
    expect(text).toContain('Much like it is kept already:\n- short-answers, of main: "Answer in four sentences or fewer."');
    expect(text).toContain("How this one differs: This one is for the phone.");
  });
});

describe("a change of a rule", () => {
  beforeEach(() => keepRule("no-forced-install", "rule: Install packages without forcing.\nlevel: checked\ncheck: { kind: command, program: npm, subcommands: [install], options: [--force] }\nacts: refuse\ninstead: Run it plain."));

  it("shows both versions, what it loosens and what the trial newly catches or lets through", () => {
    const { status, answer } = propose({ changes: "no-forced-install", check: { kind: "command", program: "npm", subcommands: ["install"], options: ["--global"] }, acts: "ask", ...GIVEN });
    expect(status).toBe(0);
    for (const part of [
      "Change the rule no-forced-install of the workspace main.",
      "The rule: Install packages without forcing.",
      "How it holds, until now: Checked by code: it refuses a run of npm install with --force.",
      "How it holds, from now on: Checked by code: it asks you about a run of npm install with --global.",
      "This loosens it: what was refused is asked.",
      "What it checks is not the same",
      "Newly caught by the change: 1.",
      "No longer caught: 1.",
    ])
      expect(answer.text).toContain(part);
    expect(readFileSync(join(rulesFolder(), "no-forced-install.md"), "utf-8")).toContain("--force");
  });

  it("shows a rule that goes, with what would no longer be caught", () => {
    const { text } = propose({ changes: "no-forced-install", "taken-away": true, ...GIVEN }).answer;
    for (const part of ["Take away the rule no-forced-install of the workspace main.", "This loosens it: the rule is taken away.", "Its file, which goes: workspaces/main/memory/rules/no-forced-install.md", "As the rule is now:\nIt would have refused 1 step"]) expect(text).toContain(part);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWN_FIELDS, RECORD_FIELDS } from "../rules/birth";
import { EVENT_KINDS } from "../rules/events";
import { NOTE_KINDS } from "../rules/follow";
import { HOOK_TEXT_LIMIT } from "../rules/moments";
import { keepQuestion } from "../rules/memory-guard";
import { PATTERNS } from "../rules/patterns";
import { PROPOSAL_KINDS, proposalText } from "../rules/proposals";
import { trialText } from "../rules/trial";
import { CHECK_VALUES, MOMENT_KINDS } from "../rules/record";

/**
 * The reference and the guide say what holds of the rules on each host and at each level, and every
 * generated init file tells a session without hooks where the sheet of the rules is and how heavy jobs run.
 */

const repo = join(__dirname, "..", "..", "..");
const tools = readFileSync(join(repo, "mcp-server", "TOOLS.md"), "utf-8");

describe("generated init files", () => {
  const INIT_FILES = ["CLAUDE.md", "AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"];

  /** What a session of the host reads: CLAUDE.md loads AGENTS.md through the host's import line; the sheet is generated and not instructions of its own. */
  const readBySession = (file: string): string => {
    const text = readFileSync(join(repo, file), "utf-8");
    const loaded = text
      .split("\n")
      .filter((line) => /^@\S+$/.test(line) && line !== "@.ai/rules.md")
      .map((line) => readFileSync(join(repo, line.slice(1)), "utf-8"));
    return [text, ...loaded].join("\n");
  };

  it.each(INIT_FILES)("%s names the sheet of the rules always present, and no file of core rules", (file) => {
    expect(readBySession(file)).toContain(".ai/rules.md");
    expect(readBySession(file)).not.toContain("CORE.md");
  });

  it.each(INIT_FILES.filter((file) => file !== "CLAUDE.md"))("%s tells a host that loads no file to read the sheet first and act on its lines as they stand", (file) => {
    expect(readBySession(file)).toContain("A host that loads no file by itself reads that sheet before anything else, then the index, and acts on each of its lines as it stands.");
  });

  it("CLAUDE.md imports the sheet and says the start speaks of it only when something is wrong, and gives the rules the sheet does not hold", () => {
    const claude = readFileSync(join(repo, "CLAUDE.md"), "utf-8");
    expect(claude.split("\n")).toContain("@.ai/rules.md");
    expect(claude).toContain("The start of a session gives the rules for the main session alone, which are not in the sheet, and speaks of the sheet only when something is wrong");
  });

  it.each(INIT_FILES)("%s says where the main conversation of a host without the hook reads the rules that are its alone", (file) => {
    expect(readBySession(file)).toContain("the main conversation, and no subagent, runs `node mcp-server/dist/cli.js rules-status '{\"short\":true}'`");
  });

  it.each(INIT_FILES)("%s says heavy jobs run only through heavy-run, in one line", (file) => {
    const naming = readBySession(file).split("\n").filter((line) => line.includes("heavy-run"));
    expect(naming).toHaveLength(1);
    expect(naming[0]).toContain("run only through `node mcp-server/dist/cli.js heavy-run ");
    expect(naming[0]).toContain("never bare");
    expect(naming[0]).toContain("`tests-for`");
  });
});

describe("TOOLS.md § Rules", () => {
  const section = (() => {
    const start = tools.indexOf("## Rules\n");
    expect(start).toBeGreaterThanOrEqual(0);
    return tools.slice(start, tools.indexOf("\n## ", start + 5));
  })();
  const hostRow = (host: string): string => {
    const tableStart = section.indexOf("### Rules by host");
    const row = section.slice(tableStart).split("\n").find((line) => line.startsWith(`| ${host} |`));
    expect(row).toBeDefined();
    return row as string;
  };

  it("gives the form of a rule, each kind of check with an example, the commands and the owner's file", () => {
    for (const field of ["`name`", "`rule`", "`level`", "`for`", "`applies`", "`when`", "`check`", "`acts`", "`instead`", "`lets-through`", "`given-by`"]) expect(section).toContain(`| ${field}`);
    for (const kind of ["command", "path", "step-before", "message", "text", "agent-order"]) expect(section).toMatch(new RegExp(`\\| \`${kind}\` \\|[^\\n]*\\| \`\\{ kind: ${kind}, `));
    for (const heading of ["### rules-set", "### rules-status", "### rules-called", "### The owner's file: rules-settings.yaml"]) expect(section).toContain(heading);
  });

  it("gives each kind of moment with an example", () => {
    for (const kind of MOMENT_KINDS) expect(section).toMatch(new RegExp(`\\| \`${kind}\` \\|[^\\n]*\\| \`when: \\{ [^\\n]*${kind}: `));
  });

  it("names every kind of event, the look after a shell step and the limit of a hook's text with its reason", () => {
    for (const kind of EVENT_KINDS) expect(section).toContain(`\`${kind}\``);
    expect(section).toContain("`rules-after.sh`");
    expect(section).toContain("A file the line does not name is not looked for");
    expect(section).toContain(`within ${HOOK_TEXT_LIMIT.toLocaleString("en-US")} characters, since Claude Code gives the model only about the first 2,000 of a longer one`);
  });

  it("says what the sheet is, what makes it and that it stays on the machine", () => {
    expect(section).toContain("### The sheet: .ai/rules.md");
    for (const phrase of ["has no limit of characters", "`@.ai/rules.md`", "no export holds it", "`workspace-mount`", "`gen-init-files`", "a rule with `for: main-session` is not in it"]) expect(section).toContain(phrase);
  });

  it("gives every field of the status and the account that sums to the files", () => {
    for (const field of ["`rules`", "`byLevel`", "`account`", "`off`", "`unreadable`", "`events`", "`hosts`", "`reach`"]) expect(section).toContain(`| ${field}`);
    expect(section).toContain("`byPlaceAndLevel`");
    expect(section).toContain("the six sum to `files`");
    expect(section).toContain("only the refusal counts as proof");
    for (const place of ["`codebases`: each with whether it has its pointers", "`repositories`: each that was given the hook for commit messages"]) expect(section).toContain(place);
  });

  const part = (heading: string): string => {
    const start = section.indexOf(`### ${heading}\n`);
    expect(start).toBeGreaterThanOrEqual(0);
    const end = section.indexOf("\n### ", start + 5);
    return section.slice(start, end === -1 ? undefined : end);
  };

  it("has each command on the rules that the command line knows, and each kind of saved proposal", () => {
    const help = readFileSync(join(repo, "mcp-server", "src", "cli.ts"), "utf-8");
    const commands = [...help.matchAll(/^ {2}((?:rules-[a-z]+|proposal-save|keep)) {2,}/gm)].map((found) => found[1]);
    expect(commands).toEqual(expect.arrayContaining(["proposal-save", "keep", "rules-propose", "rules-note", "rules-set", "rules-status", "rules-called"]));
    const headings = section.split("\n").filter((line) => line.startsWith("### ")).join(" ");
    for (const command of commands) expect(headings).toContain(command);
    for (const kind of Object.keys(PROPOSAL_KINDS)) expect(part("proposal-save and keep")).toContain(`| \`${kind}\` |`);
    for (const phrase of ["`name`", "`mark`", "`text`", "`keep`", "**The old forms.**", "changed after it was shown"]) expect(part("proposal-save and keep")).toContain(phrase);
  });

  it("gives the fields of a proposed rule as the code takes them, the likeness and what the trial keeps and never keeps", () => {
    const propose = part("rules-propose");
    for (const field of [...RECORD_FIELDS, ...OWN_FIELDS, "changes", "taken-away"]) expect(propose).toContain(`\`${field}`);
    for (const phrase of ["at least half the words of the shorter line", "the past four weeks' sessions on this machine", "never the step's other words", "Where it was not tried the text says so and why"]) expect(propose).toContain(phrase);
    for (const what of NOTE_KINDS) expect(part("rules-note")).toContain(`\`${what}\``);
  });

  it("gives every field of the weak signs as the code takes them, how they are counted and that a showing refuses nothing", () => {
    const weak = part("Weak signs");
    const { weak: weakField } = CHECK_VALUES.text.shape;
    for (const field of Object.keys(weakField.unwrap().shape)) expect(weak).toMatch(new RegExp(`^\\|[^|]*\`${field}\``, "m"));
    for (const phrase of ["Weak signs refuse nothing", "from one heading to the next", "Only what the step adds counts", "`sources.weak` is required", "**A showing**", "Each showing is one `said` line", "A step that waits for the person's yes shows no weak signs"]) expect(weak).toContain(phrase);
  });

  it("lists every named pattern with what it finds and its source, as the code has them", () => {
    const rows = part("The named patterns").split("\n").filter((line) => line.startsWith("| `")).map((line) => line.replace(/`/g, ""));
    expect(rows).toEqual(Object.entries(PATTERNS).map(([name, { finds, source }]) => `| ${name} | ${finds} | ${source} |`));
  });

  it("says what a trial tells of the person's own words, and what counts as theirs", () => {
    for (const phrase of ["**The person's own words.**", "comes first, with the advice to propose it as a weak one or to leave it out", "is the person's to decide"]) expect(part("rules-propose")).toContain(phrase);
    for (const phrase of ["when the host recorded that a person typed it", "without what was pasted into it, its fenced blocks, its quoted lines and the lines an agent wrote earlier", "No word of a message is given"]) expect(part("rules-signs")).toContain(phrase);
  });

  it("says each figure of the status, each proposal made of them and what code cannot see", () => {
    const status = part("rules-status");
    for (const figure of ["applied", "said", "refused", "asked", "broken", "cannotJudge", "failed", "refusedAgain", "saidInTheWay", "saidBroken", "stronger", "not-held-by-code", "in-the-way", "silent"]) expect(status).toContain(`\`${figure}\``);
    expect(status).toContain("Code does not see a step that a check looked at and let through");
    expect(status).toContain("Nothing changes a level by itself");
  });

  it("says what happens to a slip in a message, where the hook for commit messages goes, and what every codebase is given", () => {
    for (const phrase of ["`conversation: true`", "`rules-turn.sh`", "nothing is written again", "a subagent's report"]) expect(part("A rule on the conversation")).toContain(phrase);
    for (const phrase of ['"kind":"repository-hook"', "`take-out`", "`commit-msg.before-duncan`", "`--no-verify`"]) expect(part("The hook for commit messages")).toContain(phrase);
    for (const phrase of ["`CLAUDE.local.md`", "`.claude/settings.local.json`", "`info/exclude`", "They hold no rule's line", "with no question for each"]) expect(part("The pointers in every codebase")).toContain(phrase);
  });

  it("says for each host which levels hold, which are words and what was tested", () => {
    expect(hostRow("Claude Code")).toMatch(/^\| Claude Code \| Held: [^|]+ \| Held: [^|]+ \| Held: [^|]+ \| Yes: [^|]+ \| Yes: [^|]+ \| Held where the person put the hook: [^|]+ \| tested with the installed command line against a stand-in/);
    for (const host of ["Gemini CLI", "Cursor", "Codex", "GitHub Copilot"]) expect(hostRow(host)).toMatch(/^\| [^|]+ \| No: words in [^|]+ \| No \| Words: [^|]+ `\.ai\/rules\.md` first \| No \| No: `rules-status` \| Held where the person put the hook: [^|]+ \| not tested \|$/);
    expect(hostRow("Claude Code")).toContain("Weak signs are shown by the first two, and those of a message at the next prompt; they refuse nothing");
    for (const host of ["Gemini CLI", "Cursor", "Codex", "GitHub Copilot"]) expect(hostRow(host)).toContain("weak signs are shown to nobody");
    expect(section).toContain("only after a real session on that host has shown the injection reaching the model");
    expect(section).toContain("One started in a codebase by mistake has the pointers on Claude Code, and nothing of the rules on the others.");
  });

  it("gives the rules always present no limit, and no table of how core rules reach a session", () => {
    expect(tools).not.toContain("### Memory by host");
    expect(tools).not.toContain("core rules 3,000");
    expect(tools).not.toContain("core rules over budget");
  });
});

describe("TOOLS.md on text work", () => {
  const entry = (command: string): string => {
    const start = tools.indexOf(`\n## ${command}\n`);
    return tools.slice(start, tools.indexOf("\n## ", start + 4));
  };

  it("gives the field of a plan and of a task, the remark of the review and what the claim hands over", () => {
    expect(entry("create-plan").match(/^\| `textWork` \|/gm)).toHaveLength(2);
    for (const phrase of ["`**Text work**:`", "`text-work-undeclared`", "blocks nothing"]) expect(entry("create-plan")).toContain(phrase);
    for (const phrase of ["`writingGuide`", "`domains/it/writing.md`", "`path`", "`text`", "`fault`", "holds no line of it"]) expect(entry("claim-task")).toContain(phrase);
  });
});

describe("the guide to rules", () => {
  const guide = readFileSync(join(repo, "docs", "guides", "rules.md"), "utf-8");

  it.each([
    ["the three levels and how to choose", "## Three levels, and how to choose"],
    ["what a checked rule does", "## What a checked rule does"],
    ["what a session is given and when", "## What a session is given, and when"],
    ["what a session says at its start and what to do", "## What a session says at its start, and what to do"],
    ["what is asked and how it looks", "## What you are asked, and how it looks"],
    ["how to give a rule", "## Giving a rule in your own words"],
    ["how to take a rule apart", "## Taking apart a rule that names no way to recognise it"],
    ["how to move the rules of before", "## Moving the rules you have"],
    ["how to see whether the rules are followed", "## Whether your rules are followed"],
    ["what happens after a slip", "## A slip in the conversation"],
    ["the hook for commit messages", "## The check git makes of a commit message"],
    ["where a session belongs", "## A session belongs at the root"],
    ["how to turn a rule off", "## Turning a rule off"],
    ["what is not held", "## What is not held"],
  ])("says %s", (_point, heading) => {
    expect(guide).toContain(heading);
  });

  it("gives each level with an example", () => {
    const levels = guide.slice(guide.indexOf("## Three levels"), guide.indexOf("## What a checked rule does"));
    for (const level of ["checked", "moment", "always"]) expect(levels).toMatch(new RegExp(`^- \`${level}\`: [^\\n]*Example: `, "m"));
  });

  it("says what a session says when its rules do not hold, and that the person is told before any work", () => {
    for (const phrase of ["The checked rules hold nothing here", "Nothing holds the rules in this session", "tells you before any work"]) expect(guide).toContain(phrase);
  });

  it("names the limits plainly: a codebase with no pointers, a repository inside one, the denials that do not reach it, a rule that is only said, a message in the middle of a turn, a file a script writes without naming it, a failed step, a command that hides what it does, a program outside the host, a host with no hooks", () => {
    for (const phrase of [
      "a codebase that could not be given the two files that lead to the root",
      "a session started in a repository that lies inside a codebase",
      "the root's permission denials, such as the one on reading a file with secrets",
      "weak signs in a text that a script wrote and the line did not name",
      "what would be said beside a step that waits for your yes",
      "what another program does by itself",
      "your words outside the records of Claude Code on this machine",
      "a rule always present that you keep in a session of the console: it is kept, and reaches the sheet at the next start of a session outside the console",
      "a rule that is only said: code does not see whether the agent did what it says",
      "a message in the middle of a turn: a slip is seen when the turn ends",
      "neither is a subagent's report",
      "a file a script writes without the line naming it",
      "the look after a shell step that failed",
      "a command that hides what it does",
      "a program run outside the host",
      "a host that runs no hooks",
    ])
      expect(guide).toContain(phrase);
  });

  const ruleFile = (acts: string): string =>
    `---\nname: no-forced-install\nrule: Install packages without forcing.\nlevel: checked\ncheck: { kind: command, program: npm, subcommands: [install], options: [--force] }\nacts: ${acts}\ninstead: Run npm install and read what it says.\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy.\n`;
  const places = { rootDir: repo, engineDir: repo };
  const file = "workspaces/home/memory/rules/no-forced-install.md";

  it("shows the question for a new rule, and for a change, as the code words it", () => {
    const hit = (day: string) => ({ day, step: "Bash", about: "npm install", on: "npm install with the option --force" });
    const trial = trialText({
      span: { from: "2026-11-18", weeks: 4, sessions: 12, steps: 840, unread: 0 },
      outcome: { level: "checked", acts: "refuse", count: 2, weeks: [0, 0, 1, 1], sessions: 2, cannotJudge: 0, hits: [hit("2026-12-14"), hit("2026-12-04")] },
    });
    const asked = proposalText({ kind: "rule", input: { place: "home", file, text: ruleFile("refuse"), reason: "Two forced installs broke the lock file last week. (given by operator on 2026-12-16)", trial } }, places);
    const run = { run: { path: "/home/you/duncan/duncan" }, input: '{"name":"rule-no-forced-install","mark":"3f0c...","approved":true}' } as Parameters<typeof keepQuestion>[1];
    expect(guide).toContain(`\n\`\`\`\n${keepQuestion(asked, run, "/home/you/duncan")}\n\`\`\`\n`);
    const change = proposalText({ kind: "rule", input: { place: "home", file, was: ruleFile("refuse"), text: ruleFile("ask"), reason: "One old project needs it now and then. (given by operator on 2026-12-20)", loosens: "what was refused is asked", trial: "" } }, places);
    expect(guide).toContain(`\n\`\`\`\n${change.trimEnd()}\n\`\`\`\n`);
  });

  it("shows a rule taken apart into its three parts as the code words it, with the shipped rule as the one that exists", () => {
    const correction = "The correction of 2026-12-10";
    const text = `---
name: plain-release-notes
rule: Release notes say what changed for the reader and do not advertise.
level: checked
check:
  kind: text
  files: ["*/release-notes/*.md"]
  phrases: [game changer]
  weak: { together: 3, words: [exciting, powerful, effortless], phrases: [we are proud], signs: ["!"], times: { "!": 2 } }
acts: refuse
instead: Say what the reader can do now that they could not do before.
sources:
  refused: ["${correction}"]
  weak: ["${correction}", "A guide to release notes, https://example.com/release-notes"]
  judgement: ["${correction}"]
given-by: operator
given-on: 2026-12-10
---

The notes of the last release read like an advertisement.
`;
    const hits = [
      { day: "2026-12-08", step: "Write", about: "docs/release-notes/2.4.md", on: "" },
      { day: "2026-11-27", step: "Edit", about: "docs/release-notes/2.3.md", on: "" },
    ];
    const trial = trialText({
      span: { from: "2026-11-18", weeks: 4, sessions: 12, steps: 840, unread: 0 },
      outcome: { level: "checked", acts: "refuse", count: 0, weeks: [0, 0, 0, 0], sessions: 0, cannotJudge: 0, hits: [], weak: { isAlone: false, steps: { count: 2, weeks: [0, 1, 0, 1], sessions: 2, cannotJudge: 0, hits } } },
      own: { messages: 310, read: 310, leftOut: 0, refused: [{ shown: '"game changer"', messages: 0, days: 0 }], weak: [{ shown: '"powerful"', messages: 4, days: 3, last: "2026-12-09" }], together: 0 },
    });
    const reason = "The notes of the last release read like an advertisement. (given by operator on 2026-12-10)";
    const asked = proposalText({ kind: "rule", input: { place: "home", file: "workspaces/home/memory/rules/plain-release-notes.md", text, reason, trial } }, places);
    expect(guide).toContain(`\n\`\`\`\n${asked.trimEnd()}\n\`\`\`\n`);
    for (const phrase of ["The shipped rule `plain-writing` was made this way", "A sign you write yourself is no sign of a machine's text", "This part refuses nothing"]) expect(guide).toContain(phrase);
  });

  it("gives the order of a move: the release, a new session, then group by group, and back before an older engine", () => {
    const moving = guide.slice(guide.indexOf("## Moving the rules you have"), guide.indexOf("## Whether your rules are followed"));
    const steps = ["1. Take the release, 1.0.16 or later", "2. Start a new session", "3. Move the rules, one group at a time", "4. Should you ever go back to an engine before 1.0.16, take every group back first", "`./duncan rules-move-check`", "Then, for each group:"];
    const positions = steps.map((step) => moving.indexOf(step));
    expect(positions).not.toContain(-1);
    expect([...positions].sort((left, right) => left - right)).toEqual(positions);
    for (const phrase of ["After a no nothing is written", "counts the rules before and after", "begin with the group kept last"]) expect(moving).toContain(phrase);
  });

  it("says that a rule can be for the main session alone", () => {
    for (const phrase of ["to the main session alone", "`for: main-session`", "they are given the sheet and not these"]) expect(guide).toContain(phrase);
  });

  it("says that one yes is enough and from when it holds, that the person's word counts, and that nothing moves by itself", () => {
    for (const phrase of ["**One yes puts it in force**, from the very next step on", "After a no nothing is written", "Not tried on past sessions", "**Your word counts.**", "never your words", "Nothing moves by itself", "It does not write the message again", "To take it out again", "You are asked nothing for them"]) expect(guide).toContain(phrase);
    for (const figure of ["**Applied**", "**Said**", "**Broken**", "**In the way**"]) expect(guide).toContain(figure);
    expect(guide).toContain("`/rules`");
  });

  it("gives the commands", () => {
    for (const phrase of ["./duncan rules-set '{\"action\":\"off\"", "./duncan rules-status '{}'", "`rules-called`"]) expect(guide).toContain(phrase);
  });

  it("is written without em dashes", () => {
    expect(guide).not.toContain("—");
  });
});

describe("the sandbox's guide", () => {
  it("names the record of the rules guard as one more a session may write, and the owner's file as one it may not", () => {
    const sandbox = readFileSync(join(repo, "docs", "guides", "sandbox.md"), "utf-8");
    const records = sandbox.slice(sandbox.indexOf("## Duncan's records"), sandbox.indexOf("## A trial"));
    expect(records).toContain("`assistant/rules/events.jsonl`, the record of what the rules guard refused, asked, said or could not judge and of the breaches found after a step");
    expect(records).toContain("the rest of `assistant/rules/` stays read-only");
    expect(records).toContain("`rules-settings.yaml`");
  });
});

describe("the agents' rules on what the hooks say", () => {
  const rules = readFileSync(join(repo, "domains", "it", "agent-rules.md"), "utf-8");
  const said = (() => {
    const start = rules.indexOf("- **What the rules say is acted on.**");
    expect(start).toBeGreaterThanOrEqual(0);
    return rules.slice(start, rules.indexOf("\n- **", start + 5));
  })();
  const source = (...path: string[]): string => readFileSync(join(repo, ...path), "utf-8");

  it.each([
    ["a rule said beside a step", "Rules that apply now; act on each at this step:", source("mcp-server", "src", "rules", "moments.ts"), "act on it at that step"],
    ["the names of rules that did not fit", "More rules apply here than fit in this message; read each file before you go on:", source("mcp-server", "src", "rules", "moments.ts"), "read each file, or run the command it gives"],
    ["a text found wrong after a step", "The step just done wrote into a file what a rule forbids.", source("mcp-server", "src", "rules", "after.ts"), "put it right at once"],
    ["a start that says the checked rules hold nothing", "he checked rules hold nothing here: ", source("mcp-server", "src", "rules", "status.ts"), "tell the person before any work"],
    ["a slip in the last message", "Your last message to the person broke a rule on how you write to them. Do not write that message again; the rule holds from this message on:", source("mcp-server", "src", "rules", "moments.ts"), "keep to the rule from this answer on"],
    ["weak signs in what a step writes", "Signs that mean something only together stand together in what this step writes.", source("mcp-server", "src", "rules", "weak.ts"), "read that section again before you call the work finished"],
    ["weak signs in the last message", "Your last message to the person held several signs that mean something only together.", source("mcp-server", "src", "rules", "moments.ts"), "no breach either"],
    ["a start below the root", "and not at Duncan's root", source(".claude", "hooks", "load-memory.sh"), "tell the person before any work that the session belongs at the root"],
    ["a start whose engine cannot run", "Nothing holds the rules in this session: ", source(".claude", "hooks", "load-memory.sh"), "tell the person before any work"],
  ])("knows %s, in the words the agent is shown, and what to do with it", (_case, words, code, act) => {
    expect(code).toContain(words);
    expect(said).toContain(words);
    expect(said).toContain(act);
  });

  it("names the command that lists the rules not named", () => {
    expect(said).toContain("`rules-called`");
  });

  it.each([
    ["how anything is kept", "- **The memory is guarded.**", ["`proposal-save`", "`keep`", "Do not ask for a yes in the conversation first and again at the question", "The old forms, `apply-proposal`, `promote`, `retire` and `rules-set` with their whole input, are refused to you"]],
    ["how a rule is proposed", "- **A correction that is a rule becomes one record.**", ["`rules-propose`", "First look whether a rule says it already", "the strongest level that can hold it", "Never write a rule's file", "the person answers there, once"]],
    ["how a rule that nobody can check is taken apart", "- **A rule that names no way to recognise it is taken apart first.**", ["do not guess its signs", "(`weak`)", "Each part names its source in `sources`", "`rules-signs`"]],
    ["what becomes of a sign the person uses", "- **A sign the person writes themselves is never proposed as refused**", ["unless they say so", "propose it as a weak sign or leave it out", "You write yourself what this rule would refuse: "]],
    ["how the rules of before are moved", "- **The rules an install keeps from before are moved by the move's commands.**", ["`rules-move-check`", "`rules-move-save`", "`rules-move-back`", "one group", "only when the person asks", "Never move a rule by a write"]],
    ["what is done with the person's word on a rule", "- **What the person says of a rule is noted.**", ["`rules-note`", "`in-the-way`", "`broken`", "`looked-at`", "write nothing of what they said", "you change none"]],
  ])("says %s", (_what, opening, phrases) => {
    const start = rules.indexOf(opening);
    expect(start).toBeGreaterThanOrEqual(0);
    for (const phrase of phrases) expect(rules.slice(start, rules.indexOf("\n- **", start + 5))).toContain(phrase);
  });

  it("quotes the trial on a sign the person uses in the words of the code", () => {
    expect(source("mcp-server", "src", "rules", "trial.ts")).toContain("You write yourself what this rule would refuse: ");
  });

  it("has the generated init files name the new commands and no old one as the way to keep", () => {
    for (const file of ["AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"]) {
      for (const command of ["`proposal-save`", "`keep`", "`rules-propose`"]) expect(source(file)).toContain(command);
      expect(source(file)).not.toContain("`apply-proposal`");
    }
  });
});

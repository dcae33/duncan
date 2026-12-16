import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OWN_FIELDS, RECORD_FIELDS } from "../rules/birth";
import { EVENT_KINDS } from "../rules/events";
import { NOTE_KINDS } from "../rules/follow";
import { HOOK_TEXT_LIMIT } from "../rules/moments";
import { keepQuestion } from "../rules/memory-guard";
import { PROPOSAL_KINDS, proposalText } from "../rules/proposals";
import { trialText } from "../rules/trial";
import { MOMENT_KINDS } from "../rules/record";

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

  it("CLAUDE.md imports the sheet and says the start speaks of it only when something is wrong", () => {
    const claude = readFileSync(join(repo, "CLAUDE.md"), "utf-8");
    expect(claude.split("\n")).toContain("@.ai/rules.md");
    expect(claude).toContain("The start of a session speaks of it only when something is wrong");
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
    for (const field of ["`name`", "`rule`", "`level`", "`applies`", "`when`", "`check`", "`acts`", "`instead`", "`lets-through`", "`given-by`"]) expect(section).toContain(`| ${field}`);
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
    for (const phrase of ["has no limit of characters", "`@.ai/rules.md`", "no export holds it", "`workspace-mount`", "`gen-init-files`"]) expect(section).toContain(phrase);
  });

  it("gives every field of the status and the account that sums to the files", () => {
    for (const field of ["`rules`", "`byLevel`", "`account`", "`off`", "`unreadable`", "`events`", "`hosts`", "`reach`"]) expect(section).toContain(`| ${field}`);
    expect(section).toContain("`byPlaceAndLevel`");
    expect(section).toContain("the five sum to `files`");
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
    expect(section).toContain("only after a real session on that host has shown the injection reaching the model");
    expect(section).toContain("One started in a codebase by mistake has the pointers on Claude Code, and nothing of the rules on the others.");
  });

  it("gives the rules always present no limit, and no table of how core rules reach a session", () => {
    expect(tools).not.toContain("### Memory by host");
    expect(tools).not.toContain("core rules 3,000");
    expect(tools).not.toContain("core rules over budget");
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
    ["what is done with the person's word on a rule", "- **What the person says of a rule is noted.**", ["`rules-note`", "`in-the-way`", "`broken`", "`looked-at`", "write nothing of what they said", "you change none"]],
  ])("says %s", (_what, opening, phrases) => {
    const start = rules.indexOf(opening);
    expect(start).toBeGreaterThanOrEqual(0);
    for (const phrase of phrases) expect(rules.slice(start, rules.indexOf("\n- **", start + 5))).toContain(phrase);
  });

  it("has the generated init files name the new commands and no old one as the way to keep", () => {
    for (const file of ["AGENTS.md", "GEMINI.md", ".cursorrules", ".github/copilot-instructions.md"]) {
      for (const command of ["`proposal-save`", "`keep`", "`rules-propose`"]) expect(source(file)).toContain(command);
      expect(source(file)).not.toContain("`apply-proposal`");
    }
  });
});

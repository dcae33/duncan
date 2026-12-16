import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EVENT_KINDS } from "../rules/events";
import { HOOK_TEXT_LIMIT } from "../rules/moments";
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
  });

  it("says for each host which levels hold, which are words and what was tested", () => {
    expect(hostRow("Claude Code")).toMatch(/^\| Claude Code \| Held: [^|]+ \| Held: [^|]+ \| Held: [^|]+ \| Yes: [^|]+ \| Yes: [^|]+ \| tested with the installed command line against a stand-in/);
    for (const host of ["Gemini CLI", "Cursor", "Codex", "GitHub Copilot"]) expect(hostRow(host)).toMatch(/^\| [^|]+ \| No: words in [^|]+ \| No \| Words: [^|]+ `\.ai\/rules\.md` first \| No \| No: `rules-status` \| not tested \|$/);
    expect(section).toContain("only after a real session on that host has shown the injection reaching the model");
    expect(section).toContain("a session started in a folder below it, such as a codebase, gets none of the root's instructions");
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

  it("names the limits plainly: a session below the root, a file a script writes without naming it, a failed step, a command that hides what it does, a program outside the host, a host with no hooks", () => {
    for (const phrase of [
      "a session started in a folder below the root, such as a codebase: it gets none of the root's instructions, the rules among them",
      "a file a script writes without the line naming it",
      "the look after a shell step that failed",
      "a command that hides what it does",
      "a program run outside the host",
      "a host that runs no hooks",
    ])
      expect(guide).toContain(phrase);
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
    ["a start whose engine cannot run", "Nothing holds the rules in this session: ", source(".claude", "hooks", "load-memory.sh"), "tell the person before any work"],
  ])("knows %s, in the words the agent is shown, and what to do with it", (_case, words, code, act) => {
    expect(code).toContain(words);
    expect(said).toContain(words);
    expect(said).toContain(act);
  });

  it("names the command that lists the rules not named", () => {
    expect(said).toContain("`rules-called`");
  });
});

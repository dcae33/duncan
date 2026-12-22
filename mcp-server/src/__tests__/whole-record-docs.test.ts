import { readFileSync } from "node:fs";
import { join } from "node:path";
import { UNDERWAY_FILE } from "../rules/move-changes";
import { HOOK_VARIABLES } from "../tests-for/run";

/** The reference and the guides say when a whole pass is remembered, how the same tree is judged, what a refused note asks of the person and what stays open. */

const repo = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repo, path), "utf-8");

/** The part of a text from a line that opens it to the next line that opens another. */
function part(text: string, opening: string, next: RegExp): string {
  const at = text.indexOf(opening);
  if (at === -1) return "";
  const rest = text.slice(at + opening.length);
  const end = rest.search(next);
  return opening + (end === -1 ? rest : rest.slice(0, end));
}

const tools = read("mcp-server/TOOLS.md");
const command = (name: string): string => part(tools, `\n## ${name}\n`, /\n## /);
const subsection = (name: string): string => part(tools, `\n### ${name}\n`, /\n###? /);
const paragraph = (text: string, opening: string): string => part(text, `**${opening}`, /\n\*\*|\n##/);

describe("the reference", () => {
  it.each<[string, string[]]>([
    ["runs every time and reads no record", ["heavy-run always runs what it is given and reads no record of what passed"]],
    ["the conditions of a pass that is remembered", [
      "the folder is a package of a project of a mounted workspace",
      "every shard that was planned ran and ended with 0",
      "the files read before the first shard are the same after the last",
      "the build the project's map names for the package is not due",
      "is remembered from its start",
      ...HOOK_VARIABLES.map((name) => `\`${name}\``),
    ]],
    ["what is not remembered", ["names a test file, gives an option such as `-t`, fails, is interrupted or loses a shard is not remembered"]],
    ["the line and the summary's entry", [
      "one line on stderr, in both formats",
      "tests-for and a close do not run it again while the files stay the same",
      "the tests passed, and this is not remembered as a pass of the whole suite: {reason}",
      "`remembered` (`{ package, written, reason }`",
    ]],
  ])("heavy-run: %s", (_fact, phrases) => {
    const text = paragraph(command("heavy-run"), "When a whole pass is remembered.");
    for (const phrase of phrases) expect(text).toContain(phrase);
  });

  it("tests-for: the rule of the same tree, with what it leaves out", () => {
    const text = paragraph(command("tests-for"), "The same tree.");
    for (const phrase of ["tracks or sees as new and does not ignore", "the same content, or the same target for a link, and the same executable bit", "Left out are what git ignores", "what is no file: an empty folder", "Where a state or a record cannot be read, the tests run"]) expect(text).toContain(phrase);
  });

  it("tests-for: the three version fields, versionOnly, and that all is strict", () => {
    const text = paragraph(command("tests-for"), "The version field.");
    for (const phrase of ["does not pick the whole suite", "the top-level `version` of `package.json`", "the top-level `version` of the lock file", "the entry with the empty name under its `packages`", "names it under `versionOnly`", "with `all`, and at the close of a plan, a tree with another version is another tree and the whole suite runs"]) {
      expect(text).toContain(phrase);
    }
    expect(paragraph(command("tests-for"), "The answer.")).toContain("versionOnly");
  });

  it("tests-for: a pass by any of the five ways stands for its readers, and one with a failure for none", () => {
    const text = paragraph(command("tests-for"), "Keeping what passed.");
    expect(text).toContain("A whole pass by any of five ways stands for `tests-for`, the hook at a turn's end and the closes of a task and of a plan");
    expect(text).toContain("also when the failure is judged flaky or broken before");
  });

  it("update-status: a task that changed nothing since its claim runs no tests, and where that cannot be told", () => {
    const text = paragraph(command("update-status"), "A task that changed nothing.");
    for (const phrase of ["runs the verify and no tests", '`provenBy` "nothing in the repositories changed since the task was claimed"', "The tests were not run: nothing in the repositories changed since the task was claimed.", "where the claim kept no tree", "`core.fileMode`", "`core.autocrlf`", "is tested when the plan closes"]) {
      expect(text).toContain(phrase);
    }
  });

  it("complete: the suite is not run again, whichever way it passed", () => {
    expect(paragraph(command("complete"), "The whole suite at the close.")).toContain("whichever of the five ways under `tests-for` ran it");
  });

  it("the move: a refused note, its four reasons and who removes it", () => {
    const text = paragraph(subsection("rules-move-back"), "A note that is refused.");
    expect(text).toContain(UNDERWAY_FILE);
    for (const reason of ["cannot be read as one", "names a file no move writes", "a text the HEAD of the workspace does not hold", "its workspace is not mounted"]) expect(text).toContain(reason);
    expect(text).toContain("nothing is put back and nothing is kept, the note stays");
    expect(text).toContain("The person, not an agent, reads the note");
  });

  it("the rule on the memory: the three places, who may name them and the words of the refusal", () => {
    const text = paragraph(subsection("proposal-save and keep"), "Three places of machine data.");
    for (const place of ["`assistant/rules/move-underway.json`", "`assistant/rules/proposals/`", "`assistant/tests/`"]) expect(text).toContain(place);
    expect(text).toContain("refused and never asked about");
    expect(text).toContain("Duncan's own commands may name the three places in their input");
    expect(text).toContain("is machine data that only Duncan's own commands write");
    expect(read("mcp-server/src/rules/memory-guard.ts")).toContain("is machine data that only Duncan's own commands write");
  });
});

describe("the guide on targeted tests", () => {
  const guide = read("docs/guides/targeted-tests.md");

  it("names the gate as one command and says why it is preferred", () => {
    const gate = part(guide, "\n## The gate\n", /\n## /);
    expect(gate).toContain(`tests-for '{"project":"shop","all":true,"run":true}'`);
    expect(gate).toContain("`heavy-run` of the test script writes the same record");
    expect(gate).toContain("it builds first where the build is due");
    expect(gate).toContain("does not run again what already stands");
  });

  it("says one pass is enough, what the same tree is, and the version alone", () => {
    expect(guide).toContain("None of them runs the suite again on the same tree");
    expect(guide).toContain("the same content, the same target for a link and the same executable bit");
    expect(guide).toContain("a version changed alone does not count");
    expect(guide).toContain("`versionOnly`");
    expect(guide).toContain("closes on its verify, without tests");
  });
});

describe("the guide on rules", () => {
  const guide = read("docs/guides/rules.md");

  it("says what a refused note means and what the person does", () => {
    const moving = part(guide, "\n## Moving the rules you have\n", /\n## /);
    for (const phrase of ["the note of the stopped move was refused", "cannot be read, names a file no move writes, names a text the last commit of the workspace does not hold, or names a workspace that is not mounted", "What to do is yours and not the agent's", "give each file it names the text it had before, then remove the note", "Have the command run again"]) {
      expect(moving).toContain(phrase);
    }
  });

  it("names the three guarded places, a script that reads one, and the state of a claim outside the guard", () => {
    for (const place of ["`assistant/rules/move-underway.json`", "`assistant/rules/proposals/`", "`assistant/tests/`"]) expect(guide).toContain(place);
    expect(guide).toContain("a script that reads one of them by its path is refused, as for the memory");
    expect(guide).toContain("named in the project's state, which lies outside this guard");
  });
});

describe("what stays open", () => {
  it.each([["the reference", tools], ["the guide on rules", read("docs/guides/rules.md")]])("%s names the guard, HEAD and an edit that was not committed in one sentence, and does not play it down", (_name, text) => {
    const sentence = /[^.]*outside the guard a forged note can still[^.]*\./.exec(text)?.[0] ?? "";
    expect(sentence).toContain("guard");
    expect(sentence).toContain("a commit HEAD is made to name");
    expect(sentence).toContain("lose an edit that was not committed");
    expect(text).toContain("whoever can also move HEAD (a branch made or moved, `symbolic-ref`, a write into the `.git` folder)");
    expect(text).toMatch(/on a host that runs no hooks/);
    expect(text).not.toMatch(/(the worst|at worst|at most)[^.]*(forged|note)[^.]*(last commit|HEAD)/i);
  });
});

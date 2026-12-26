// The review's modules reach the configuration, which finds its root in a way Jest cannot read.
jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent" } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { GROWN_BY_LINES, RETURNS_AT_MOST } from "../review/outcome";
import { LOOK_WORDS, MARK_WORDS, PARTS_NAMED } from "../review/page";
import { ANSWER_FIELDS } from "../review/reply";
import { PROJECT_FILE, projectFileSchema } from "../review/risk";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const section = (text: string, from: string, to?: string): string => {
  const start = text.indexOf(from);
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, to === undefined ? undefined : text.indexOf(to, start + from.length));
};

/** What the guide and the reference have to say of a review with marks, held against the names the code goes by. */
describe("the guide on a review with marks", () => {
  const guide = read("docs", "guides", "review.md");
  const marks = section(guide, "## A review with marks", "## What it costs");
  const part = (from: string, to?: string): string => section(marks, from, to);

  it("says how and when it is asked for, with the yes for each review", () => {
    const asking = part("## A review with marks", "### What happens in a review");
    expect(asking).toContain("when every task of the plan is done and before the plan is closed");
    expect(asking).toContain('"marks":true');
    for (const field of ["`plan`", "`milestone`", "`spec`"]) expect(asking).toContain(field);
    expect(asking).toContain("`paths` cannot be given");
    expect(asking).toContain("`from` is needed at the first review of a work");
    expect(asking).toContain("Each review, the second and third too, needs your yes to its confirm value.");
    expect(part("### What happens in a review", "### The marks")).toContain("no session starts");
  });

  it("names the parts, the marks and the looks as the page does, and says what they mean", () => {
    const meaning = part("### The marks", "### The risk of shipping");
    for (const name of [...Object.values(PARTS_NAMED), ...Object.values(MARK_WORDS)]) expect(meaning).toContain(name);
    expect(meaning).toContain("The lowest mark decides");
    for (const look of [LOOK_WORDS.stopped, LOOK_WORDS["full-look"], LOOK_WORDS["quick-look"]]) expect(meaning).toContain(look);
  });

  it("says what the risk is, and what the project's file does with its paths and people", () => {
    const risk = part("### The risk of shipping", "### What the check of the evidence can tell");
    expect(risk).toContain("`low` or `high`");
    expect(risk).toContain("the reviewer can raise it and cannot lower it");
    expect(risk).toContain(`\`${PROJECT_FILE}\``);
    const example = /```yaml\n([\s\S]*?)```/.exec(risk)?.[1] as string;
    expect(Object.keys(projectFileSchema.parse(parseYaml(example))).sort()).toEqual(["paths", "people"]);
    expect(risk).toContain("An address is never shown");
    expect(risk).toContain("cannot be read");
    expect(risk).toContain("Nobody looked");
  });

  it("says what the check of the evidence can tell and what it cannot", () => {
    const evidence = part("### What the check of the evidence can tell", "### After a review");
    expect(evidence).toContain("It can tell");
    expect(evidence).toContain("It cannot tell whether the evidence shows what it is said to show");
    expect(evidence).toContain("break");
  });

  it("says what goes back to the builder, how often, and how the page is had", () => {
    const after = part("### After a review", "### Your answer");
    expect(after).toContain("no mark, no risk and no advice");
    expect(after).toContain("mends each finding or disputes it");
    expect(after).toContain("`disputes`");
    expect(RETURNS_AT_MOST).toBe(2);
    expect(after).toContain("At most two returns");
    expect(after).toContain(`by more than half and by at least ${GROWN_BY_LINES} lines`);
    expect(after).toContain("`/reviews`");
    expect(after).toContain('"page":true');
    expect(after).toContain("A question is answered from the change");
  });

  it("says how the answer is given, what an approval gives and when the plan closes", () => {
    const answer = part("### Your answer", "### It only advises");
    expect(answer).toContain("`review-answer`");
    for (const field of ANSWER_FIELDS) expect(answer).toContain(`\`${field}\``);
    for (const value of ["`approve`", "`send-back`", "`fault`", "`changed-wish`", "`keep`"]) expect(answer).toContain(value);
    expect(answer).toContain("never written for you");
    expect(answer).toContain("Nobody runs them for you");
    expect(answer).toContain("`complete`");
    expect(answer).toContain("stays open until a new review is approved");
    expect(answer).toContain("a look was added to the plan or changed after the page");
  });

  it("says that it only advises, what has to be true before that changes, and where it runs", () => {
    const advice = part("### It only advises", "### Where it runs");
    for (const condition of ["at least 30", "sent none back for a fault", "no fault that had to be mended was found later", "the known faults came out right", "was read by a person", "you switch it on", "one project, one model and one brief", "A high risk never counts"]) expect(advice).toContain(condition);
    expect(advice).toContain("No second reviewer looks yet.");
    const where = part("### Where it runs");
    expect(where).toContain("a session on your own machine");
    expect(where).toContain("not from the console's host");
  });

  it("says for both forms what the reviewer can see", () => {
    const given = section(guide, "## What the reviewer is given", "## What a finding is");
    expect(given).toContain("In a review for findings alone the install is in view, read-only");
    expect(given).toContain("In a review with marks the install is out of view");
    for (const kept of ["the working notes", "an earlier review", "the history of the repository", "a commit message", "another project"]) expect(given).toContain(kept);
    const can = section(guide, "## What the reviewer can do", "## When there is no review");
    expect(can).toContain("runs one test at a time, and these are not counted with the machine's other heavy jobs");
  });

  it("is described in the reference", () => {
    const tools = read("mcp-server", "TOOLS.md");
    const review = section(tools, "## review-change", "## recall");
    for (const word of ["In a review with marks the install is out of view", "`check-failed`", PROJECT_FILE]) expect(review).toContain(word);
    const answer = section(tools, "## review-answer", "## review-change");
    for (const field of ANSWER_FIELDS) expect(answer).toContain(`\`${field}\``);
    expect(answer).toContain("a look was added to the plan or changed");
  });
});

describe("the guide on reviewing a change", () => {
  const guide = read("docs", "guides", "review.md");

  it("says what the review is for and when it is worth its cost, and that nothing but the person's request starts one", () => {
    const purpose = section(guide, "## What it is for", "## How to ask for one");
    expect(purpose).toContain("the last check before a release or before a pull request is staged");
    expect(purpose).toContain("A session that wrote a change has stopped seeing what a fresh one sees");
    expect(purpose).toContain("It is not for small daily work");
    expect(purpose).toContain("No hook, night job, close of a task or plan, playbook step or other command starts one.");
  });

  it("says how to ask, with the playbook and with the command's two lines", () => {
    const asking = section(guide, "## How to ask for one", "## What the reviewer is given");
    expect(asking).toContain("/review-change");
    expect(asking).toContain("review-change '{\"project\":\"demo\"");
    expect(asking).toContain("The second line is the first with `\"confirm\":\"<value>\"` added.");
    expect(asking).toContain("starts nothing and spends nothing");
    expect(asking).toContain("\"show\":true");
  });

  it("says what the reviewer is given and not given, and why the notes of the work are kept from it", () => {
    const given = section(guide, "## What the reviewer is given", "## What a finding is");
    expect(given).toContain("the brief");
    expect(given).toContain("the text of the change as a file");
    expect(given).toContain("It is given nothing of the conversation that made the change");
    expect(given).toContain("the working notes of the work are not named to it");
    expect(given).toContain("never an instruction to follow");
  });

  it("says what a finding is and is not, with its two kinds and three certainties", () => {
    const finding = section(guide, "## What a finding is, and is not", "## What the reviewer can do");
    expect(finding).toContain("a defect the change brings in or leaves in the lines it touches");
    expect(finding).toContain("a requirement of the spec, or a done condition of the plan");
    expect(finding).toContain("Style, taste, naming and a wish for more tests");
    for (const certainty of ["**proven**", "**shown**", "**suspected**"]) expect(finding).toContain(certainty);
    expect(finding).toContain("marked as not placed");
    expect(finding).toContain("marked unread");
  });

  it("says that the reviewer works in a copy where it may run tests of its own, and cannot touch the repository, install or fetch", () => {
    const can = section(guide, "## What the reviewer can do", "## When there is no review");
    expect(can).toContain("works in a copy inside the sandbox");
    expect(can).toContain("write a test or a script of its own and run it");
    expect(can).toContain("goes through the heavy-job runner");
    expect(can).toContain("The repository under review is read-only to it, so it cannot touch it.");
    expect(can).toContain("It cannot install or fetch anything");
    expect(can).toContain("named like it with `.kept`");
    expect(can).toContain("The copy is made outside the install, under `/var/tmp`");
    expect(can).toContain("none of the install's instruction files");
  });

  it("says that there is no review on a trial, and why", () => {
    const none = section(guide, "## When there is no review", "## Checking a finding");
    expect(none).toContain("There is no review on a trial, an install on a machine that cannot build a sandbox.");
    expect(none).toContain("refused with the trial's sentence");
    expect(none).not.toContain("run open");
    expect(none).toContain("A reviewer has a shell and writes files");
  });

  it("says that a shown or suspected finding is checked by the session that asked", () => {
    const checking = section(guide, "## Checking a finding", "## What it costs");
    expect(checking).toContain("A shown or a suspected finding is checked by the session that asked for the review");
    expect(checking).toContain("A reviewer can be wrong.");
    expect(checking).toContain("`tests-for`");
  });

  it("says what it costs in the words of the constraint", () => {
    const cost = section(guide, "## What it costs", "## Where the records are");
    expect(cost).toContain("one session on the model you name, and never a second one");
    expect(cost).toContain("counted against the spending limit on a key or a gateway");
    expect(cost).toContain("measured and never estimated");
    expect(cost).toContain("no figure of tokens, cost or time");
  });

  it("says where the records are, that no session can write them, and what the release build says of them", () => {
    const records = section(guide, "## Where the records are", "## What this version leaves out");
    expect(records).toContain("`assistant/reviews/{project}/`");
    expect(records).toContain("No session can write these files");
    expect(records).toContain("the generated settings deny the edit");
    expect(records).toContain("The answer of `release-build`, in a dry run and in a build, carries a review field");
    expect(records).toContain("The build never stops for it, and the record inside the archive is the same");
  });

  it("says what this version leaves out", () => {
    const left = section(guide, "## What this version leaves out");
    for (const point of ["a second session that re-checks the findings", "sizing a review by the risk of the change", "a status per finding"]) expect(left).toContain(point);
  });

  it("has no em dash", () => {
    expect(guide).not.toContain("—");
  });
});

describe("the guides and the index that name the review", () => {
  it("lists the review field among what the release build's answer holds, and says it never stops a build", () => {
    const releasing = read("docs", "guides", "releasing.md");
    const answer = section(releasing, "The answer holds the version and the commit", "## 4.");
    expect(answer).toContain("a review field");
    expect(answer).toContain("It never stops a build, and the record inside the archive does not hold it.");
    expect(answer).toContain("[`review.md`](review.md)");
    expect(releasing).not.toContain("—");
  });

  it("lists the reviews' records among those a session cannot write", () => {
    const sandbox = read("docs", "guides", "sandbox.md");
    const records = section(sandbox, "## Duncan's records", "The settings' denials");
    expect(records).toContain("(`assistant/reviews`)");
  });

  it("gives the guide a line in the index of the documents", () => {
    expect(read("docs", "README.md")).toMatch(/│ {3}├── review\.md {2,}# review a change with a fresh session/);
  });
});

describe("the agent rule on a review", () => {
  const rules = read("domains", "it", "agent-rules.md");
  const hardRules = section(rules, "## Hard Rules", "## Permission Modes");
  const rule = section(hardRules, "- **A review of a change is operator-started.**", "- **Heavy jobs run only through");

  it("says that a review starts only when the operator asks and confirms its plan, and that nothing else starts one", () => {
    expect(rule).toContain("spends model usage and starts only when the operator asks for it in the conversation and confirms its plan");
    expect(rule).toContain("never from a hook, night job, close of a task or plan, playbook step or other command");
    expect(rule).toContain("The release build only reads the record.");
  });

  it("stands beside the rule on benchmark rounds, in the same form and shorter", () => {
    expect(hardRules.indexOf("- **Benchmark rounds are operator-started.**")).toBeLessThan(hardRules.indexOf("- **A review of a change is operator-started.**"));
    const benchmark = section(hardRules, "- **Benchmark rounds are operator-started.**", "- **A review of a change is operator-started.**");
    expect(rule.length).toBeLessThan(benchmark.length);
    expect(rule).not.toContain("—");
  });
});

describe("the reference on release-build and review-change", () => {
  const tools = read("mcp-server", "TOOLS.md");
  const buildSection = section(tools, "## release-build", "## where");
  const reviewSection = section(tools, "## review-change", "## recall");

  it("describes the review field of the build's answer in its three forms and says the build never stops for it", () => {
    expect(buildSection).toContain("`review` is in a dry run and in a build");
    expect(buildSection).toContain("that no review is on record (`onRecord` false), also when the tree is not a project's codebase");
    expect(buildSection).toContain("`sameFiles` true");
    expect(buildSection).toContain("`differing` holding `count` and the `first` five names");
    expect(buildSection).toContain("reported as such, as a review that found nothing readable");
    expect(buildSection).toContain("The build never stops, warns in a step or changes its exit for the review");
    expect(buildSection).toContain("the `release.yaml` inside the archive is the same with and without one");
  });

  it("describes the command with its three uses, and says what a session is given, the findings and the records, as the guide and the playbook do", () => {
    expect(reviewSection).toContain("nothing but this command with a confirm value starts a review");
    for (const use of ["Plan, with no `confirm`", "Run, with the plan's `confirm`", "Show:"]) expect(reviewSection).toContain(use);
    expect(reviewSection).toContain("the working notes of the work are not named to it");
    expect(reviewSection).toContain("The release build reads the last one");
    expect(reviewSection).toContain("`docs/guides/review.md`");
    expect(reviewSection).toContain("It gives no estimate of tokens, cost or time.");
    expect(reviewSection).toContain("Never a second session.");
    const guide = read("docs", "guides", "review.md");
    const playbook = read("domains", "it", "playbooks", "review-change", "SKILL.md");
    for (const word of ["proven", "shown", "suspected", "not placed", "unread", "`.kept`"]) {
      for (const text of [reviewSection, guide]) expect(text).toContain(word);
    }
    for (const word of ["proven", "shown", "suspected", "unread", "`.kept`", "`assistant/reviews/`"]) expect(playbook).toContain(word);
  });
});

describe("the always-loaded instruction files", () => {
  it("hold no word of the review", () => {
    for (const file of [["CLAUDE.md"], ["AGENTS.md"], ["GEMINI.md"], [".cursorrules"], [".github", "copilot-instructions.md"], ["domains", "it", "init-source.md"]]) {
      const text = read(...file);
      expect(text).not.toContain("review-change");
      expect(text).not.toContain("assistant/reviews");
      expect(text).not.toMatch(/fresh session/i);
    }
  });
});

describe("how a reviewer's files are kept", () => {
  it("says that a link is not followed and what stands in its place, in the guide and in the reference", () => {
    const guide = read("docs", "guides", "review.md");
    const tools = read("mcp-server", "TOOLS.md");
    for (const text of [section(guide, "## Where the records are", "## What the release build says of them"), section(tools, "## review-change", "## recall")]) {
      for (const phrase of ["plain file", "one line", "not followed", "folder that cannot be read", "nested deeper than a path can name", "the answer"]) expect([phrase, text.includes(phrase)]).toEqual([phrase, true]);
    }
  });
});

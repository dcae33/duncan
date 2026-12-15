import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (...segments: string[]): string => readFileSync(join(repoRoot, ...segments), "utf-8");

const section = (text: string, from: string, to?: string): string => {
  const start = text.indexOf(from);
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, to === undefined ? undefined : text.indexOf(to, start + from.length));
};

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

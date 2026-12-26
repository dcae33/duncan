// The review's modules reach the configuration, which finds its root in a way Jest cannot read.
jest.mock("../config.js", () => ({ config: { rootDir: "/nonexistent" } }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { ANSWER_FIELDS } from "../review/reply";

const repoRoot = join(__dirname, "..", "..", "..");
const playbook = readFileSync(join(repoRoot, "domains", "it", "playbooks", "review-change", "SKILL.md"), "utf-8");
const frontmatter = parseYaml(playbook.slice(4, playbook.indexOf("\n---", 4))) as Record<string, unknown>;

const section = (from: string, to?: string): string => playbook.slice(playbook.indexOf(from), to === undefined ? undefined : playbook.indexOf(to));

describe("the review-change playbook", () => {
  it("carries the playbook frontmatter, with its class and the reason for it", () => {
    expect(frontmatter.name).toBe("review-change");
    for (const field of ["description", "argument-hint", "classification-reason"]) {
      expect(typeof frontmatter[field]).toBe("string");
    }
    expect(frontmatter.classification).toBe("judgement");
  });

  it("says when it is for and that nothing starts it but the person's request", () => {
    expect(playbook).toContain("the last check before a release or before a pull request is staged");
    expect(playbook).toContain("It is not for small daily work.");
    expect(section("## Never automatic", "## Input")).toContain("No hook, night job, close of a task or plan, loop, other skill or agent starts one");
  });

  it("takes the project, the starting point and optionally the spec, plan or milestone, and proposes a starting point when it is missing", () => {
    const input = section("## Input", "## Steps");
    expect(input).toContain("**The project**");
    expect(input).toContain("**The point the change starts from**");
    expect(input).toContain("the project's last release tag, or the branch a pull request would go to");
    expect(input).toContain("**Optionally the spec, the plan or the milestone**");
  });

  it("asks for the model and never chooses one", () => {
    const step = section("1. **Ask for the model.**", "2. **Plan.**");
    expect(step).toContain("Never choose one for them");
  });

  it("plans, shows the plan in plain language with no estimate, and stops when the sandbox is missing", () => {
    const plan = section("2. **Plan.**", "4. **Wait for the person's yes.**");
    expect(plan).toContain("review-change '{\"project\"");
    expect(plan).not.toContain("confirm\":\"<");
    expect(plan).toContain("there is no review without the sandbox");
    expect(plan).toContain("Say that nothing has started.");
    for (const point of ["the repository", "whether uncommitted work is part of it", "the files and the lines added and removed", "the documents it is given", "the model and the kind of sign-in"]) {
      expect(plan).toContain(point);
    }
    expect(plan).toContain("Give no estimate of tokens or cost");
  });

  it("waits for a yes in the conversation, and a yes given earlier does not count", () => {
    const wait = section("4. **Wait for the person's yes.**", "5. **Run.**");
    expect(wait).toContain("Only an explicit yes in the conversation");
    expect(wait).toContain("A yes given earlier, for another change or another model, does not count.");
  });

  it("runs with the confirm value only after the yes, once per yes, in that order", () => {
    expect(playbook.indexOf("2. **Plan.**")).toBeLessThan(playbook.indexOf("4. **Wait for the person's yes.**"));
    expect(playbook.indexOf("4. **Wait for the person's yes.**")).toBeLessThan(playbook.indexOf("5. **Run.**"));
    const run = section("5. **Run.**", "6. **Give the findings");
    expect(run).toContain("Only after that yes");
    expect(run).toContain("\"confirm\":\"<the plan's confirm value>\"");
    expect(run).toContain("One yes runs one review");
  });

  it("gives the findings with links, the proven first, the suspected counted, the kept tests, the measured tokens and the reason of an unread or early end", () => {
    const findings = section("6. **Give the findings", "7. **Ask what to fix.**");
    expect(findings).toContain("The proven findings first, with what the reviewer ran");
    expect(findings).toContain("as a link the person can open");
    expect(findings).toContain("Say how many findings are suspected");
    expect(findings).toContain("Say where the tests the reviewer wrote were kept");
    expect(findings).toContain("Give the measured tokens and how the session ran");
    expect(findings).toContain("`unread` or `ended-early`");
    expect(findings).toContain("do not run it again without being asked");
  });

  it("fixes only on the person's word, checks each finding first, and lists the larger ones", () => {
    const fix = section("7. **Ask what to fix.**", "## Boundaries");
    expect(fix).toContain("On the person's word");
    expect(fix).toContain("each checked against the code first, since a reviewer can be wrong");
    expect(fix).toContain("List the larger ones");
    expect(fix).toContain("A finding that turns out wrong is said to be wrong, with the reason.");
    expect(fix).toContain("through `tests-for`");
  });

  it("ends with its rules: on request only, one review per yes, the records never edited", () => {
    const rules = section("## Boundaries");
    expect(rules).toContain("Only on the person's request; one review per yes.");
    expect(rules).toContain("`assistant/reviews/`, which no session edits");
    expect(rules).toContain("through `tests-for`");
  });

  it("has no em dash", () => {
    expect(playbook).not.toContain("—");
  });
});

describe("the review-change playbook on a review with marks", () => {
  const marks = section("## A review with marks", "## Boundaries");

  it("asks for it when the tasks are done and before the close, with a yes for each review", () => {
    expect(marks).toContain("when every task of the plan is done and before `complete`");
    expect(marks).toContain('review-change \'{"project":"<project>","plan":"<file>","marks":true');
    expect(marks).toContain("Each review, the second and third too, takes its own plan and its own yes");
    expect(marks).toContain("Ask only when the person asks for marks");
  });

  it("carries the findings to the builder with no mark, and at most two returns", () => {
    expect(marks).toContain("no mark, no risk and no advice");
    expect(marks).toContain("mends each or disputes it");
    expect(marks).toContain('"disputes":[{"id":"f1","reason":"<the builder\'s reason>"}]');
    expect(marks).toContain("At most two returns");
  });

  it("gives the page whole, answers a question from the change and has the page of a returned work", () => {
    expect(marks).toContain("Give the page whole");
    expect(marks).toContain("`/reviews`");
    expect(marks).toContain("Answer a question from the change");
    expect(marks).toContain('"page":true');
  });

  it("saves the answer in the person's words, never writes it for them, shows its text and then keeps it", () => {
    const answer = section("### The person's answer", "### After the answer");
    expect(answer).toContain("review-answer '{\"project\"");
    for (const field of ANSWER_FIELDS) expect(answer).toContain(`\`${field}\``);
    expect(answer).toContain("Never write the answer for them");
    expect(answer).toContain("show the `text` it returns as it stands");
    expect(answer).toContain("run the `keep` line, which asks the person");
  });

  it("gives the lines and runs none, closes after an approval and leaves the plan open after a send-back", () => {
    const after = section("### After the answer", "## Boundaries");
    expect(after).toContain("Give them as they stand and run none");
    expect(after).toContain("`complete`");
    expect(after).toContain("stays open until a new review is approved");
    expect(after).toContain("a look was added to the plan or changed");
  });
});

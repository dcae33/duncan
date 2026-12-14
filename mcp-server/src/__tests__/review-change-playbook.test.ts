import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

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

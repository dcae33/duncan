import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(repoRoot, path), "utf-8");
const playbook = read("domains/it/playbooks/what-changed/SKILL.md");

describe("the what-changed playbook", () => {
  it("carries the frontmatter the other playbooks carry", () => {
    const head = playbook.slice(0, playbook.indexOf("\n---", 4));
    for (const field of ["name: what-changed", "description:", "argument-hint:", "classification: judgement", "classification-reason:"]) {
      expect(head).toContain(field);
    }
  });

  it("puts the outcome first and explains in order, not by file name", () => {
    expect(playbook).toContain("**The outcome first.**");
    expect(playbook).toContain("a person who was not there understands");
    expect(playbook).toContain("In the order that explains them");
    expect(playbook).toContain("not by file name");
  });

  it("asks for before and now in a sentence each, a note only where a line would be misread", () => {
    expect(playbook).toContain("**Before and now, a sentence each.**");
    expect(playbook).toContain("**A note only where a line would be misread**");
  });

  it("names the changed lines left out and bans identifiers of the records and unsupported claims", () => {
    expect(playbook).toContain("**Name the changed lines you leave out.**");
    expect(playbook).toContain("Never write a task, requirement, criterion or milestone by its identifier");
    expect(playbook).toContain("**Never claim what the code shown does not support.**");
  });

  it("says where the change starts for a session and for a milestone, and puts several repositories on one page", () => {
    expect(playbook).toContain("**A session**: the commit the work began from");
    expect(playbook).toContain("**A milestone**: the commit before its first change");
    expect(playbook).toContain("one page holds them all");
  });

  it("starts no agent and no model run, and runs the command", () => {
    expect(playbook).toContain("Start no agent and no model run");
    expect(playbook).toContain("node mcp-server/dist/cli.js what-changed '{");
  });

  it("uses no em dash", () => {
    expect(playbook).not.toContain("\u2014");
  });

  it("is in the skills list", () => {
    const list = read("domains/it/playbooks/SKILLS.md");
    expect(list).toContain("- **what-changed** (`skill:what-changed`) [judgement");
  });
});

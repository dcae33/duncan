import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

const repoRoot = join(__dirname, "..", "..", "..");
const playbook = readFileSync(join(repoRoot, "domains", "it", "playbooks", "benchmark", "SKILL.md"), "utf-8");
const frontmatter = parseYaml(playbook.slice(4, playbook.indexOf("\n---", 4))) as Record<string, unknown>;

describe("the benchmark playbook", () => {
  it("carries the playbook frontmatter", () => {
    expect(frontmatter.name).toBe("benchmark");
    for (const field of ["description", "argument-hint", "classification-reason"]) {
      expect(typeof frontmatter[field]).toBe("string");
    }
    expect(frontmatter.classification).toBe("judgement");
  });

  it("plans first and runs only after the operator confirms in the conversation", () => {
    expect(playbook).toMatch(/\*\*Wait for confirmation\.\*\*/);
    expect(playbook).toContain("A request to plan is not a request to run.");
    expect(playbook.indexOf("**Plan.**")).toBeLessThan(playbook.indexOf("**Wait for confirmation.**"));
    expect(playbook.indexOf("**Wait for confirmation.**")).toBeLessThan(playbook.indexOf("**Run.**"));
    expect(playbook).toContain("Only after that confirmation");
  });

  it("states the never-automatic rule", () => {
    expect(playbook).toContain("## Never automatic");
    expect(playbook).toContain("No hook, schedule, loop, other skill or agent starts one");
  });

  it("maps a bare request to the pillar round over the smoke set and names a pillar request", () => {
    expect(playbook).toContain("a bare request means the pillar round over the `smoke` set");
    expect(playbook).toContain('"configs":["pillars"]');
    expect(playbook).toContain("**A named pillar**");
    expect(playbook).toContain('"configs":["full","off-memory"]');
    expect(playbook).toContain('"force":true');
    expect(playbook).not.toContain("later milestone");
  });

  it("shows the run or reused line of each pillar and the estimate before asking, and does not ask when nothing runs", () => {
    const show = playbook.slice(playbook.indexOf("**Show the plan.**"), playbook.indexOf("**Wait for confirmation.**"));
    expect(show).toContain("reused from <round>");
    expect(show).toContain("token estimate");
    expect(show).toContain("do not ask to run it");
  });

  it("reads the round with benchmark-report afterwards and points at the view", () => {
    const report = playbook.slice(playbook.indexOf("**Report.**"));
    expect(report).toContain("benchmark-report");
    expect(report).toContain("/benchmarks/<the plan id>");
    expect(report).toContain("not separable");
    expect(playbook.indexOf("**Run.**")).toBeLessThan(playbook.indexOf("benchmark-report", playbook.indexOf("## Steps")));
  });

  it("says what to do when a round seems stuck, and stops only on the operator's word", () => {
    const stuck = playbook.slice(playbook.indexOf("## If a round seems stuck"), playbook.indexOf("## Boundaries"));
    expect(stuck).toContain("benchmark-status");
    expect(stuck).toContain("benchmark-stop");
    expect(stuck).toContain("only on the operator's word");
  });

  it("offers to queue a confirmed plan for tonight through night-queue, after confirmation and before running", () => {
    expect(playbook.indexOf("**Wait for confirmation.**")).toBeLessThan(playbook.indexOf("**Queue for tonight.**"));
    expect(playbook.indexOf("**Queue for tonight.**")).toBeLessThan(playbook.indexOf("**Run.**"));
    const queue = playbook.slice(playbook.indexOf("**Queue for tonight.**"), playbook.indexOf("**Run.**"));
    expect(queue).toContain("night-queue '{\"action\":\"add\",\"kind\":\"benchmark\",\"planId\"");
    expect(queue).toContain("This starts nothing.");
    expect(queue).toContain("goes stale if the harness commit moves before the night");
    const confirmation = playbook.slice(playbook.indexOf("**Wait for confirmation.**"), playbook.indexOf("**Queue for tonight.**"));
    expect(confirmation).toContain("run it now, queue it for tonight, or neither");
    expect(confirmation).toContain("Only an explicit yes in the conversation");
    expect(playbook).toContain("only if the operator chose to run it now");
  });

  it("keeps the never-automatic rule while allowing the night shift to run only a plan queued with confirmation", () => {
    expect(playbook).toContain("a plan the operator confirmed here and you queued with `night-queue`");
    expect(playbook).toContain("and nothing else");
  });

  it("states the estimate as notional figures and usage from past records, and the guard cap only as a worst case", () => {
    const show = playbook.slice(playbook.indexOf("**Show the plan.**"), playbook.indexOf("**Wait for confirmation.**"));
    expect(show).toContain("notional cost from past records");
    expect(show).toContain("nothing is billed");
    expect(show).toContain("five-hour and weekly limits");
    expect(show).toContain("`guardUsd`");
    expect(show).toContain("a worst case");
    expect(show).toContain("never present it as the cost");
  });

  it("calls benchmark-run without a plan id first and with the plan id second", () => {
    const calls = [...playbook.matchAll(/node mcp-server\/dist\/cli\.js benchmark-run '(.*)'/g)].map((match) => match[1]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain("planId");
    expect(calls[1]).toContain("planId");
  });
});

describe("the report address in the benchmark playbook", () => {
  const section = playbook.slice(playbook.indexOf("## When the operator asks for the report"), playbook.indexOf("## Input"));

  it("is its own section, read before the request is mapped to a round", () => {
    expect(section.length).toBeGreaterThan(0);
    expect(playbook.indexOf("## When the operator asks for the report")).toBeLessThan(playbook.indexOf("## Input"));
    expect(section).toContain("not a request for a round");
  });

  it("gives the console address of the benchmarks page and of one round's page", () => {
    expect(section).toContain("http://localhost:7317/benchmarks");
    expect(section).toContain("http://localhost:7317/benchmarks/<round id>");
  });

  it("says it is a serve page, not a slash command, and offers to start serve when nothing answers", () => {
    expect(section).toContain("`serve`, and not a slash command");
    expect(section).toContain("If nothing answers, say so and offer to start it");
    expect(section).toContain("node mcp-server/dist/cli.js serve '{}'");
  });
});

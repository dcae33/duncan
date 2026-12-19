import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The texts the product ships say that the author proposes the posture with its reason, and that the operator decides. */

const repo = join(__dirname, "..", "..", "..");
const read = (...parts: string[]): string => readFileSync(join(repo, ...parts), "utf-8");
const playbook = read("domains", "it", "playbooks", "plan-review", "SKILL.md");

/** The text under a heading, up to the next heading of the same or a higher level. */
function section(text: string, heading: RegExp): string {
  const match = text.match(heading);
  expect(match).not.toBeNull();
  const at = (match?.index ?? 0) + (match?.[0].length ?? 0);
  const level = (match?.[0].match(/^#+/)?.[0].length ?? 1);
  const rest = text.slice(at);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? rest : rest.slice(0, next);
}

describe("the plan-review playbook", () => {
  const postureStep = (): string => section(playbook, /^### \d+\. Posture \(judgment\)$/m);
  const verdictStep = (): string => section(playbook, /^### \d+\. Verdict$/m);

  it("holds a step on posture after the deterministic checks, which reads the reason against the signs and proposes a level of its own where none was reasoned", () => {
    const step = postureStep();
    expect(playbook.search(/^### \d+\. Posture \(judgment\)$/m)).toBeGreaterThan(playbook.indexOf("### 2. Structural integrity"));
    expect(step).toContain("`posture`");
    expect(step).toContain("signs");
    expect(step).toMatch(/names none of the things the plan touches/);
    expect(step).toMatch(/standard is the usual choice/);
    expect(step).toContain("`posture-unreasoned`");
    expect(step).toMatch(/as your own, not the author's/);
    expect(step).toMatch(/holds nothing back/);
  });

  it("puts the four parts of the question to the operator in their order in the Verdict step, and says the reviewer changes nothing", () => {
    const verdict = verdictStep();
    const parts = ["the posture and where it was declared", "the author's reason in his words, or that there is none", "what the plan touches, by its signs", "your recommendation"];
    const places = parts.map((part) => verdict.indexOf(part));
    for (const place of places) expect(place).toBeGreaterThanOrEqual(0);
    expect([...places].sort((first, second) => first - second)).toEqual(places);
    expect(verdict).toMatch(/one sentence of why/);
    expect(verdict).toMatch(/You never change the plan and never set a posture/);
    expect(verdict).toMatch(/no `posture` entry/);
  });

  it("names the remark among the advisories of the deterministic step and of the rule on remarks, and the posture entry in the answer", () => {
    const deterministic = section(playbook, /^### 1\. Deterministic draft-quality checks \(CLI\)$/m);
    expect(deterministic).toContain("**`posture-unreasoned`**");
    expect(deterministic).toMatch(/`posture` entry/);
    expect(section(playbook, /^## Rules$/m)).toContain("`posture-unreasoned`");
  });
});

const rules = read("domains", "it", "agent-rules.md");
const wordsOf = (text: string): number => text.split(/\s+/).filter((word) => word !== "").length;

/** The words of the agents' rules measured before the sentence on the reason, and the words of that sentence. */
const RULES_WORDS_BEFORE = 8936;
const SENTENCE_WORDS = 32;

describe("the agents' rules on the posture of a plan", () => {
  it("say in one sentence that whoever drafts a plan proposes its posture with the reason, and that the operator decides", () => {
    const controlPosture = section(rules, /^## Control Posture$/m);
    expect(controlPosture).not.toContain("suggest `driver`");
    expect(controlPosture).toContain("`postureReason`");
    expect(controlPosture).toMatch(/the operator decides/);
  });

  it("grow by no more than that sentence", () => {
    expect(wordsOf(rules)).toBeLessThanOrEqual(RULES_WORDS_BEFORE + SENTENCE_WORDS);
  });
});

describe("the guides on posture", () => {
  it("name the reason where the guide on posture lists where a posture is declared", () => {
    expect(section(read("domains", "it", "control-posture.md"), /^## Declaration and precedence$/m)).toContain("`postureReason`");
  });

  it("name the reason and the recommendation in the Planning row of the guide on standard and driver", () => {
    const planning = read("docs", "guides", "standard-vs-driver.md").split("\n").find((line) => line.startsWith("| **Planning** |")) ?? "";
    expect(planning).toContain("`postureReason`");
    expect(planning).toMatch(/recommendation/);
  });
});

describe("the reference of the commands", () => {
  const tools = read("mcp-server", "TOOLS.md");

  it("describes the reason and what create-plan asks, in the entry of create-plan", () => {
    const createPlan = section(tools, /^## create-plan$/m);
    expect(createPlan).toMatch(/^\| `postureReason` \| string \| no \|.*600 characters/m);
    expect(createPlan).toContain("**Posture reason**");
    expect(createPlan).toContain("`postureAsk`");
  });

  it("describes the remark, the signs and the posture entry, in the entry of review-plan", () => {
    const reviewPlan = section(tools, /^## review-plan$/m);
    expect(reviewPlan).toContain("`posture-unreasoned`");
    expect(reviewPlan).toMatch(/a Contracts section/);
    expect(reviewPlan).toMatch(/never a sign/);
    expect(reviewPlan).toMatch(/`posture`: `\{ level, from, reason\?, signs \}`/);
    expect(reviewPlan).toMatch(/an entry of `advisories` never changes it/);
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The agents' rules say how work is done since the list of the workflow's rules was answered:
 * proof and not size, a plan carried to its end, the text of a task holding what the code cannot,
 * control posture in a guide of its own with nothing of it lost, and production changed only by a
 * script that shows first what it would do.
 */

const repo = join(__dirname, "..", "..", "..");
const read = (...parts: string[]): string => readFileSync(join(repo, ...parts), "utf-8");
const rules = read("domains", "it", "agent-rules.md");
const posture = read("domains", "it", "control-posture.md");
const initSource = read("domains", "it", "init-source.md");

/** The bullet of a list that starts with the given words, up to the next line that starts a bullet or a heading. */
function bullet(text: string, start: string): string {
  const at = text.indexOf(start);
  expect(at).toBeGreaterThanOrEqual(0);
  const rest = text.slice(at);
  const end = rest.slice(1).search(/\n(- |#)/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

/** The text under a heading, up to the next heading of the same or a higher level. */
function section(text: string, heading: string): string {
  const at = text.indexOf(`\n${heading}\n`);
  expect(at).toBeGreaterThanOrEqual(0);
  const level = heading.indexOf(" ");
  const rest = text.slice(at + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? rest : rest.slice(0, next);
}

describe("the agents' rules on making a plan", () => {
  it("no longer cut hard work into several plans, nor ask for as much detail as possible", () => {
    expect(rules).not.toContain("Sizing plans for LLM-hard work");
    expect(rules).not.toContain("2026-08-31");
    expect(rules).not.toMatch(/split into multiple plans/i);
    expect(rules).not.toMatch(/as detailed as possible/i);
  });

  it("ask the text of a task for what the code and the records cannot show, with the detail kept for screens", () => {
    const text = bullet(rules, "- **A task's text says what the code and the records cannot");
    for (const part of ["The operator's words", "a choice that was made", "what has to stay", "how done is seen"]) expect(text).toContain(part);
    expect(text).toContain("Work on screens is the exception");
    expect(text).toContain("which views, states and widths are affected");
    expect(text).toContain("A one-line action on a UI task is a plan-review finding.");
  });

  it("cut work where a proof, a decision, a release or another repository lies, and never by a count of files", () => {
    const text = bullet(rules, "- **Where work is cut");
    expect(text).toContain("Never by the number of files or folders");
    expect(text).toContain("a part can be proven by itself and something else builds on it");
    expect(text).toContain("where the operator decides in between");
    expect(text).toContain("A plan ends where a release, a decision of the operator or another repository lies between.");
    expect(text).toContain("holds nothing back");
    expect(rules).not.toMatch(/\b(four|4|three|3) (files|folders)\b/);
  });

  it("say what a proof, an entry of done and the close ask, as the code holds them", () => {
    expect(bullet(rules, "- **`verify` fields are runnable commands that can fail.**")).toContain("whose failure is swallowed");
    expect(bullet(rules, "- **Done-criteria")).toMatch(/a `command`, or a `look`/);
    expect(bullet(rules, "- **A task says which work keeps behaviour.**")).toContain("`behaviour: keeps`");
    const close = bullet(rules, "- **The close runs the proof a second time, without the work.**");
    expect(close).toContain("`kind` and `kindReason`");
    expect(close).toContain("proven once only");
    expect(close).toContain("give the reason for each in the task's notes");
  });

  it("keep the invariants for every plan, run by complete where the plan's done says how it is seen", () => {
    const text = bullet(rules, "- **Invariants are the must-not-break list.**");
    expect(text).toContain("`claim-task` lists them");
    expect(text).toContain("`complete` runs them itself");
    expect(text).toContain("for a plan from before, run them yourself");
    expect(text).toContain("Never complete over a red invariant");
    expect(rules).not.toContain("the CLI never executes them");
  });
});

describe("the agents' rules on how agents work", () => {
  it("give the order to a builder as the goal, done, the proofs, the limits and what must not be touched", () => {
    const text = bullet(rules, "- **The order to a builder**");
    for (const part of ["the goal", "what done means", "the proofs", "the limits", "what must not be touched"]) expect(text).toContain(part);
    expect(text).toContain("how to get there is the builder's");
  });

  it("carry an approved plan to its end, with tasks that are no stops and each stop written with its reason", () => {
    const text = bullet(rules, "- **An approved plan is carried to its end");
    expect(text).toContain("no question at each phase or task");
    expect(text).toContain("stops only for a decision that is the operator's, a limit the operator set, or the handover at the context cap");
    expect(text).toContain("they are no stops");
    expect(text).toContain("Each stop goes into the plan's working notes with its reason.");
  });

  it("leave the starting of several agents to the plan and to whoever runs it", () => {
    const economy = section(rules, "## Agent Economy");
    expect(economy).toContain("An agent that was given a plan or a task starts no agent of its own");
    expect(economy).toContain("whoever runs the plan starts them");
    expect(economy).toContain("A plan that says several agents work at once, and on what, is run that way.");
  });
});

describe("control posture in a guide of its own", () => {
  const moved = [
    "## Levels",
    "## Declaration and precedence",
    "## Decision cards (driver posture)",
    "## Card staleness (premises, warn and supersede)",
    "## Decision classes and the granularity dial",
    "## Slices and steering (review and driver postures)",
    "## Contracts-first and the pre-implementation drift registry (v2)",
    "## Mid-task posture escalation (v2)",
    "## The unsurfaced-decisions audit pass (v2)",
    "## Co-op review and micro-lessons (take-over)",
    "## Event emission and archive",
  ];

  it("holds every part the rules held, and the rules hold none of them", () => {
    for (const heading of moved) expect(posture).toContain(`\n${heading}\n`);
    expect(section(rules, "## Control Posture")).not.toContain("\n### ");
    for (const part of ["Decision cards", "Card staleness", "granularity dial", "Slices and steering", "drift registry", "audit pass", "Co-op review"]) {
      expect(rules).not.toContain(`### ${part}`);
    }
    for (const kind of ["card-opened", "card-answered", "slice-accepted", "steer", "take-over", "lesson-accepted", "plan-drift"]) {
      expect(section(posture, "## Event emission and archive")).toContain(`\`${kind}\``);
    }
    for (const part of ["`checkCardStaleness`", "`structural`", "`full`", "`origin: audit`", "`state/cards/_archive/`", "**accept**", "**steer**", "**take over**"]) {
      expect(posture).toContain(part);
    }
  });

  it("is named by the rules, which say it comes with the claim when a posture other than standard is declared", () => {
    const text = section(rules, "## Control Posture");
    expect(text).toContain("`domains/it/control-posture.md`");
    expect(text).toContain("declares a posture other than `standard`");
    expect(text).toContain("comes with the claim");
    expect(text).toContain("read it yourself for a posture said in the middle of the work");
    expect(text).not.toContain("before its first task");
    expect(text).toContain("State the active posture when starting work on a task");
    expect(text).toContain("continue only on the operator's call");
  });
});

describe("production data", () => {
  it("is changed only by a script that runs first as a dry run and then waits for the operator's yes, in the rules and the init files", () => {
    const rule = bullet(rules, "- **Production is changed only by a script");
    expect(rule).toContain("dry run that shows what it would change and where");
    expect(rule).toContain("the real run waits for the operator's yes");
    expect(rule).toContain("reads its secrets by name and prints neither them nor the data it touches");
    const line = bullet(initSource, "- **Never create, drop or migrate databases**");
    expect(line).toContain("dry run showing what it would change and where");
    expect(line).toContain("the real run waits for the operator's yes");
    expect(line).toContain("prints neither them nor the data it touches");
    expect(read("AGENTS.md")).toContain(line.trim());
  });
});

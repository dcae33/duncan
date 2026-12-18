import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { completeCore } from "../commands/core";
import { type CloseChecked, type CloseChecksDeps, type MilestoneChecksRequest, checkMilestone, planProofs } from "../tasks/close-checks";
import type { RunnerResult } from "../tests-for/run";

/** The end of a plan: what done means is run once on the finished work, and the answer says what proved each part. */

const ok: RunnerResult = { exitCode: 0, output: "" };

function milestoneDeps(answers: Record<string, RunnerResult>): { deps: CloseChecksDeps; ran: string[] } {
  const ran: string[] = [];
  const deps = {
    context: { rootDir: "/root", codebasesDir: "/root/codebases", cliPath: "cli.js" },
    runVerify: async (command: string) => {
      ran.push(command);
      return answers[command] ?? ok;
    },
    runJob: async () => ok,
    scratchDir: "/root/.ai/scratch",
  } as unknown as CloseChecksDeps;
  return { deps, ran };
}

const request = (commands: MilestoneChecksRequest["commands"]): MilestoneChecksRequest => ({ project: "shop", milestone: "prices", files: [], commands });

describe("the checks at the end of a plan", () => {
  it("runs each command of Done When and each invariant once, a shared one once only, and closes when all pass", async () => {
    const { deps, ran } = milestoneDeps({});
    const checked = await checkMilestone(
      request([
        { check: "done-when", command: "npm test -- prices" },
        { check: "invariant", command: "npm run build" },
        { check: "invariant", command: "npm test -- prices" },
      ]),
      deps,
    );
    expect(ran).toEqual(["npm test -- prices", "npm run build"]);
    expect(checked).toMatchObject({ closes: true, message: "Milestone prices closes: done-when and invariant passed." });
  });

  it("keeps the plan open and names the command that fails", async () => {
    const { deps } = milestoneDeps({ "npm test -- prices": { exitCode: 1, output: "" } });
    const checked = await checkMilestone(request([{ check: "done-when", command: "npm test -- prices" }, { check: "invariant", command: "npm run build" }]), deps);
    expect(checked.closes).toBe(false);
    expect(checked.message).toContain("done-when failed (exit 1); run it again with: npm test -- prices");
  });
});

describe("the list the end of a plan answers with", () => {
  it("gives each part of done with what proved it, the tasks proven once only, the kinds said at the close and the tests made weaker", () => {
    const proofs = planProofs(
      [
        { outcome: "a price of three is shown", command: "npm test -- prices" },
        { outcome: "the price list reads well", look: { open: "docs/prices.md", see: "one line per price" } },
        { outcome: "an outcome from before" },
      ],
      {
        "P1.1": { proof: { kind: "new", parts: [{ part: "new", shown: "fails-without", evidence: "fails" }], ranOn: "" } },
        "P1.2": { proof: { kind: "new", parts: [{ part: "new", shown: "once-only", evidence: "the work changed nothing in the project's repositories" }], ranOn: "" } },
        "P1.3": {
          proof: { kind: "keeps", saidAtClose: "a rename only", aim: "second reader", parts: [{ part: "keeps", shown: "kept", evidence: "1 test" }], ranOn: "" },
          weakened: [{ file: "shop/src/__tests__/price.test.ts", what: "test-skipped", detail: "1 test(s) or block(s) newly skipped" }],
        },
      },
      { "P1.3": "the old name is used nowhere" },
    );
    expect(proofs.entries.map((entry) => entry.provenBy)).toEqual([
      "the command passed on the finished work: npm test -- prices",
      "waits for the person: open docs/prices.md; see one line per price",
      "names no command and no look (a plan from before): judged by the person",
    ]);
    expect(proofs.onceOnly).toEqual([{ task: "P1.2", why: "the work changed nothing in the project's repositories" }]);
    expect(proofs.saidAtClose).toEqual([{ task: "P1.3", kind: "keeps", reason: "a rename only" }]);
    expect(proofs.weakened).toEqual([{ task: "P1.3", file: "shop/src/__tests__/price.test.ts", what: "test-skipped", detail: "1 test(s) or block(s) newly skipped" }]);
    expect(proofs.aimsToRead).toEqual([{ task: "P1.3", aim: "the old name is used nowhere" }]);
  });
});

describe("complete", () => {
  const PLAN_BEFORE = "# prices\n\n## Done When\n- the price is three (meets: SC-001)\n\n## Invariants\n\n- npm run build\n\n## Phase 1: One\n\n- task: P1.1\n  name: a\n  files: [codebases/shop/src/price.ts]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n";
  const PLAN_NOW = PLAN_BEFORE.replace("- the price is three (meets: SC-001)\n", "- the price is three (meets: SC-001)\n  - command: npm test -- prices\n");

  async function close(plan: string, tasks = "  P1.1:\n    status: done\n") {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "plan-close-"));
    const dir = join(TEST_ROOT, "domains", "it", "projects", "shop");
    await mkdir(join(dir, "state", "milestones"), { recursive: true });
    await mkdir(join(dir, "plans"), { recursive: true });
    await writeFile(join(dir, "project.md"), "# shop\n");
    await writeFile(join(dir, "plans", "20261201-prices.md"), plan);
    await writeFile(join(dir, "state", "milestones", "prices.yaml"), `milestone: prices\nplan: 20261201-prices.md\ntasks:\n${tasks}`);
    const asked: MilestoneChecksRequest[] = [];
    const checks = {
      task: async (): Promise<CloseChecked> => ({ closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } }),
      milestone: async (given: MilestoneChecksRequest): Promise<CloseChecked> => {
        asked.push(given);
        return { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
      },
    };
    const result = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    await rm(TEST_ROOT, { recursive: true, force: true });
    return { asked, result };
  }

  it("asks the checks to run the plan's commands and answers with the list, for a plan that says how each part is seen", async () => {
    const { asked, result } = await close(PLAN_NOW, "  P1.1:\n    status: done\n    proof:\n      kind: new\n      ranOn: ''\n      parts:\n        - part: new\n          shown: once-only\n          evidence: no codebase\n");
    expect(asked[0].commands).toEqual([{ check: "done-when", command: "npm test -- prices" }, { check: "invariant", command: "npm run build" }]);
    expect(result.proofs).toMatchObject({ entries: [{ outcome: "the price is three", provenBy: "the command passed on the finished work: npm test -- prices" }], onceOnly: [{ task: "P1.1", why: "no codebase" }] });
  });

  it("closes a plan from before as before: no commands run and no list", async () => {
    const { asked, result } = await close(PLAN_BEFORE);
    expect(asked[0].commands).toBeUndefined();
    expect(result.proofs).toBeUndefined();
    expect(result.doneWhen.checklist).toEqual(["- [ ] the price is three (meets: SC-001)"]);
  });
});


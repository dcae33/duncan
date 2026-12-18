import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

let TEST_ROOT = "/nonexistent";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { claimTaskCore, completeCore, updateStatusCore } from "../commands/core";
import { decide } from "../rules/decide";
import { keep, proposalSave } from "../rules/keep";
import type { CloseChecked, CloseChecks } from "../tasks/close-checks";
import { todayDate } from "../utils/history";
import { legacyInstance } from "../workspaces/instance";

/** What only the person can judge waits to the end of a plan, and only the person's yes makes the plan done. */

const TASK = (id: string, blockedBy = "[]") =>
  `- task: ${id}\n  name: a\n  files: [docs/prices.md]\n  owner: lead\n  parallel: false\n  blockedBy: ${blockedBy}\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n`;
const PLAN =
  "# prices\n\n## Done When\n- the price is three (meets: SC-001)\n  - command: npm test -- prices\n" +
  "- the price list reads well (meets: SC-002)\n  - open: docs/prices.md\n  - see: one line per price, cheapest first\n\n" +
  `## Phase 1: One\n\n${TASK("P1.1")}`;

const projectDir = (): string => join(TEST_ROOT, "domains", "it", "projects", "shop");
const statePath = (): string => join(projectDir(), "state", "milestones", "prices.yaml");
const state = async (): Promise<any> => parse(await readFile(statePath(), "utf-8"));
const places = () => ({ rootDir: TEST_ROOT, engineDir: TEST_ROOT, instance: legacyInstance(TEST_ROOT, "it", join(TEST_ROOT, "domains", "it", "projects")) });

let asked: number;
const passing: CloseChecked = { closes: true, message: "", checks: { ran: [], passed: [], failed: [], outside: [] } };
const checks: CloseChecks = {
  task: async () => passing,
  milestone: async () => {
    asked += 1;
    return passing;
  },
};

/** The yes as keep takes it, from the command line the built answer gives. */
const yesOf = (keepLine: string): { name: string; mark: string; approved: boolean } => JSON.parse(/'(.*)'$/.exec(keepLine)?.[1] ?? "{}");

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "waiting-looks-"));
  asked = 0;
  await mkdir(join(projectDir(), "state", "milestones"), { recursive: true });
  await mkdir(join(projectDir(), "plans"), { recursive: true });
  await writeFile(join(projectDir(), "project.md"), "# shop\n");
  await writeFile(join(projectDir(), "state", "meta.yaml"), "version: 2\nlastUpdated: ''\nactiveMilestones: [prices]\n");
  await writeFile(join(projectDir(), "plans", "20261201-prices.md"), PLAN);
  await writeFile(statePath(), "milestone: prices\nplan: 20261201-prices.md\ntasks:\n  P1.1:\n    status: done\n");
});
afterEach(() => rm(TEST_ROOT, { recursive: true, force: true }));

describe("a plan with looks left", () => {
  it("is built and not done once every proof passed: the looks are kept and shown with what to open and see", async () => {
    const result = await completeCore({ project: "shop", milestone: "prices", summaryNotes: "prices shown" }, { checks });
    expect(asked).toBe(1);
    expect(result.outcome).toBe("built");
    expect(result.looks.text).toContain("1. the price list reads well\n   Open: docs/prices.md\n   See there: one line per price, cheapest first");
    expect(result.looks.keep).toMatch(/^\.\/duncan keep '\{"name":"plan-looks-shop-prices","mark":"[0-9a-f]{32}","approved":true\}'$/);
    expect(result.proofs.entries.map((entry: any) => entry.provenBy)).toEqual([
      "the command passed on the finished work: npm test -- prices",
      "waits for the person: open docs/prices.md; see one line per price, cheapest first",
    ]);
    expect((await state()).built).toMatchObject({ looks: [{ outcome: "the price list reads well", open: "docs/prices.md", see: "one line per price, cheapest first" }], summaryNotes: "prices shown" });
    expect(await readFile(join(projectDir(), "state", "meta.yaml"), "utf-8")).toContain("prices");
    expect(existsSync(join(projectDir(), "summary.md"))).toBe(false);
    expect(existsSync(join(projectDir(), "state", "history.yaml"))).toBe(false);
  });

  it("is shown again as it was by a second complete, which runs nothing again and settles nothing", async () => {
    const first = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    const second = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    expect(asked).toBe(1);
    expect(second).toMatchObject({ outcome: "built", looks: first.looks });
    expect((await state()).built.settledOn).toBeUndefined();
  });

  it("is done with the day on the person's yes, and the end lists the looks as seen that day", async () => {
    const built = await completeCore({ project: "shop", milestone: "prices", summaryNotes: "prices shown" }, { checks });
    const kept: any = await keep(yesOf(built.looks.keep), places());
    const today = todayDate();
    expect(kept).toMatchObject({ kind: "plan-looks", result: { outcome: "completed", looks: { settledOn: today } } });
    expect(kept.result.proofs.entries[1].provenBy).toBe(`seen by the person on ${today}: open docs/prices.md; see one line per price, cheapest first`);
    expect(asked).toBe(1);
    const summary = await readFile(join(projectDir(), "summary.md"), "utf-8");
    expect(summary).toContain(`**Completed**: ${today}`);
    expect(summary).toContain(`**Looks**: seen by the person on ${today}`);
    expect(summary).toContain("**Notes**: prices shown");
    expect(await readFile(join(projectDir(), "state", "meta.yaml"), "utf-8")).not.toContain("prices");
    await expect(keep(yesOf(built.looks.keep), places())).rejects.toThrow("kept already");
  });

  it("takes a wish as a task of the same plan, whose proof runs before the looks are shown again", async () => {
    const built = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    await writeFile(join(projectDir(), "plans", "20261201-prices.md"), `${PLAN}\n${TASK("P1.2", "[P1.1]")}`);
    await claimTaskCore({ project: "shop", milestone: "prices", taskId: "P1.2" });
    expect((await state()).built).toBeUndefined();
    await expect(keep(yesOf(built.looks.keep), places())).rejects.toThrow("no longer as it was built");
    await expect(completeCore({ project: "shop", milestone: "prices" }, { checks })).rejects.toThrow("not done");

    await updateStatusCore({ project: "shop", milestone: "prices", taskId: "P1.2", status: "done" }, { checks });
    const again = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    expect(asked).toBe(2);
    expect(again.outcome).toBe("built");
    expect(again.looks.keep).not.toBe(built.looks.keep);
    expect(await keep(yesOf(again.looks.keep), places())).toMatchObject({ result: { outcome: "completed" } });
  });

  it("holds the yes while a wish written into the plan is never claimed, naming it, and writes nothing", async () => {
    const built = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    await writeFile(join(projectDir(), "plans", "20261201-prices.md"), `${PLAN}\n${TASK("P1.2", "[P1.1]")}`);
    const before = await readFile(statePath(), "utf-8");
    await expect(keep(yesOf(built.looks.keep), places())).rejects.toThrow("holds P1.2, added since it was built");
    expect(await readFile(statePath(), "utf-8")).toBe(before);
    await expect(completeCore({ project: "shop", milestone: "prices" }, { checks })).rejects.toThrow("the plan holds P1.2, never claimed");
    expect(existsSync(join(projectDir(), "summary.md"))).toBe(false);
    expect(await readFile(join(projectDir(), "state", "meta.yaml"), "utf-8")).toContain("prices");
  });

  it("a plan whose looks are none closes as done at once", async () => {
    await writeFile(join(projectDir(), "plans", "20261201-prices.md"), PLAN.replace(/- the price list reads well[^]*?cheapest first\n/, ""));
    const result = await completeCore({ project: "shop", milestone: "prices" }, { checks });
    expect(result.outcome).toBe("completed");
    expect(result.looks).toBeUndefined();
  });
});

describe("an agent's try to settle a look", () => {
  const keepLine = async (): Promise<string> => (await completeCore({ project: "shop", milestone: "prices" }, { checks })).looks.keep;
  const decided = (command: string, off: string[] = []) =>
    decide({ tool: "Bash", input: { command }, cwd: TEST_ROOT, session: "s" }, [], { rootDir: TEST_ROOT, home: TEST_ROOT, settings: { off, faults: [] } }).decision;

  it("is put to the person with the looks whole, also with the rule on the memory off", async () => {
    const line = await keepLine();
    for (const off of [[], ["memory-needs-a-yes"]]) {
      expect(decided(line, off)).toMatchObject({ decision: "ask", rules: ["plan-looks"], question: expect.stringContaining("See there: one line per price, cheapest first") });
    }
  });

  it("is refused through heavy-run, where nobody would be asked", async () => {
    const line = await keepLine();
    const wrapped = `./duncan heavy-run '${JSON.stringify({ command: ["./duncan", "keep", line.slice(line.indexOf("'") + 1, -1)], cwd: "." })}'`;
    expect(decided(wrapped)).toMatchObject({ decision: "deny" });
  });

  it("cannot save the looks itself: only complete makes them, from the plan as built", async () => {
    await expect(proposalSave({ kind: "plan-looks", input: { project: "shop", milestone: "prices", builtAt: "2026-12-01T00:00:00.000Z", looks: [{ outcome: "x", open: "y", see: "z" }] } }, places())).rejects.toThrow("saved by complete");
  });
});

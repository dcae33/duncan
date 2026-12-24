import { existsSync } from "node:fs";
import { join } from "node:path";
import { readRecords } from "../benchmark/records";
import { commandWith, commits, follow, install, placesOfInstall, planAndRun, setUpComparison, shownCommands, shownFiles, sides } from "./helpers/comparison-route-fixture";
import { notedSessions } from "./helpers/comparison-fixture";

/**
 * The readme's own way to a comparison, step by step, with its files and commands as they are printed
 * there. The archive is made of this checkout, the agent is a stand-in, and every example is invented.
 */

setUpComparison("comparison-route");

describe("the readme's way to a comparison", () => {
  it("shows two configurations and a task of each kind", () => {
    expect(Object.keys(shownFiles)).toEqual([
      "assistant/benchmarks/configs/with-duncan.yaml",
      "assistant/benchmarks/configs/plain.yaml",
      "workspaces/main/benchmarks/tasks/closing-time.yaml",
      "workspaces/main/benchmarks/tasks/add-total.yaml",
      "workspaces/main/benchmarks/tasks/repair-total.yaml",
    ]);
  });

  it("ends with a verdict, and with the figures without a word of the tasks", async () => {
    expect(existsSync(join(install.root, ".git"))).toBe(false);
    for (const command of shownCommands.filter((shown) => shown.includes("benchmark-task-check"))) expect(JSON.parse(follow(command, install.root))).toMatchObject({ verdict: "measures" });

    const planId = await planAndRun(true);
    const records = (await readRecords(placesOfInstall())).filter((record) => record.roundId === planId);
    expect(records).toHaveLength(18);
    const recordOf = (task: string, configuration: string) => records.find((record) => record.task === task && record.configuration === configuration)!;
    expect(recordOf("add-total", "with-duncan")).toMatchObject({ engineVersion: install.version, grade: { pass: true }, committed: { basis: "measured", value: false } });
    expect(recordOf("add-total", "with-duncan").sessions).toHaveLength(2);
    expect(recordOf("repair-total", "with-duncan").corrections).toBe(0);
    expect(recordOf("repair-total", "plain").corrections).toBe(1);
    const filesOf = (configuration: string): string[] => notedSessions(recordOf("closing-time", configuration).runDir)[0].files;
    expect(filesOf("with-duncan")).toEqual(expect.arrayContaining(["CLAUDE.md", "duncan", "engine", "workspaces"]));
    expect(filesOf("plain").sort()).toEqual([".claude", ".git", "agent.pid", "notes.md"]);

    const values = { "<planId>": planId };
    const report = follow(commandWith("benchmark-report"), install.root, values);
    expect(report).toContain("with-duncan passed: it won 3 of 3 tasks and plain won 0, and the rule asks for at least 1 more.");
    const figures = follow(commandWith("figuresOnly"), install.root, values);
    expect(figures).toContain("with-duncan passed");
    expect(figures).toContain("task 3: with-duncan won");
    for (const word of ["closing-time", "add-total", "repair-total", "18:00", "shop", sides, commits.baseCommit.slice(0, 7), planId]) expect([word, figures.includes(word)]).toEqual([word, false]);
  }, 240_000);
});

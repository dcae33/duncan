import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CloseChecked } from "../tasks/close-checks";
import { passedFile, updatePassed } from "../tests-for/passed";
import type { RunnerResult } from "../tests-for/run";
import { READERS, WHOLE, WRITERS, changedProject, failsA, heavyRun, hook, passes, planClose, recordOf, root, runner, taskClose, testsFor } from "./helpers/whole-record-doors-fixture";
import { commitAll, put } from "./tests-for-fixture";

/** A whole run that failed leaves no pass, and a doubt about the tree or the record means the run happens. */

describe("a whole run in which a test failed", () => {
  const verdicts: [string, RunnerResult[]][] = [
    ["judged flaky", [failsA, passes]],
    ["judged broken before", [failsA, failsA, failsA]],
    ["the change's own", [failsA, failsA, passes]],
  ];
  const judging = WRITERS.slice(2);

  it.each(judging.flatMap(([writer, write]) => verdicts.map(([verdict, answers]) => [writer, verdict, write, answers] as const)))(
    "leaves both states as they were by %s, the failure %s, and writes the last picks",
    async (_writer, _verdict, write, answers) => {
      const project = changedProject();
      const earlier = { at: "2026-12-19T10:00:00.000Z", files: { "src/a.js": "an earlier content" } };
      await updatePassed(root, project.name, project.name, () => ({ passed: earlier, whole: earlier, picksSinceWhole: ["src/__tests__/b.test.js"], lastPicks: ["src/__tests__/b.test.js"] }));

      const failing = runner([...answers]);
      await write(project, failing.runJob);
      expect(failing.started[0]).toEqual(WHOLE);
      const kept = await recordOf(project);
      expect(kept?.passed).toEqual(earlier);
      expect(kept?.whole).toEqual(earlier);
      expect(kept?.lastPicks).toBeNull();

      const next = runner();
      await write(project, next.runJob);
      expect(next.started[0]).toEqual(WHOLE);
    },
  );

  it.each(WRITERS.slice(0, 2))("leaves no state behind by %s", async (_writer, write) => {
    const project = changedProject();
    await write(project, runner([failsA]).runJob);
    const kept = await recordOf(project);
    expect(kept?.passed).toBeUndefined();
    expect(kept?.whole).toBeUndefined();
  });

  it("is why the close after a hook's run repeats the suite: the turn ends, and no pass is on record", async () => {
    const project = changedProject();
    const checked = (await hook(project, runner([failsA, passes]).runJob)) as CloseChecked;
    expect(checked).toMatchObject({ closes: true, checks: { outside: [{ verdict: "flaky" }] } });
    const close = runner();
    await taskClose(project, close.runJob);
    expect(close.started).toEqual([WHOLE]);
  });
});

describe("a doubt about the tree means the run happens", () => {
  it.each(READERS)("%s runs when the record cannot be read", async (_reader, read) => {
    const project = changedProject();
    await heavyRun(project, runner().runJob);
    writeFileSync(passedFile(root, project.name), "{ half a record");
    const { runJob, started } = runner();
    await read(project, runJob);
    expect(started).toEqual([WHOLE]);
  });

  it.each(READERS)("%s runs when the states on record cannot be read", async (_reader, read) => {
    const project = changedProject();
    await heavyRun(project, runner().runJob);
    const kept = await recordOf(project);
    writeFileSync(passedFile(root, project.name), JSON.stringify({ format: 1, packages: { [project.name]: { ...kept, passed: { at: kept?.passed?.at }, whole: { at: kept?.whole?.at } } } }));
    const { runJob, started } = runner();
    await read(project, runJob);
    expect(started).toEqual([WHOLE]);
  });

  it("a folder that is no repository is never answered with nothing changed", async () => {
    const project = changedProject();
    commitAll(project.app, "the script");
    put(root, `workspaces/main/projects/${project.name}/test-map.yaml`, `repositories:\n  - path: ${project.name}\n`);
    await heavyRun(project, runner().runJob);
    const aside = join(root, `aside-${project.name}`);
    mkdirSync(aside);
    renameSync(join(project.app, ".git"), join(aside, ".git"));
    const { runJob, started } = runner();

    await expect(testsFor(project, runJob, {})).rejects.toThrow(/is wrong/);
    for (const read of [hook, taskClose, planClose]) {
      const checked = (await read(project, runJob)) as CloseChecked;
      expect(checked.closes).toBe(false);
      expect(checked.checks.notStarted).toBeDefined();
      expect(checked.checks.passed.filter((entry) => entry.check !== "verify")).toEqual([]);
    }
    expect(started).toEqual([]);
  });
});

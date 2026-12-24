import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { CloseChecked } from "../tasks/close-checks";
import { READERS, WHOLE, WRITERS, changedProject, heavyRun, planClose, runner } from "./helpers/whole-record-doors-fixture";

/** One whole pass on a tree, whichever way it was run, is enough for every reader of the record, and none of them passes a tree that differs. */

const PAIRS = WRITERS.flatMap(([writer, write]) => READERS.map(([reader, read]) => [writer, reader, write, read] as const));

describe("after one whole run that passed", () => {
  it.each(PAIRS)("by %s, %s starts no job on the same tree, and its job after one byte changed", async (_writer, _reader, write, read) => {
    const project = changedProject();
    const writing = runner();
    await write(project, writing.runJob);
    expect(writing.started).toEqual([WHOLE]);

    const same = runner();
    const stood = await read(project, same.runJob);
    expect(same.started).toEqual([]);
    if (stood !== undefined) expect(stood).toMatchObject({ closes: true, checks: { failed: [] } });

    await appendFile(join(project.app, "src/a.js"), "\n");
    const differs = runner();
    await read(project, differs.runJob);
    expect(differs.started).toHaveLength(1);
  });

  it.each(READERS.slice(2))("%s names the tests it did not run among those passed", async (_reader, read) => {
    const project = changedProject();
    await heavyRun(project, runner().runJob);
    const checked = (await read(project, runner().runJob)) as CloseChecked;
    expect(checked.checks.ran.filter((entry) => entry.check !== "verify")).toEqual([]);
    expect(checked.checks.passed.map((entry) => entry.check)).toContain(read === planClose ? "suite" : "tests");
  });
});

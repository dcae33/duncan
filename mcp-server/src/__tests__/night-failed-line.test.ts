import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { markNightFailuresSeen, readNightFailures, startLineFile } from "../tests-for/night-failed";
import { runNight } from "../tests-for/night-run";
import type { RunnerResult } from "../tests-for/run";
import { rememberWholePass } from "../tests-for/whole-pass";
import { readState } from "../tests-for/change";
import { installHooks } from "./helpers/hook-fixture";
import { makeInstall, makeRoot, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** A night that failed is named at the next start of a session until it is answered. */

const { root, makeProject } = makeInstall("night-failed-line");
afterAll(removeRoots);

const failedA: RunnerResult = { exitCode: 1, output: "FAIL src/__tests__/a.test.js\n  ● a\n" };

async function failedNight(): Promise<SmallProject> {
  const project = makeProject();
  put(project.app, "src/a.js", 'module.exports = "broken";\n');
  const outcome = await runNight(project.name, project.context, { runJob: async () => failedA }, Date.now() + 3_600_000);
  expect(outcome.exitCode).toBe(1);
  return project;
}

const lineOf = (project: SmallProject): string | null => {
  try {
    return readFileSync(startLineFile(root, project.name), "utf-8");
  } catch {
    return null;
  }
};

/** What the start of a session prints in a folder that holds a line, as the host runs the hook. */
function startOf(line: string): string {
  const folder = makeRoot("night-failed-start");
  put(folder, "assistant/tests/shop/night-failed.line", line);
  return execFileSync("bash", [join(installHooks(folder), "load-memory.sh")], { encoding: "utf-8", env: { ...process.env, CLAUDE_PROJECT_DIR: folder } });
}

describe("the line of a failed night", () => {
  it("names the folder and the first failing test in one line, which the start of a session prints", async () => {
    const project = await failedNight();
    const line = lineOf(project) ?? "";

    expect(line.trimEnd().split("\n")).toHaveLength(1);
    expect(line).toContain(`failed in codebases/${project.name}`);
    expect(line).toContain("src/__tests__/a.test.js");
    expect(line.length).toBeLessThan(400);
    expect(startOf(line)).toContain(line.trimEnd());
  });

  it("is gone after a whole run on that work passes", async () => {
    const project = await failedNight();

    await rememberWholePass(root, project.name, project.name, { at: "2026-02-01T00:00:00.000Z", files: await readState(project.app) });

    expect(lineOf(project)).toBeNull();
    expect(await readNightFailures(root, project.name)).toEqual([]);
  });

  it("stays when another work passes, and is gone once the person has seen it", async () => {
    const project = await failedNight();

    await rememberWholePass(root, project.name, project.name, { at: "2026-02-01T00:00:00.000Z", files: { "other.js": "1" } }, "/elsewhere");
    expect(lineOf(project)).not.toBeNull();
    expect(await markNightFailuresSeen(root, project.name)).toBe(1);

    expect(lineOf(project)).toBeNull();
  });
});

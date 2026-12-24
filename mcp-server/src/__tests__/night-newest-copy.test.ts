import { symlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { findingsOf, renderFindings } from "../night/findings";
import { readNightFailures } from "../tests-for/night-failed";
import type { JobRunner } from "../tests-for/run";
import { runNight } from "../tests-for/night-run";
import { rememberWholePass } from "../tests-for/whole-pass";
import { readState } from "../tests-for/change";
import { git, makeInstall, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** The night tests the newest work: every working copy whose files have no remembered whole pass. */

const { root, makeProject } = makeInstall("night-newest-copy");
afterAll(removeRoots);

let copies = 0;

/** A worktree with work of its own, its newest file written at the day given. */
function copyOf(project: SmallProject, text: string, day: number): { folder: string; name: string } {
  copies += 1;
  const folder = join(root, "scratch", `copy-${copies}`);
  git(project.app, "worktree", "add", "-q", "--no-track", "-b", `branch-${copies}`, folder);
  symlinkSync(join(__dirname, "..", "..", "node_modules"), join(folder, "node_modules"));
  put(folder, "src/a.js", `module.exports = "${text}";\n`);
  date(folder, day);
  return { folder, name: `scratch/copy-${copies}` };
}

function date(folder: string, day: number): void {
  for (const path of [".gitignore", "package.json", "src/a.js", "src/b.js", "src/c.js", "src/__tests__/a.test.js", "src/__tests__/b.test.js", "src/__tests__/c.test.js", "src/__tests__/d.test.js"]) {
    utimesSync(join(folder, path), new Date(Date.UTC(2026, 0, day)), new Date(Date.UTC(2026, 0, day)));
  }
}

function project(): SmallProject {
  const made = makeProject();
  date(made.app, 1);
  return made;
}

async function night(made: SmallProject, options: { ends?: number; minutes?: number } = {}): Promise<{ lines: string[]; ran: string[]; exitCode: number }> {
  const ran: string[] = [];
  let clock = Date.UTC(2026, 1, 1);
  const runJob: JobRunner = async (_command, cwd) => {
    ran.push(cwd);
    clock += (options.minutes ?? 1) * 60_000;
    return { exitCode: 0, output: "" };
  };
  const outcome = await runNight(made.name, made.context, { runJob, now: () => new Date(clock) }, options.ends ?? Date.UTC(2026, 1, 2));
  return { ...outcome, ran };
}

describe("the night's whole runs", () => {
  it("takes the copies newest first and leaves one whose files passed", async () => {
    const made = project();
    const older = copyOf(made, "older", 5);
    const newer = copyOf(made, "newer", 9);
    await rememberWholePass(root, made.name, made.name, { at: "2026-01-02T00:00:00.000Z", files: await readState(made.app) });

    const { lines, ran } = await night(made);

    expect(ran).toEqual([newer.folder, older.folder]);
    expect(lines).toEqual([
      `tests-for night: tested ${newer.name}: passed`,
      `tests-for night: tested ${older.name}: passed`,
      `tests-for night: left codebases/${made.name}: its files passed the whole suite on 2026-01-02T00:00:00.000Z`,
    ]);
    expect((await night(made)).ran).toEqual([]);
  });

  it("stops inside the night's own time, and names what it left", async () => {
    const made = project();
    const newer = copyOf(made, "newest", 9);
    const older = copyOf(made, "old", 5);

    const { lines, ran } = await night(made, { minutes: 30, ends: Date.UTC(2026, 1, 1, 0, 45) });

    expect(ran).toEqual([newer.folder]);
    expect(lines).toContain(`tests-for night: left ${older.name}: the night's time does not reach for it`);
  });

  it("leaves a copy with no installed modules, and says so", async () => {
    const made = project();
    const folder = join(root, "scratch", "bare");
    git(made.app, "worktree", "add", "-q", "--no-track", "-b", "bare", folder);
    put(folder, "src/a.js", 'module.exports = "bare";\n');

    const { lines } = await night(made);

    expect(lines).toContain("tests-for night: left scratch/bare: its modules are not installed");
  });

  it("checks the types of the tests where the package names a script for it, and records a failure", async () => {
    const made = project();
    put(made.app, "package.json", JSON.stringify({ scripts: { "test:types": "tsc" }, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" } }));
    const asked: string[] = [];
    const runJob: JobRunner = async (command) => {
      asked.push(command.join(" "));
      return { exitCode: command.includes("test:types") ? 2 : 0, output: "" };
    };

    const outcome = await runNight(made.name, made.context, { runJob }, Date.now() + 3_600_000);

    expect(asked).toEqual(["npx jest", "npm run test:types"]);
    expect(outcome).toEqual({ exitCode: 1, lines: [`tests-for night: tested codebases/${made.name}: passed, and the check of the tests' types failed`] });
    expect(await readNightFailures(root, made.name)).toMatchObject([{ failing: ["the check of the tests' types"] }]);
  });

  it("is named in the night's report", () => {
    const findings = findingsOf({ jobId: "free-tests", kind: "free", source: "tests", startedAt: "", endedAt: "", outcome: "completed", exitCode: 0 }, "tests-for night: tested scratch/x: passed\ntests-for night: left codebases/shop: its files passed\n");

    expect(renderFindings([findings])).toEqual(expect.arrayContaining(["- tested scratch/x: passed", "- left codebases/shop: its files passed"]));
  });
});

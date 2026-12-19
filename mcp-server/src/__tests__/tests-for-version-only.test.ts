import { readState } from "../tests-for/change";
import { planTestsFor, answerFor } from "../tests-for/command";
import { readPassed, writePassed } from "../tests-for/passed";
import { testsForRun, type JobRunner } from "../tests-for/run";
import { commitAll, makeInstall, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** The version field raised alone in package.json and package-lock.json picks no whole suite; anything else changed with it does. */

const { root, makeProject } = makeInstall("tests-for-version-only");
afterAll(removeRoots);

let project: SmallProject;

const manifest = (version: string, more: Record<string, unknown> = {}) => JSON.stringify({ name: "shop", version, scripts: { test: "jest" }, devDependencies: { jest: "*" }, jest: { testEnvironment: "node" }, ...more }, null, 2);
const lock = (version: string, jestVersion = "29.7.0") =>
  JSON.stringify({ name: "shop", version, lockfileVersion: 3, requires: true, packages: { "": { name: "shop", version, devDependencies: { jest: "*" } }, "node_modules/jest": { version: jestVersion } } }, null, 2);

function releaseAs(version: string, changes: { manifest?: Record<string, unknown>; jestVersion?: string } = {}): void {
  put(project.app, "package.json", manifest(version, changes.manifest));
  put(project.app, "package-lock.json", lock(version, changes.jestVersion));
}

const passing: JobRunner = async () => ({ exitCode: 0, output: "Tests: 4 passed, 4 total\n" });
const listing = async (input: Record<string, unknown> = {}) => {
  const [plan] = (await planTestsFor({ project: project.name, ...input }, project.context)).packages;
  return { plan, answer: answerFor(plan, project.context.cliPath) };
};

beforeEach(() => {
  project = makeProject();
  releaseAs("1.0.0");
  commitAll(project.app, "version 1.0.0");
});

describe("read against a commit", () => {
  it("names the version changed alone in both files under versionOnly, and picks no whole suite", async () => {
    releaseAs("1.0.1");
    const { answer } = await listing();
    expect(answer.basis).toBe("commit");
    expect(answer.whole).toBeUndefined();
    expect(answer.versionOnly).toEqual(["package-lock.json", "package.json"]);
    expect(answer.changed?.changed).toEqual(["package-lock.json", "package.json"]);
  });

  it.each<[string, () => void]>([
    ["a dependency's version changed in the lock file", () => releaseAs("1.0.1", { jestVersion: "29.7.1" })],
    ["a script changed in package.json", () => releaseAs("1.0.1", { manifest: { scripts: { test: "jest --ci" } } })],
    ["the version changed together with another field", () => releaseAs("1.0.1", { manifest: { description: "A shop." } })],
    ["a lock file that is no JSON", () => {
      releaseAs("1.0.1");
      put(project.app, "package-lock.json", "{ half a lock");
    }],
  ])("picks the whole suite for the configuration after %s", async (_name, make) => {
    make();
    const { answer } = await listing();
    expect(answer.whole?.cause).toBe("configuration");
  });

  it("counts files named by hand as configuration, as before", async () => {
    releaseAs("1.0.1");
    const { answer } = await listing({ files: ["package.json"] });
    expect(answer.whole?.cause).toBe("configuration");
    expect(answer.versionOnly).toBeUndefined();
  });
});

describe("read against a record of a pass", () => {
  it("names the version changed alone under versionOnly when the record holds the second fingerprint", async () => {
    put(project.app, "src/a.js", 'module.exports = "a2";\n');
    await testsForRun({ project: project.name, run: true }, project.context, { runJob: passing });
    releaseAs("1.0.1");
    const { answer } = await listing();
    expect(answer.basis).toBe("passed");
    expect(answer.whole).toBeUndefined();
    expect(answer.versionOnly).toEqual(["package-lock.json", "package.json"]);
  });

  it("picks the whole suite once for a record from before without it, and holds it after the pass", async () => {
    const files = await readState(project.app);
    await writePassed(root, project.name, { [project.name]: { passed: { at: "2026-12-18T10:00:00.000Z", files }, picksSinceWhole: [] } });
    releaseAs("1.0.1");
    expect((await listing()).answer.whole?.cause).toBe("configuration");
    await testsForRun({ project: project.name, run: true }, project.context, { runJob: passing });
    const memory = (await readPassed(root, project.name))[project.name];
    expect(Object.keys(memory.passed?.withoutVersion ?? {}).sort()).toEqual(["package-lock.json", "package.json"]);
    releaseAs("1.0.2");
    const { answer } = await listing();
    expect(answer.whole).toBeUndefined();
    expect(answer.versionOnly).toEqual(["package-lock.json", "package.json"]);
  });

  it("runs the whole suite for all after a version change alone", async () => {
    await testsForRun({ project: project.name, run: true, all: true }, project.context, { runJob: passing });
    expect((await listing({ all: true })).plan.nothingChanged).not.toBeNull();
    releaseAs("1.0.1");
    const { plan } = await listing({ all: true });
    expect(plan.nothingChanged).toBeNull();
    expect(plan.toRun).toBe("all");
  });
});

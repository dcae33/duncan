import { createHash } from "node:crypto";
import { chmodSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync, appendFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { diffStates, readState } from "../tests-for/change";
import { planTestsFor } from "../tests-for/command";
import { type FileState, writePassed } from "../tests-for/passed";
import { commitAll, git, makeInstall, put, removeRoots, type SmallProject } from "./tests-for-fixture";

/** The same tree is judged by one rule: the paths git does not ignore, each by its content or a link's target, and the executable bit. */

const { root, makeProject } = makeInstall("tests-for-same-tree");
afterAll(removeRoots);

let project: SmallProject;
const at = "2026-12-19T10:00:00.000Z";
const file = (path: string): string => join(project.app, path);

async function recordWhole(files: FileState): Promise<void> {
  await writePassed(root, project.name, { [project.name]: { passed: { at, files }, whole: { at, files }, picksSinceWhole: [] } });
}

/** The fingerprints a record held before the executable bit was part of them: the content's hash, or a link's target. */
function fingerprintsOfBefore(): FileState {
  const listed = git(project.app, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter((path) => path !== "");
  return Object.fromEntries(
    listed.flatMap((path) => {
      const entry = lstatSync(file(path), { throwIfNoEntry: false });
      if (entry === undefined) return [];
      if (entry.isSymbolicLink()) return [[path, `link:${readlinkSync(file(path))}`]];
      return entry.isFile() ? [[path, createHash("sha1").update(readFileSync(file(path))).digest("hex")]] : [];
    }),
  );
}

const wholeOf = async () => (await planTestsFor({ project: project.name, all: true }, project.context)).packages[0];

beforeEach(async () => {
  project = makeProject();
  put(project.app, ".gitignore", "node_modules\n*.log\n");
  symlinkSync("src/a.js", file("current.js"));
  commitAll(project.app, "a link and the ignored logs");
  await recordWhole(await readState(project.app));
});

describe("with a whole pass on record, tests-for with all", () => {
  it.each<[string, () => void]>([
    ["a change of a file git ignores", () => put(project.app, "debug.log", "written\n")],
    ["a new time of change on a tracked file", () => utimesSync(file("src/a.js"), new Date("2030-01-01"), new Date("2030-01-01"))],
    ["a file written again with the same content and staged", () => {
      writeFileSync(file("src/a.js"), readFileSync(file("src/a.js")));
      git(project.app, "add", "src/a.js");
    }],
    ["a file taken out of the index with the same content", () => git(project.app, "rm", "-q", "--cached", "src/b.js")],
  ])("answers that nothing changed after %s", async (_name, make) => {
    make();
    const plan = await wholeOf();
    expect(plan.nothingChanged).not.toBeNull();
    expect(plan.toRun).toBeNull();
  });

  it.each<[string, () => void]>([
    ["one byte changed in a tracked file", () => appendFileSync(file("src/a.js"), "x")],
    ["a new file git does not ignore", () => put(project.app, "src/e.js", "module.exports = 5;\n")],
    ["a tracked file removed", () => rmSync(file("src/c.js"))],
    ["a link given another target", () => {
      rmSync(file("current.js"));
      symlinkSync("src/b.js", file("current.js"));
    }],
    ["the executable bit set on a tracked file", () => chmodSync(file("src/a.js"), 0o755)],
  ])("picks the whole suite after %s", async (_name, make) => {
    make();
    const plan = await wholeOf();
    expect(plan.nothingChanged).toBeNull();
    expect(plan.toRun).toBe("all");
  });
});

describe("a record written with the fingerprints of before", () => {
  it("reads as before on a tree that holds no executable file", async () => {
    expect(diffStates(fingerprintsOfBefore(), await readState(project.app))).toEqual({ added: [], changed: [], removed: [] });
  });

  it("reads one executable file, and no other, as changed", async () => {
    chmodSync(file("src/b.js"), 0o755);
    commitAll(project.app, "an executable file");
    expect(diffStates(fingerprintsOfBefore(), await readState(project.app))).toEqual({ added: [], changed: ["src/b.js"], removed: [] });
  });
});

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

// The export regenerates the skills map, which loads the file helpers and so the configuration.
jest.mock("../config.js", () => ({ config: {} }));

import { unpackArchive, runProgram, type Runner } from "../release/archive";
import { ReleaseBuildError, lowestNode, releaseBuild, type ReleaseBuildDeps, type ReleaseBuildOptions, type ReviewOnRecord } from "../release/build";
import { RELEASE_FILE, readRecord } from "../release/record";
import { parseDenyList } from "../product/scan";
import type { WaitingPlan } from "../tasks/waiting";
import { readState } from "../tests-for/change";
import { fingerprint } from "./helpers/install-fixture";
import { watchReleaseFolders } from "./helpers/temporary-folders";

const MANIFEST = `
version: 1
engine:
  - "engine-manifest.yaml"
  - "README.md"
  - "LICENSE"
  - "NOTICE"
  - "mcp-server/**"
instance: []
neutralized: []
`;

const LOCK = {
  lockfileVersion: 3,
  packages: {
    "": { name: "fixture" },
    "node_modules/prod-package": { version: "1.0.0", engines: { node: ">=18.14.1" } },
    "node_modules/other-package": { version: "1.0.0", engines: { node: ">= 20.1" } },
    "node_modules/dev-package": { version: "1.0.0", dev: true, engines: { node: ">=22" } },
  },
};

const DENY = parseDenyList(`
version: 1
patterns:
  - name: operator-name
    pattern: "Jane Roe"
`);

const figures = { tests: 40, passed: 38, skipped: 2 };

let base: string;
let tree: string;
let target: string;

function git(...args: string[]): string {
  const result = spawnSync("git", ["-C", tree, ...args], { encoding: "utf-8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function put(path: string, text: string): void {
  mkdirSync(dirname(join(tree, path)), { recursive: true });
  writeFileSync(join(tree, path), text, "utf-8");
}

/** The package and build steps replaced: they write what the real ones would leave in the working folder. */
function stubbedRunner(calls: string[][] = []): Runner {
  return (command, args, options) => {
    calls.push([command, ...args]);
    if (command === "npm" && args[0] === "ci" && options?.cwd !== undefined) {
      for (const name of ["prod-package", "other-package", "dev-package"]) {
        mkdirSync(join(options.cwd, "node_modules", name), { recursive: true });
        writeFileSync(join(options.cwd, "node_modules", name, "index.js"), name, "utf-8");
      }
      return { status: 0, stdout: "", stderr: "" };
    }
    if (command === "npm" && args[0] === "run" && options?.cwd !== undefined) {
      mkdirSync(join(options.cwd, "dist"), { recursive: true });
      writeFileSync(join(options.cwd, "dist", "cli.js"), "built", "utf-8");
      return { status: 0, stdout: "", stderr: "" };
    }
    return runProgram(command, args, options);
  };
}

let foldersLeft: () => string[];
beforeAll(() => {
  foldersLeft = watchReleaseFolders();
});
afterAll(() => {
  expect(foldersLeft()).toEqual([]);
});

/** A runner that notes the working folder the build made, read from the folder of each step it runs. */
function noting(folders: string[], inner: Runner = stubbedRunner()): Runner {
  return (command, args, options) => {
    if (options?.cwd !== undefined && options.cwd.includes(`${sep}export${sep}`)) folders.push(options.cwd.split(`${sep}export${sep}`)[0]);
    return inner(command, args, options);
  };
}

const passingSuite: ReleaseBuildDeps["suite"] = async () => figures;
type Walked = Awaited<ReturnType<NonNullable<ReleaseBuildDeps["walk"]>>>;
const walked = (...steps: Walked["steps"]) => async (): Promise<Walked> => ({ archive: "a", version: "1.2.3", system: "linux", network: "off", right: 1, wrong: [], notTried: [], steps: [{ name: "install-init", expects: "an install", outcome: "right" }, ...steps], seconds: 1 });
const passingWalk = walked();

const build = (overrides: Partial<ReleaseBuildOptions> = {}, deps: ReleaseBuildDeps = {}) =>
  releaseBuild({ tree, target, dryRun: false, denyList: DENY, ...overrides }, { run: stubbedRunner(), suite: passingSuite, walk: passingWalk, ...deps });

async function failure(promise: Promise<unknown>): Promise<ReleaseBuildError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ReleaseBuildError);
    return error as ReleaseBuildError;
  }
  throw new Error("the build did not fail");
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "release-build-"));
  tree = join(base, "tree");
  target = join(base, "target");
  mkdirSync(tree);
  put("engine-manifest.yaml", MANIFEST);
  put("README.md", "A sample tool.\n");
  put("LICENSE", "Sample licence text.\n");
  put("NOTICE", "Sample\nCopyright 2026 Sam Poe\n");
  put("mcp-server/package.json", '{"name":"fixture","version":"1.2.3"}');
  put("mcp-server/package-lock.json", JSON.stringify(LOCK));
  put("mcp-server/tsconfig.json", "{}");
  put("mcp-server/jest.config.cjs", "module.exports = {};");
  put("mcp-server/src/a.ts", "export const a = 1;\n");
  git("init", "--quiet");
  git("add", "--all");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--message", "fixture");
  git("tag", "v1.2.3");
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("release-build", () => {
  it("is a dry run by default: it lists the steps with what each writes and writes nothing", async () => {
    const before = fingerprint(base);
    const report = await releaseBuild({ tree, target, denyList: DENY }, { run: stubbedRunner(), suite: passingSuite });
    expect(report).toMatchObject({ dryRun: true, trial: false, version: "1.2.3" });
    expect(report.steps.map((step) => step.step)).toEqual(["tree", "export", "install", "build", "suite", "stage", "archive", "walk"]);
    expect(report.steps.every((step) => step.writes !== "" && step.status === "would-run")).toBe(true);
    expect(fingerprint(base)).toEqual(before);
    expect(existsSync(target)).toBe(false);
  });

  it("checks the types of the tests where the package names a script for it, and stops when it fails", async () => {
    put("mcp-server/package.json", '{"name":"fixture","version":"1.2.3","scripts":{"test:types":"tsc -p tsconfig.tests.json"}}');
    git("add", "--all");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--message", "types");
    git("tag", "--force", "v1.2.3");
    const asked: string[] = [];
    const stubbed = stubbedRunner();
    const run: typeof stubbed = (program, args, options) => {
      asked.push([program, ...args].join(" "));
      return args.includes("test:types") ? { status: 2, stdout: "", stderr: "error TS2322" } : stubbed(program, args, options);
    };

    const error = await failure(build({}, { run }));

    expect(error.step).toBe("types");
    expect(asked).toEqual(expect.arrayContaining(["npm run build", "npm run test:types"]));
  });

  it("refuses an uncommitted change and names it, in a dry run as would-refuse", async () => {
    put("README.md", "changed\n");
    const error = await failure(build());
    expect(error.step).toBe("tree");
    expect(error.message).toMatch(/uncommitted changes:\nM README.md/);
    const dry = await releaseBuild({ tree, target, denyList: DENY }, { run: stubbedRunner() });
    expect(dry.steps[0]).toMatchObject({ step: "tree", status: "would-refuse" });
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a commit with no tag of the version and names the tag", async () => {
    put("README.md", "next\n");
    git("add", "--all");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--message", "next");
    const error = await failure(build());
    expect(error.step).toBe("tree");
    expect(error.message).toContain("carries no tag v1.2.3");
    expect(existsSync(target)).toBe(false);
  });

  it("refuses a target inside the tree", async () => {
    const error = await failure(build({ target: join(tree, "out") }));
    expect(error.message).toContain("must be outside it");
  });

  it("builds a trial archive named as one, on a tree with a change and no tag", async () => {
    put("README.md", "changed\n");
    git("tag", "--delete", "v1.2.3");
    const report = await build({ trial: true });
    expect(report.trial).toBe(true);
    expect(report.archive).toBe(join(target, "duncan-1.2.3-trial.tar.gz"));
    expect(report.publish).toEqual([]);
    const unpacked = join(base, "unpacked");
    await unpackArchive(report.archive as string, unpacked);
    expect(readRecord(unpacked)).toMatchObject({ trial: true, version: "1.2.3" });
  });

  it("fails at the scan when an identifier of the deny list is in the tree, and leaves no archive", async () => {
    put("README.md", "Written by Jane Roe.\n");
    git("add", "--all");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "--message", "planted");
    git("tag", "--force", "v1.2.3");
    const error = await failure(build());
    expect(error.step).toBe("scan");
    expect(JSON.stringify(error.details)).toContain("operator-name");
    expect(error.message).not.toContain("Jane Roe");
    expect(existsSync(target)).toBe(false);
  });

  it("fails at the suite when a test fails, and leaves no archive", async () => {
    const error = await failure(build({}, { suite: async () => Promise.reject(new Error("2 tests failed")) }));
    expect(error.step).toBe("suite");
    expect(error.message).toContain("2 tests failed");
    expect(existsSync(target)).toBe(false);
  });

  it("stops at the walk with every wrong step and what came, also a step not tried without a reason of the system, and leaves nothing in the target", async () => {
    const walk = walked(
      { name: "init", expects: "a project", outcome: "wrong", came: "exit 1: Cannot find package" },
      { name: "find", expects: "an answer", outcome: "wrong", came: "exit 0: nothing" },
      { name: "complete", expects: "the end", outcome: "not-tried", because: "version", reason: "version 1.2.3 has no command complete" },
      { name: "git-missing", expects: "a start", outcome: "not-tried", because: "system", reason: "git is not on this machine" },
    );
    const error = await failure(build({}, { walk }));
    expect(error.step).toBe("walk");
    for (const part of ["3 steps", "init is wrong", "Cannot find package", "find is wrong", "complete was not tried: version 1.2.3 has no command complete"]) expect(error.message).toContain(part);
    expect(error.message).not.toContain("git-missing");
    expect(existsSync(target)).toBe(false);
  });

  it("builds when all that was not tried is what this system lacks, and shows it with its reason", async () => {
    const skipped = { name: "bubblewrap-missing", expects: "a trial", outcome: "not-tried", because: "system", reason: "bwrap is not on this machine" } as const;
    const report = await build({}, { walk: walked(skipped) });
    expect(report.walk?.steps).toContainEqual(skipped);
    expect(readdirSync(target)).toHaveLength(2);
  });

  it("fails at the install when the package tool fails, naming it", async () => {
    const failing: Runner = (command, args, options) => (command === "npm" ? { status: 1, stdout: "", stderr: "registry unreachable" } : runProgram(command, args, options));
    const error = await failure(build({}, { run: failing }));
    expect(error.step).toBe("install");
    expect(error.message).toContain("registry unreachable");
  });

  it("removes the folder it made when a step fails, and the failure keeps its own message", async () => {
    const folders: string[] = [];
    const failing: Runner = (command, args, options) => (command === "npm" && args[0] === "run" ? { status: 1, stdout: "", stderr: "compile error in a.ts" } : stubbedRunner()(command, args, options));
    const installFailure = await failure(build({}, { run: noting(folders, failing) }));
    expect(installFailure.step).toBe("build");
    expect(installFailure.message).toContain("compile error in a.ts");
    expect(installFailure.message).not.toContain("was kept");

    const suiteFailure = await failure(build({}, { run: noting(folders), suite: async () => Promise.reject(new Error("2 tests failed")) }));
    expect(suiteFailure.message).toContain("2 tests failed");

    const walkFailure = await failure(build({}, { run: noting(folders), walk: undefined }));
    // The walk itself, on an archive whose command line is no program.
    expect(walkFailure.step).toBe("walk");
    expect(walkFailure.message).toContain("install-init is wrong");

    expect(new Set(folders).size).toBe(3);
    for (const folder of new Set(folders)) expect(existsSync(folder)).toBe(false);
  });

  it("removes the folder after a success too", async () => {
    const folders: string[] = [];
    await build({}, { run: noting(folders) });
    expect(existsSync(folders[0])).toBe(false);
  });

  it("keeps a working folder the caller gave, after a failure and after a success", async () => {
    const workDir = join(base, "work");
    const error = await failure(build({ workDir }, { suite: async () => Promise.reject(new Error("2 tests failed")) }));
    expect(error.message).toContain(`The working folder ${workDir} was kept.`);
    expect(existsSync(join(workDir, "export"))).toBe(true);

    const again = join(base, "work-again");
    await build({ workDir: again });
    expect(existsSync(join(again, "archive"))).toBe(true);
  });

  it("installs and builds the tree without the hook's variables, keeping the rest of the environment", async () => {
    const environments: NodeJS.ProcessEnv[] = [];
    const inner = stubbedRunner();
    const seeing: Runner = (command, args, options) => {
      if (command === "npm" && options?.env !== undefined) environments.push(options.env);
      return inner(command, args, options);
    };
    const saved = { ...process.env };
    Object.assign(process.env, { CLAUDE_PROJECT_DIR: "/the/host/folder", DUNCAN_ROOT: "/the/root", DUNCAN_STARTED_SESSION: "1", BESIDE_THEM: "kept" });
    try {
      await build({}, { run: seeing });
    } finally {
      process.env = saved;
    }
    expect(environments).toHaveLength(2);
    for (const environment of environments) {
      expect(environment).not.toHaveProperty("CLAUDE_PROJECT_DIR");
      expect(environment).not.toHaveProperty("DUNCAN_ROOT");
      expect(environment).not.toHaveProperty("DUNCAN_STARTED_SESSION");
      expect(environment.BESIDE_THEM).toBe("kept");
    }
  });

  it("leaves the archive and its checksum file in the target and the source tree unchanged", async () => {
    const calls: string[][] = [];
    const before = fingerprint(tree);
    const head = git("rev-parse", "HEAD");
    const report = await build({}, { run: stubbedRunner(calls) });

    expect(readdirSync(target).sort()).toEqual(["duncan-1.2.3.tar.gz", "duncan-1.2.3.tar.gz.sha256"]);
    expect(report).toMatchObject({ suite: figures, scanFindings: 0, trial: false, commit: head, walk: { network: "off" } });
    expect(report.publish).toEqual([
      "git push origin v1.2.3",
      `gh release create v1.2.3 '${join(target, "duncan-1.2.3.tar.gz")}' '${join(target, "duncan-1.2.3.tar.gz.sha256")}' --title "Duncan 1.2.3" --generate-notes`,
    ]);
    expect(fingerprint(tree)).toEqual(before);
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(git("tag")).toBe("v1.2.3");
    expect(git("status", "--porcelain")).toBe("");

    const gitCalls = calls.filter(([command]) => command === "git").map((call) => call[3]);
    expect(gitCalls.length).toBeGreaterThan(0);
    expect(gitCalls.every((name) => ["rev-parse", "status", "tag"].includes(name))).toBe(true);

    const unpacked = join(base, "unpacked");
    await unpackArchive(report.archive as string, unpacked);
    expect(readRecord(unpacked)).toMatchObject({ version: "1.2.3", commit: head, node: "20.1.0", trial: false, suite: figures, scan: { findings: 0 } });
    expect(existsSync(join(unpacked, "mcp-server", "src"))).toBe(false);
    expect(existsSync(join(unpacked, "mcp-server", "node_modules", "dev-package"))).toBe(false);
    expect(existsSync(join(unpacked, "mcp-server", "dist", "cli.js"))).toBe(true);
    expect(existsSync(join(unpacked, RELEASE_FILE))).toBe(true);
  });

  it("holds the licence file and the notice file at the top of the archive's folder and in the record", async () => {
    const report = await build();
    const unpacked = join(base, "unpacked");
    await unpackArchive(report.archive as string, unpacked);
    const recorded = readRecord(unpacked)?.files.map((entry) => entry.path);
    for (const file of ["LICENSE", "NOTICE"]) {
      expect(existsSync(join(unpacked, file))).toBe(true);
      expect(recorded).toContain(file);
    }
  });

  it("gives the same file list and checksums when the same commit is built twice", async () => {
    await build();
    const second = join(base, "second");
    await build({ target: second });
    const [first, again] = [join(base, "unpacked-1"), join(base, "unpacked-2")];
    await unpackArchive(join(target, "duncan-1.2.3.tar.gz"), first);
    await unpackArchive(join(second, "duncan-1.2.3.tar.gz"), again);
    expect(readRecord(again)).toEqual(readRecord(first));
  });

  it("never overwrites an archive that is already there", async () => {
    await build();
    const error = await failure(build());
    expect(error.step).toBe("archive");
    expect(error.message).toContain("never overwrites");
  });
});

describe("release-build, the review field", () => {
  const review = (overrides: Partial<ReviewOnRecord> = {}): ReviewOnRecord => ({ at: "2026-12-14T20:16:10.953Z", model: "stand-in-model", outcome: "read", findings: 4, proven: 2, shown: 1, state: {}, ...overrides });
  const readingTree = async (overrides: Partial<ReviewOnRecord> = {}) => review({ state: await readState(tree), ...overrides });

  it("says no review is on record when there is none, in a dry run and in a build", async () => {
    const dry = await releaseBuild({ tree, target, denyList: DENY, lastReview: async () => null }, { run: stubbedRunner() });
    expect(dry.review).toEqual({ onRecord: false, says: "No review is on record." });
    const built = await build({ lastReview: async () => null });
    expect(built.review).toEqual(dry.review);
  });

  it("says no review is on record for a tree that is no project's codebase, which gives it no way to read one", async () => {
    const dry = await releaseBuild({ tree, target, denyList: DENY }, { run: stubbedRunner() });
    expect(dry.review).toEqual({ onRecord: false, says: "No review is on record." });
  });

  it("says that a failing reading of the record is no record, and does not stop the build", async () => {
    const built = await build({ lastReview: async () => Promise.reject(new Error("two workspaces hold the project")) });
    expect(built.review.onRecord).toBe(false);
    expect(existsSync(built.archive as string)).toBe(true);
  });

  it("gives the time, the model and the figures of a review of exactly these files, and says the files are the same", async () => {
    const lastReview = await readingTree();
    const dry = await releaseBuild({ tree, target, denyList: DENY, lastReview: async () => lastReview }, { run: stubbedRunner() });
    expect(dry.review).toEqual({
      onRecord: true,
      at: "2026-12-14T20:16:10.953Z",
      model: "stand-in-model",
      outcome: "read",
      findings: 4,
      proven: 2,
      shown: 1,
      sameFiles: true,
      says: "The last review ran at 2026-12-14T20:16:10.953Z with stand-in-model and had 4 findings, 2 of them proven and 1 shown. The files of this tree are the ones it read.",
    });
  });

  it("gives the number of files that differ and the first five names after a review when three files changed", async () => {
    const lastReview = await readingTree();
    put("README.md", "changed\n");
    put("mcp-server/src/a.ts", "export const a = 2;\n");
    put("mcp-server/src/b.ts", "export const b = 1;\n");
    const dry = await releaseBuild({ tree, target, denyList: DENY, lastReview: async () => lastReview }, { run: stubbedRunner() });
    expect(dry.review).toMatchObject({ onRecord: true, sameFiles: false, differing: { count: 3, first: ["README.md", "mcp-server/src/a.ts", "mcp-server/src/b.ts"] } });
    expect(dry.review.says).toContain("Files of this tree that differ from the ones it read: 3, the first 3: README.md, mcp-server/src/a.ts, mcp-server/src/b.ts.");
  });

  it("names five of the files when more differ, counting a removed file", async () => {
    const lastReview = await readingTree();
    for (const name of ["c", "d", "e", "f", "g"]) put(`mcp-server/src/${name}.ts`, `export const ${name} = 1;\n`);
    rmSync(join(tree, "LICENSE"));
    const dry = await releaseBuild({ tree, target, denyList: DENY, lastReview: async () => lastReview }, { run: stubbedRunner() });
    expect(dry.review).toMatchObject({ sameFiles: false, differing: { count: 6, first: ["LICENSE", "mcp-server/src/c.ts", "mcp-server/src/d.ts", "mcp-server/src/e.ts", "mcp-server/src/f.ts"] } });
  });

  it("reports a review whose answer was unread, or that ended early, as one that found nothing readable", async () => {
    for (const [outcome, words] of [["unread", "was unread"], ["ended-early", "ended early"]] as const) {
      const lastReview = await readingTree({ outcome, findings: 0, proven: 0, shown: 0 });
      const dry = await releaseBuild({ tree, target, denyList: DENY, lastReview: async () => lastReview }, { run: stubbedRunner() });
      expect(dry.review).toMatchObject({ onRecord: true, outcome, findings: 0, sameFiles: true });
      expect(dry.review.says).toContain(`and ${words}: a review that found nothing readable.`);
    }
  });

  it("carries the same field in a real build, and does not stop it when the files differ", async () => {
    const lastReview = await readingTree({ state: { "README.md": "other" } });
    const built = await build({ lastReview: async () => lastReview });
    expect(built.review).toMatchObject({ onRecord: true, sameFiles: false });
    expect(built.archive).toBeDefined();
  });

  it("writes the same record into the archive with a review and without one", async () => {
    const lastReview = await readingTree();
    const withReview = await build({ trial: true, lastReview: async () => lastReview });
    const second = join(base, "second");
    const without = await build({ trial: true, target: second });
    const [first, again] = [join(base, "unpacked-with"), join(base, "unpacked-without")];
    await unpackArchive(withReview.archive as string, first);
    await unpackArchive(without.archive as string, again);
    expect(readRecord(again)).toEqual(readRecord(first));
    expect(JSON.stringify(readRecord(first))).not.toContain("review");
  });
});

describe("release-build, what waits for the person's look", () => {
  const plan = (milestone: string, outcomes: string[]): WaitingPlan => ({ project: "shop", milestone, builtAt: "2026-12-10T09:00:00.000Z", looks: outcomes.map((outcome) => ({ outcome, open: "docs/prices.md", see: "one line per price" })) });

  it("names each plan whose looks wait, in a dry run and in a build, and the build goes on", async () => {
    const waitingLooks = async () => [plan("prices", ["the price list reads well"]), plan("checkout", ["the page fits a phone", "the button reads well"])];
    const dry = await releaseBuild({ tree, target, denyList: DENY, waitingLooks }, { run: stubbedRunner() });
    expect(dry.waiting).toEqual({
      plans: [
        { milestone: "prices", builtAt: "2026-12-10T09:00:00.000Z", looks: ["the price list reads well"] },
        { milestone: "checkout", builtAt: "2026-12-10T09:00:00.000Z", looks: ["the page fits a phone", "the button reads well"] },
      ],
      says: "Nobody has looked yet at what only the person can judge in 2 plans of this tree: prices (1 look), checkout (2 looks). This build holds work the person has not seen.",
    });
    const built = await build({ waitingLooks });
    expect(built.waiting).toEqual(dry.waiting);
    expect(existsSync(built.archive as string)).toBe(true);
  });

  it("has no such field when nothing waits, or the plans cannot be read", async () => {
    for (const waitingLooks of [undefined, async () => [], async () => Promise.reject(new Error("two workspaces hold the project"))]) {
      const dry = await releaseBuild({ tree, target, denyList: DENY, ...(waitingLooks === undefined ? {} : { waitingLooks }) }, { run: stubbedRunner() });
      expect(dry.waiting).toBeUndefined();
    }
  });
});

describe("lowestNode", () => {
  it("is the highest lower bound among the production packages", () => {
    expect(lowestNode(JSON.stringify(LOCK))).toBe("20.1.0");
    expect(lowestNode(JSON.stringify({ packages: { "": {} } }))).toBe("0.0.0");
    expect(lowestNode(JSON.stringify({ packages: { "": { engines: { node: ">=22" } }, "node_modules/prod-package": { engines: { node: ">=18" } } } }))).toBe("22.0.0");
  });
});

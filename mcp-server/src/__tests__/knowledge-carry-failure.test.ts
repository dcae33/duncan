import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";

// The config module reads import.meta and cannot load under the test transform.
let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "workspaces", "main", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { keepCarry, planCarry } from "../knowledge/carry";
import * as plainWrite from "../utils/plain-write";
import { fingerprint, version } from "./helpers/install-fixture";
import { DECISION, MONEY, PROJECT, REPOSITORY, SLOTS, makeSharedFixture, put, type SharedFixture } from "./helpers/shared-fixture";

/** A carrying that fails puts everything back, and one cut off by force is said and goes on with the next run. */

jest.setTimeout(240_000);

let fx: SharedFixture;

beforeEach(async () => {
  fx = await makeSharedFixture("duncan-carry-failure-", "");
  TEST_ROOT = fx.install.root;
  rmSync(join(fx.repository, "docs"), { recursive: true });
  put(join(fx.own, "project.md"), "# bakery-shop\n\n## Vision\n\nBread before eight.\n");
  put(join(fx.own, DECISION), "# Money at the counter\n\nNobody pays on the web.\n");
  fx.write([SLOTS, MONEY]);
});

afterEach(async () => {
  await fx.cleanup();
});

const request = (to: "repository" | "workspace") => (to === "repository" ? { project: PROJECT, to, repository: REPOSITORY, topics: "all", decisions: "all" } : { project: PROJECT, to });
const roots = () => ({ rootDir: fx.install.root, projectsDir: join(fx.install.root, "workspaces", "main", "projects"), codebasesDir: join(fx.install.root, "codebases"), place: "main" });
const planned = (to: "repository" | "workspace") => planCarry(request(to), roots(), "2026-03-10");
// The history of the repository is left out: reading it moves no file of the person's.
const everything = (): string[] => fingerprint(fx.install.root).filter((line) => !/(^|\/)\.git(\/| )/.test(line) && !line.startsWith("engine/") && !line.startsWith(".ai/"));

describe.each(["repository", "workspace"] as const)("carrying to the %s", (to) => {
  beforeEach(async () => {
    if (to === "workspace") await keepCarry(await planned("repository"), fx.install.root, fx.own);
  });

  it("leaves every file as it was when a write fails, wherever it fails", async () => {
    const input = await planned(to);
    const before = everything();
    let steps = 0;
    for (let fails = 0; ; fails++) {
      let at = 0;
      const outcome = await keepCarry(input, fx.install.root, fx.own, () => {
        if (at++ === fails) throw new Error("the disk said no");
      }).then(() => "kept", (error: Error) => error.message);
      if (outcome === "kept") break;
      expect(outcome).toContain("Nothing was kept: the disk said no");
      expect(everything()).toEqual(before);
      steps++;
    }
    expect(steps).toBe(input.steps.length);
  });

  it("leaves every file as it was when a file does not read back as it was written", async () => {
    const input = await planned(to);
    const before = everything();
    const written = plainWrite.writePlain;
    const short = jest.spyOn(plainWrite, "writePlain").mockImplementation((path, content, place) => written(path, String(content).slice(1), place));
    const atomic = plainWrite.replacePlain;
    let isFirst = true;
    const cut = jest.spyOn(plainWrite, "replacePlain").mockImplementation((path, content, place) => {
      // The one write is spoiled and not the putting back.
      atomic(path, isFirst ? String(content).slice(1) : content, place);
      isFirst = false;
    });
    await expect(keepCarry(input, fx.install.root, fx.own)).rejects.toThrow("does not read back as it was written");
    short.mockRestore();
    cut.mockRestore();
    expect(everything()).toEqual(before);
  });

  it("is said by validate or finished by the next run when it is stopped by force after any write", async () => {
    const input = await planned(to);
    const stops: string[] = [];
    await keepCarry(input, fx.install.root, fx.own, () => {
      const stop = join(fx.install.base, `stop-${stops.length}`);
      cpSync(fx.install.root, stop, { recursive: true, verbatimSymlinks: true });
      stops.push(stop);
    });
    // The first copy is from before any write.
    for (const stop of stops.slice(1)) {
      const run = (command: string, data: unknown) => {
        const { status, stdout, stderr } = spawnSync("node", [join(stop, "engine", version, "mcp-server", "dist", "cli.js"), command, JSON.stringify(data)], { cwd: fx.install.base, encoding: "utf-8", env: fx.install.environment() });
        return { status, answer: JSON.parse(status === 0 ? stdout : stderr) as Record<string, any> };
      };
      const rules = () => (run("validate", { project: PROJECT }).answer.violations as { rule: string }[] | undefined ?? []).map(({ rule }) => rule).filter((rule) => rule.startsWith("knowledge-"));
      const isLineThere = /\*\*Shared pages\*\*/.test(readFileSync(join(stop, relative(fx.install.root, fx.own), "project.md"), "utf-8"));
      // Before the line is set the workspace's pages count alone, and nothing is wrong yet.
      if (to === "repository" && !isLineThere) expect(rules()).toEqual([]);
      else {
        execFileSync("git", ["-C", join(stop, relative(fx.install.root, fx.repository)), "add", "-A"]);
        // From then on the names stand in two places, which validate says.
        expect(rules()).toContain("knowledge-two-places");
      }
      const again = run("knowledge-place", request(to));
      if (again.status !== 0) {
        expect(again.answer.error).toContain("nothing to do");
      } else {
        const kept = run("keep", { name: again.answer.name, mark: again.answer.mark, approved: true });
        expect({ status: kept.status, error: kept.answer.error }).toEqual({ status: 0, error: undefined });
      }
      // A new file counts for validate once it is staged, which the command leaves to the person.
      execFileSync("git", ["-C", join(stop, relative(fx.install.root, fx.repository)), "add", "-A"]);
      expect(rules()).toEqual([]);
    }
    expect(stops.length).toBe(input.steps.length);
  });
});

describe("a carrying stopped before README.md", () => {
  it("is finished by the next run, which writes it", async () => {
    const input = await planned("repository");
    const readme = join(fx.repository, "docs", "project", "README.md");
    const at = input.steps.findIndex((step) => "file" in step && step.file.endsWith("README.md"));
    const stop = join(fx.install.base, "stopped");
    let step = 0;
    await keepCarry(input, fx.install.root, fx.own, () => {
      if (step++ === at) cpSync(fx.install.root, stop, { recursive: true, verbatimSymlinks: true });
    });
    rmSync(fx.install.root, { recursive: true, force: true });
    cpSync(stop, fx.install.root, { recursive: true, verbatimSymlinks: true });
    expect(existsSync(readme)).toBe(false);
    const next = await planned("repository");
    expect(next.text).toContain("docs/project/README.md, which says what the folder holds");
    await keepCarry(next, fx.install.root, fx.own);
    expect(existsSync(readme)).toBe(true);
  });
});

describe("a carrying stopped inside one write", () => {
  const built = () => fx.run("knowledge-place", request("repository"));
  const inRepository = (...path: string[]): string => join(fx.repository, "docs", "project", ...path);
  const left = (): string[] => (existsSync(inRepository()) ? readdirSync(inRepository(), { recursive: true }).map(String).filter((name) => name.endsWith(".tmp")) : []);
  const keepBuilt = () => {
    const answer = built();
    expect(answer.answer.error).toBeUndefined();
    expect(fx.keep(answer.answer).status).toBe(0);
    return answer.answer.text as string;
  };

  it("writes a new file beside and then puts it in its place", async () => {
    const beside: string[] = [];
    const real = plainWrite.replacePlain;
    const spy = jest.spyOn(plainWrite, "replacePlain").mockImplementation((path, content, place) => {
      beside.push(relative(fx.install.root, path));
      real(path, content, place);
    });
    const input = await planned("repository");
    await keepCarry(input, fx.install.root, fx.own);
    spy.mockRestore();
    expect(beside.sort()).toEqual(input.steps.flatMap((step) => ("file" in step ? [step.file] : [])).sort());
  });

  it("names what was left beside in validate, and clears it on the next yes, saying so", () => {
    const name = "payment.md.4242.0123abcd.duncan.tmp";
    put(inRepository("knowledge", name), "half a pa");
    put(join(fx.own, "knowledge", "_carried", "2026-03-09", "INDEX.md.7.89abcdef.duncan.tmp"), "half");
    const findings = () => (fx.run("validate", { project: PROJECT }).answer.violations as { rule: string; artifact: string }[]).filter(({ rule }) => rule === "knowledge-left-over").map(({ artifact }) => artifact);
    // Before the line: the repository is known from the sources of the project's pages.
    expect(findings()).toHaveLength(2);
    expect(findings().join()).toContain(name);
    const text = keepBuilt();
    expect(text).toContain("Left by a run that was cut off, and cleared:");
    expect(text).toContain(name);
    expect(left()).toEqual([]);
    expect(findings()).toEqual([]);
  });

  it("clears it where nothing else is left to do", () => {
    keepBuilt();
    put(inRepository("README.md.4242.0123abcd.duncan.tmp"), "half");
    const answer = built();
    expect(answer.answer.error).toBeUndefined();
    expect(answer.answer.text).toContain("No file of yours is carried");
    expect(fx.keep(answer.answer).status).toBe(0);
    expect(left()).toEqual([]);
  });

  it("never clears or names a file that Duncan did not write", () => {
    const others = ["payment.md.tmp", "payment.md.4242.0123abcd.tmp", "notes.duncan.tmp"].map((name) => inRepository("knowledge", name));
    for (const file of others) put(file, "somebody else's");
    keepBuilt();
    for (const file of others) expect(readFileSync(file, "utf-8")).toBe("somebody else's");
    expect((fx.run("validate", { project: PROJECT }).answer.violations as { rule: string }[] | undefined ?? []).filter(({ rule }) => rule === "knowledge-left-over")).toEqual([]);
  });
});

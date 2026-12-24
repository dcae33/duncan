import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runProgram, type RunResult } from "../release/archive";
import { WALK_STEPS, walkArchive, type WalkReport } from "../release/walk";
import { answerOf, takeSteps, WrongStep, type Walk, type WalkStep } from "../release/walk-step";
import { builtCommand } from "./helpers/built-command";
import { stageCheckout, type CheckoutArchive } from "./helpers/archive-fixture";
import { watchReleaseFolders } from "./helpers/temporary-folders";

/** The walk: how it goes on past a wrong step, and one whole walk of an archive of this checkout with faults planted in it. */

const result = (status: number, stdout: string, stderr = ""): RunResult => ({ status, stdout, stderr });

describe("the steps of a walk", () => {
  const walk = { version: "1.0.0", engineDir: "engine", start: async () => result(0, "Commands:\n  known-one   Does it\n") } as unknown as Walk;
  const step = (name: string, rest: Partial<WalkStep> = {}): WalkStep => ({ name, expects: `${name} is right`, run: async () => undefined, ...rest });

  it("keeps a wrong step with what came, names what needed it as not tried, and goes on", async () => {
    const results = await takeSteps(walk, [
      step("first", { run: async () => Promise.reject(new WrongStep("exit 1: no")) }),
      step("second", { needs: ["first"] }),
      step("third", { needs: ["second"] }),
      step("broken", { run: async () => Promise.reject(new TypeError("the step's own fault")) }),
      step("apart"),
    ]);
    expect(results.map(({ name, outcome }) => `${name} ${outcome}`)).toEqual(["first wrong", "second not-tried", "third not-tried", "broken wrong", "apart right"]);
    expect(results[0]).toMatchObject({ came: "exit 1: no" });
    expect(results[2]).toMatchObject({ because: "earlier-step", reason: "it needs second" });
    expect(results[3]).toMatchObject({ came: expect.stringContaining("the step's own fault") });
  });

  it("tells a command the version lacks and a program the system lacks from a step held back by a wrong one", async () => {
    const results = await takeSteps(walk, [
      step("older", { uses: ["known-one", "later-one"] }),
      step("elsewhere", { lacking: () => "git is not on this machine" }),
      step("on-elsewhere", { needs: ["elsewhere"] }),
      step("wrong", { run: async () => Promise.reject(new WrongStep("no")) }),
      step("on-both", { needs: ["elsewhere", "wrong"] }),
    ]);
    expect(results.map((entry) => (entry.outcome === "not-tried" ? `${entry.because}: ${entry.reason}` : entry.outcome))).toEqual([
      "version: version 1.0.0 has no command later-one",
      "system: git is not on this machine",
      "system: it needs elsewhere",
      "wrong",
      "earlier-step: it needs elsewhere, wrong",
    ]);
  });

  it("takes steps that stand apart side by side, and any other alone", async () => {
    let running = 0;
    const together: string[] = [];
    const run = (name: string) => async (): Promise<void> => {
      running++;
      await new Promise((resolve) => setImmediate(resolve));
      together.push(`${name} ${running}`);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
    };
    await takeSteps(walk, [step("one", { run: run("one") }), ...["a", "b"].map((name) => step(name, { isApart: true, run: run(name) })), step("last", { run: run("last") })]);
    expect(together).toEqual(["one 1", "a 2", "b 2", "last 1"]);
  });

  it("reads the answer after what a check printed, and takes a bad end or no JSON as wrong", () => {
    expect(answerOf(result(0, 'a test {\n{\n  "status": "done",\n  "checks": {\n    "ran": []\n  }\n}\n'))).toEqual({ status: "done", checks: { ran: [] } });
    expect(() => answerOf(result(1, "", "no such project"))).toThrow("exit 1: no such project");
    expect(() => answerOf(result(0, "done"))).toThrow("an answer that is no JSON");
  });

  it("gives each step a name of its own in kebab-case, after the steps it needs", () => {
    const names = WALK_STEPS.map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(["install-init", "workspaces", "setup-complete", "init", "gen-init-files", "sync-wrappers", "launcher-workspaces", "night-shift-run-dry-run"]));
    expect(names.at(-1)).toBe("engine-verify");
    expect(names.filter((name) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))).toEqual([]);
    expect(WALK_STEPS.flatMap((entry, index) => (entry.needs ?? []).filter((need) => !names.slice(0, index).includes(need)).map((need) => `${entry.name} needs ${need}`))).toEqual([]);
  });
});

describe("a walk of an archive", () => {
  let checkout: CheckoutArchive;
  let foldersLeft: () => string[];
  let report: WalkReport;

  beforeAll(async () => {
    foldersLeft = watchReleaseFolders();
    builtCommand();
    checkout = await stageCheckout("release-walk-");
    // Three faults: a review that finds the guide's plan wanting, a night that writes into the engine folder, and a page the start pages name that is not there.
    const cli = join(checkout.stageDir, "mcp-server", "dist", "cli.js");
    const lines = (await readFile(cli, "utf-8")).split("\n");
    const planted = `if (process.argv[2] === "review-plan") { console.error("planted: no review"); process.exit(1); }
if (process.argv[2] === "night-shift-run") (await import("node:fs")).writeFileSync(new URL("../../stray.txt", import.meta.url), "stray");`;
    await writeFile(cli, [lines[0], planted, ...lines.slice(1)].join("\n"), "utf-8");
    await rm(join(checkout.stageDir, "domains", "it", "agent-rules.md"));
    report = await walkArchive({ archivePath: await checkout.pack("planted") });
  }, 240_000);
  afterAll(async () => {
    await checkout.cleanup();
    expect(foldersLeft()).toEqual([]);
  });

  it("names every wrong step with what came, and tries all that does not need them", () => {
    const canSwitchOff = runProgram("unshare", ["--user", "--map-root-user", "--net", "true"]).status === 0;
    expect(report).toMatchObject({ version: checkout.version, system: process.platform, network: canSwitchOff ? "off" : "on" });
    expect(report.networkNote === undefined).toBe(canSwitchOff);
    const came = (name: string): string => report.steps.flatMap((entry) => (entry.name === name && entry.outcome === "wrong" ? [entry.came] : [])).join();
    expect({ wrong: report.wrong, came: report.wrong.map(came) }).toEqual({
      wrong: ["start-page", "review-plan", "engine-verify"],
      came: [expect.stringContaining("domains/it/agent-rules.md"), expect.stringContaining("planted: no review"), expect.stringContaining("stray.txt")],
    });
    expect(report.right + report.wrong.length + report.notTried.length).toBe(WALK_STEPS.length + 1);
    expect(report.steps.filter((entry) => entry.outcome === "not-tried" && entry.because !== "system")).toEqual([]);
  });

  it("takes an archive that cannot start as wrong from its first command, with the package it lacks", async () => {
    await rm(join(checkout.stageDir, "mcp-server", "node_modules", "yaml"), { recursive: true });
    const broken = await walkArchive({ archivePath: await checkout.pack("broken") });
    expect(broken.wrong).toEqual(expect.arrayContaining(["install-init"]));
    expect(broken.steps[1]).toMatchObject({ name: "install-init", came: expect.stringContaining("yaml") });
    expect(broken.notTried).toContain("complete");
  }, 60_000);

  it("takes a file that is no archive as wrong at unpack, and tries nothing", async () => {
    const path = join(checkout.base, "no-archive.tar.gz");
    await writeFile(path, "no archive", "utf-8");
    const none = await walkArchive({ archivePath: path });
    expect({ wrong: none.wrong, notTried: none.notTried.length }).toEqual({ wrong: ["unpack"], notTried: WALK_STEPS.length });
  });
});

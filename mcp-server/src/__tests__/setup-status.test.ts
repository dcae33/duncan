import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// status -> models/status -> the model setting -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { sandboxStatus } from "../models/status";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { SETUP_STATE_PATH } from "../setup/state";
import { setupStatus } from "./helpers/handed-in";
import { machineCheck } from "./helpers/sandbox-fixture";
import { treeRoot } from "./helpers/install-fixture";

/** The first run's setup on a full install and on a trial: its status says which, in the words of models-status. */

let root: string;
let withBubblewrap: NodeJS.ProcessEnv;
let withoutBubblewrap: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "setup-status-"));
  // A path with a bubblewrap and one with none, made of the programs they are given.
  const bin = (name: string, programs: string[]): NodeJS.ProcessEnv => {
    const folder = join(root, name);
    mkdirSync(folder);
    for (const program of programs) symlinkSync(execFileSync("which", [program], { encoding: "utf-8" }).trim(), join(folder, program));
    return { PATH: folder };
  };
  withoutBubblewrap = bin("bin-without", ["node"]);
  withBubblewrap = machineCheck.available ? bin("bin-with", ["node", "bwrap"]) : withoutBubblewrap;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("the setup's status", () => {
  (machineCheck.available ? it : it.skip)("says full on a machine that can build the sandbox", async () => {
    expect((await setupStatus(root, withBubblewrap)).install).toBe("full: this machine can build the sandbox, and the sessions Duncan starts run in it");
  });

  it("says trial on a machine that cannot, with why, what a trial has and lacks and the line that makes it full", async () => {
    const { install } = await setupStatus(root, withoutBubblewrap);
    expect(install).toBe(sandboxStatus(root, withoutBubblewrap).install);
    expect(install).toMatch(/^trial: this machine cannot build the sandbox: bubblewrap is not installed/);
    for (const part of ["A trial has the workflow", "It lacks everything Duncan starts by itself", `Install bubblewrap with: ${INSTALL_LINE}`]) expect(install).toContain(part);
  });

  it("keeps the state of the gate beside it: a fresh install is gated, and one with no state file is not", async () => {
    expect(await setupStatus(root, withoutBubblewrap)).toMatchObject({ present: false, gated: false, completed: true });
    mkdirSync(join(root, ".ai"));
    writeFileSync(join(root, SETUP_STATE_PATH), "v: 1\ncompleted: false\nacts: {}\n");
    expect(await setupStatus(root, withoutBubblewrap)).toMatchObject({ present: true, gated: true, completed: false, acts: {} });
  });
});

describe("the first act of the setup", () => {
  const foundation = readFileSync(join(treeRoot, "domains", "it", "playbooks", "start-here", "act-0-foundation.md"), "utf-8");

  it("tells the person once whether the install is full or a trial, from the status's answer, and goes on", () => {
    for (const phrase of ["Say once whether the install is full or a trial", "setup '{\"action\":\"status\"}'", "`install`", "the workflow is whole on a trial", "not again in the later acts"]) expect(foundation).toContain(phrase);
  });
});

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// run -> mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { SANDBOX_SETTING_FILE } from "../secrets/vendor-files";
import { readEngineState } from "../upgrade/state";
import type { UpgradeReport } from "../upgrade/run";
import { upgrade } from "./helpers/handed-in";
import type { Migration } from "../upgrade/registry";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { sandboxStatus } from "../models/status";
import { machineCheck } from "./helpers/sandbox-fixture";

/** The upgrade's report on a full install, on a trial, and on an install that still holds the old file. */

let root: string;
let withBubblewrap: NodeJS.ProcessEnv;
let withoutBubblewrap: NodeJS.ProcessEnv;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "upgrade-sandbox-"));
  mkdirSync(join(root, "workspaces", "work"), { recursive: true });
  writeFileSync(join(root, "workspaces", "work", "workspace.yaml"), "name: work\nsphere: work\nboundary: never-leaves\n");
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\nengine:\n  version: 1.0.0\n  migrations: []\n");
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

const marker: Migration = {
  id: "001-a",
  version: "1.1.0",
  description: "marks 001-a",
  async plan() {
    return [{ kind: "create", path: "001-a.marker" }];
  },
  async apply() {
    writeFileSync(join(root, "001-a.marker"), "done");
    return { changed: ["001-a.marker"], needsOperator: [] };
  },
};

const run = (environment: NodeJS.ProcessEnv, dryRun = true): Promise<UpgradeReport> => upgrade({ rootDir: root, domain: "it", engineVersion: "1.1.0", migrations: [marker], notesText: "# Upgrade notes\n\n## 1.1.0\n\nRead this first.\n", dryRun, environment });
const oldFile = (): string => join(root, SANDBOX_SETTING_FILE);

describe("on a full install", () => {
  (machineCheck.available ? it : it.skip)("says full in the status's words, has no finding and adds nothing to what the operator must do", async () => {
    const report = await run(withBubblewrap);
    expect(report.status).toBe("pending");
    expect(report.sandbox).toEqual(sandboxStatus(root, withBubblewrap));
    expect(report.sandbox).toEqual({
      install: "full: this machine can build the sandbox, and the sessions Duncan starts run in it",
      machine: `can build the sandbox: bubblewrap ${machineCheck.version}`,
      sessions: "sandboxed",
    });
    expect(report.needsOperator).toEqual([]);
  });
});

describe("on a trial", () => {
  it("says before anything is applied that the install is a trial, in the status's words: why, what it has and lacks, and the line that makes it full", async () => {
    const report = await run(withoutBubblewrap);
    expect(report.status).toBe("pending");
    expect(report.dryRun).toBe(true);
    const status = sandboxStatus(root, withoutBubblewrap);
    const finding = `This install is a ${status.install}`;
    expect(finding).toMatch(/^This install is a trial: this machine cannot build the sandbox: bubblewrap is not installed/);
    expect(finding).toContain(`Install bubblewrap with: ${INSTALL_LINE}`);
    expect(report.sandbox).toEqual({ ...status, finding });
    expect(report.needsOperator[0]).toBe(finding);
    expect(readEngineState(root)).toEqual({ version: "1.0.0", migrations: [] });
  });

  it("is a finding and not a refusal: the upgrade applies, and says the same in its report", async () => {
    const report = await run(withoutBubblewrap, false);
    expect(report.status).toBe("applied");
    expect(report.applied.map((item) => item.id)).toEqual(["001-a"]);
    expect(report.sandbox.finding).toContain(`Install bubblewrap with: ${INSTALL_LINE}`);
    expect(report.needsOperator[0]).toBe(report.sandbox.finding);
    expect(readEngineState(root)).toEqual({ version: "1.1.0", migrations: ["001-a"] });
  });

  it("puts the machine's finding before the notes the report holds, in the report's order", async () => {
    const report = await run(withoutBubblewrap);
    const keys = Object.keys(report);
    expect(keys.indexOf("sandbox")).toBeLessThan(keys.indexOf("notes"));
    expect(report.notes.map((note) => note.version)).toEqual(["1.1.0"]);
  });
});

describe("an install that still holds the old file", () => {
  it("is told the file is no longer read and may be removed, among what is left to the person, whatever it says, full or trial, and the file stays", async () => {
    for (const text of ["sessions: open\n", "sessions: pasted-secret-like-value\n"]) {
      writeFileSync(oldFile(), text);
      for (const environment of [withBubblewrap, withoutBubblewrap]) {
        const report = await run(environment);
        const told = `${oldFile()} is no longer read, whatever it says: the sessions Duncan starts run in the sandbox, or are refused on a trial. It may be removed; Duncan leaves it in place.`;
        expect(report.sandbox.oldSetting).toBe(told);
        expect(report.needsOperator).toContain(told);
        expect(report.sandbox.sessions).not.toContain("open");
        expect(JSON.stringify(report)).not.toContain("pasted-secret");
      }
      await run(withoutBubblewrap, false);
      expect(readFileSync(oldFile(), "utf-8")).toBe(text);
      rmSync(join(root, "001-a.marker"), { force: true });
      writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: work\nworkspaces:\n  - name: work\n    path: workspaces/work\nengine:\n  version: 1.0.0\n  migrations: []\n");
    }
  });
});

describe("every other report", () => {
  it("carries the same part when nothing is pending, and when the tree is older than the recorded version", async () => {
    const current = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [], environment: withoutBubblewrap });
    expect(current.status).toBe("current");
    expect(current.sandbox.finding).toMatch(/^This install is a trial/);
    const refused = await upgrade({ rootDir: root, domain: "it", engineVersion: "0.9.0", migrations: [], environment: withoutBubblewrap });
    expect(refused.status).toBe("refused");
    expect(refused.sandbox.machine).toContain("cannot build the sandbox");
  });
});

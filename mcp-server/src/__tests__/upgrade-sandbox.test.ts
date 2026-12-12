import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// run -> mount -> skill-wrappers -> metadata/files -> config (import.meta).
jest.mock("../config.js", () => ({ config: {} }));

import { readEngineState } from "../upgrade/state";
import { upgrade, type UpgradeReport } from "../upgrade/run";
import type { Migration } from "../upgrade/registry";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { machineCheck } from "./helpers/sandbox-fixture";

/** The upgrade's report on a machine with bubblewrap, one without, and an install whose setting is open or wrong. */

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
const setting = (text: string): void => writeFileSync(join(root, "session-sandbox.yaml"), text);

describe("on a machine with bubblewrap", () => {
  (machineCheck.available ? it : it.skip)("says it can build the sandbox, has no finding and adds nothing to what the operator must do", async () => {
    const report = await run(withBubblewrap);
    expect(report.status).toBe("pending");
    expect(report.sandbox).toEqual({
      machine: `can build the sandbox: bubblewrap ${machineCheck.version}`,
      setting: "sandboxed, as nothing is set (session-sandbox.yaml is not there)",
      sessions: "sandboxed",
    });
    expect(report.needsOperator).toEqual([]);
  });
});

describe("on a machine without bubblewrap", () => {
  it("tells before anything is applied that sessions will be refused until it is installed, with the line, and that the setting is the other way, kept and not endorsed", async () => {
    const report = await run(withoutBubblewrap);
    expect(report.status).toBe("pending");
    expect(report.dryRun).toBe(true);
    const finding = `The sessions Duncan starts will be refused until bubblewrap is installed: this machine cannot build the sandbox: bubblewrap is not installed: there is no bwrap on the path. Install bubblewrap with: ${INSTALL_LINE}. The other way is the setting ${join(root, "session-sandbox.yaml")} with sessions: open, which Duncan keeps and does not endorse: sessions then run outside the sandbox.`;
    expect(report.sandbox).toMatchObject({ sessions: expect.stringContaining("would be refused") as string, finding });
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

describe("an install whose setting is open", () => {
  it("is told so by name, as kept and not endorsed, with or without bubblewrap, and is not told sessions will be refused", async () => {
    setting("sessions: open\n");
    for (const environment of [withBubblewrap, withoutBubblewrap]) {
      const report = await run(environment);
      expect(report.sandbox.finding).toBe(`This install's setting ${join(root, "session-sandbox.yaml")} is open, so the sessions Duncan starts run outside the sandbox. Duncan keeps that setting and does not endorse it.`);
      expect(report.sandbox.sessions).toBe("open, outside the sandbox, by this install's setting");
      expect(report.needsOperator).toEqual([]);
    }
  });
});

describe("an install whose setting is wrong", () => {
  it("is told no session runs until it is mended, and the value is not repeated", async () => {
    setting("sessions: pasted-secret-like-value\n");
    const report = await run(withBubblewrap);
    expect(report.sandbox.finding).toBe(`The setting ${join(root, "session-sandbox.yaml")} is wrong, so no session Duncan starts runs until it is mended: ${join(root, "session-sandbox.yaml")}: sessions: must be sandboxed or open`);
    expect(JSON.stringify(report)).not.toContain("pasted-secret");
    expect(report.needsOperator[0]).toBe(report.sandbox.finding);
  });
});

describe("every other report", () => {
  it("carries the same part when nothing is pending, and when the tree is older than the recorded version", async () => {
    const current = await upgrade({ rootDir: root, domain: "it", engineVersion: "1.0.0", migrations: [], environment: withoutBubblewrap });
    expect(current.status).toBe("current");
    expect(current.sandbox.finding).toContain("will be refused");
    const refused = await upgrade({ rootDir: root, domain: "it", engineVersion: "0.9.0", migrations: [], environment: withoutBubblewrap });
    expect(refused.status).toBe("refused");
    expect(refused.sandbox.machine).toContain("cannot build the sandbox");
  });
});

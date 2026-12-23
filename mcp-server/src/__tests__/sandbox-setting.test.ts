import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRunSettings, moneyDenials } from "../benchmark/run-dir";
import { buildCompactionSettings, buildNightSettings } from "../night/settings";
import { INSTALL_LINE } from "../sandbox/bubblewrap";
import { becomingFull, installStanding, trialSentence, type TrialStanding } from "../sandbox/setting";
import { SANDBOX_SETTING_FILE } from "../secrets/vendor-files";
import { machineCheck } from "./helpers/sandbox-fixture";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sandbox-setting-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const NO_BUBBLEWRAP = "bubblewrap is not installed: there is no bwrap on the path";

describe("full or trial, from the machine alone", () => {
  it("is full where the machine can build the sandbox, with bubblewrap's program and version", () => {
    if (!machineCheck.available) return;
    expect(installStanding()).toEqual({ kind: "full", program: machineCheck.program, version: machineCheck.version });
  });

  it("is a trial where it cannot, with the check's reason and the line that makes it full", () => {
    expect(installStanding({ PATH: join(root, "empty") }, "linux")).toEqual({ kind: "trial", reason: NO_BUBBLEWRAP, fullLine: INSTALL_LINE });
  });

  it("is a trial with no line where the check's line does not apply, on a system that is not Linux", () => {
    expect(installStanding(process.env, "darwin")).toEqual({ kind: "trial", reason: expect.stringContaining("not Linux") as string });
  });

  describe("with a bubblewrap that is there and will not do", () => {
    /** The standing of a machine whose bubblewrap is a script of the test's. */
    const standingWith = (script: string): TrialStanding => {
      const program = join(root, "bwrap");
      writeFileSync(program, `#!/bin/sh\n${script}\n`);
      chmodSync(program, 0o755);
      const standing = installStanding({ PATH: root }, "linux");
      if (standing.kind === "full") throw new Error("the stand-in was taken for one that builds a sandbox");
      expect(standing.found).toBe(program);
      expect(standing.fullLine).toBeUndefined();
      return standing;
    };

    it("names the version needed where it is too old, and what brings a newer one", () => {
      const standing = standingWith('echo "bubblewrap 0.6.1"');
      expect(standing.reason).toContain("bubblewrap 0.6.1 is older than 0.8.0");
      expect(becomingFull(standing)).toBe(
        `The install becomes full once bubblewrap 0.8.0 or later is installed in place of the older one. On Debian and Ubuntu ${INSTALL_LINE} brings the version the system's packages hold; where that one is too old as well, a newer release of the system has it.`,
      );
    });

    it("names the program where the kernel refuses, or where it does not say its version, and gives no line that installs it", () => {
      for (const [script, reason] of [
        ['[ "$1" = --version ] && { echo "bubblewrap 0.9.0"; exit 0; }\nexit 1', "the kernel does not let an ordinary user build a sandbox here"],
        ["exit 0", "did not say its version"],
      ]) {
        const standing = standingWith(script);
        expect(standing.reason).toContain(reason);
        expect(becomingFull(standing)).toBe(`The install becomes full once ${join(root, "bwrap")} can build a sandbox on this machine: put right what the check found.`);
        expect(trialSentence(standing)).not.toContain(INSTALL_LINE);
      }
    });
  });

  it("says the trial's sentence: a trial, why, what works and what does not, and what makes it full", () => {
    expect(trialSentence({ kind: "trial", reason: NO_BUBBLEWRAP, fullLine: INSTALL_LINE })).toBe(
      `This install is a trial of Duncan, since this machine cannot build the sandbox: ${NO_BUBBLEWRAP}. The workflow works here; what Duncan starts by itself, a model session, does not. The install becomes full once bubblewrap is installed. Install bubblewrap with: ${INSTALL_LINE}`,
    );
    expect(trialSentence({ kind: "trial", reason: "this system is not Linux" })).toBe(
      "This install is a trial of Duncan, since this machine cannot build the sandbox: this system is not Linux. The workflow works here; what Duncan starts by itself, a model session, does not. An install becomes full on Linux with bubblewrap installed.",
    );
  });
});

describe("the source", () => {
  const sourceRoot = join(__dirname, "..");
  const sources = (readdirSync(sourceRoot, { recursive: true }) as string[]).filter((path) => path.endsWith(".ts") && !path.startsWith("__tests__"));
  const naming = (word: string): string[] => sources.filter((path) => readFileSync(join(sourceRoot, path), "utf-8").includes(word)).sort();

  it("has no reader of the old file: only the status names it, to say it is no longer read", () => {
    expect(naming(SANDBOX_SETTING_FILE)).toEqual([join("secrets", "vendor-files.ts")]);
    const users = naming("SANDBOX_SETTING_FILE").filter((path) => path !== join("secrets", "vendor-files.ts"));
    expect(users).toEqual([join("models", "status.ts")]);
    for (const path of users) {
      const lines = readFileSync(join(sourceRoot, path), "utf-8").split("\n").filter((line) => line.includes("SANDBOX_SETTING_FILE") && !line.startsWith("import"));
      expect(lines.join("\n")).not.toMatch(/read|parse|open/i);
    }
    expect(readFileSync(join(sourceRoot, "sandbox", "setting.ts"), "utf-8")).not.toContain("node:fs");
    expect(readFileSync(join(sourceRoot, "secrets", "vendor-files.ts"), "utf-8")).not.toContain("node:fs");
  });

  it("hands the value that runs a session outside the sandbox only in code: the starter alone names it, and the built command never passes it", () => {
    expect(naming("outsideSandboxForTests")).toEqual([join("models", "session.ts")]);
  });
});

describe("the settings of a session with nobody watching", () => {
  type Permissions = { allow: string[]; deny: string[] };
  const permissionsOf = (settings: Record<string, unknown>): Permissions => settings.permissions as Permissions;
  const naming = (rules: string[]): string[] => rules.filter((rule) => rule.includes(SANDBOX_SETTING_FILE));

  it("no longer guard the old file, which means nothing now, in the night's probe, memory compaction and a benchmark run, with an install named and without", () => {
    for (const installRoot of [undefined, root]) {
      const given = installRoot === undefined ? {} : { installRoot };
      expect(naming(moneyDenials(installRoot))).toEqual([]);
      expect(naming(permissionsOf(buildNightSettings({ workDir: "/abs/run", nightDir: "/abs/night", ...given })).deny)).toEqual([]);
      expect(naming(permissionsOf(buildCompactionSettings({ workDir: "/cache/work", memoryDir: "/repo/memory", cliPath: "/repo/cli.js", ...given })).deny)).toEqual([]);
      expect(naming(permissionsOf(buildRunSettings({}, "/abs/run", [], {}, [], installRoot)).deny)).toEqual([]);
    }
  });
});

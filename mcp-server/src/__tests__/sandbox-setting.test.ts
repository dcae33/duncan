import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRunSettings, moneyDenials } from "../benchmark/run-dir";
import { buildCompactionSettings, buildNightSettings } from "../night/settings";
import { SANDBOX_SETTING_DENIALS, SANDBOX_SETTING_FILE, readSandboxSetting } from "../sandbox/setting";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sandbox-setting-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (text: string): void => writeFileSync(join(root, SANDBOX_SETTING_FILE), text);

describe("the setting that runs sessions open", () => {
  it("is sandboxed when there is no file", () => {
    expect(readSandboxSetting(root)).toEqual({ state: "sandboxed", path: join(root, SANDBOX_SETTING_FILE) });
  });

  it("reads sandboxed and open", () => {
    write("sessions: sandboxed\n");
    expect(readSandboxSetting(root).state).toBe("sandboxed");
    write("sessions: open\n");
    expect(readSandboxSetting(root).state).toBe("open");
  });

  it.each([
    ["another word", "sessions: opened\n", "sessions: must be sandboxed or open"],
    ["a word in capitals", "sessions: Open\n", "sessions: must be sandboxed or open"],
    ["true", "sessions: true\n", "sessions: must be sandboxed or open"],
    ["no value", "sessions:\n", "sessions: must be sandboxed or open"],
    ["an empty file", "", "must hold the one line sessions: sandboxed, or sessions: open"],
    ["a list", "- open\n", "must hold the one line sessions: sandboxed, or sessions: open"],
    ["a field of its own", "sessions: open\nreally: yes\n", "really: does not belong here"],
    ["text that is not YAML", "sessions: [open\n", "cannot be read as YAML"],
  ])("names %s as a problem and never reads it as open", (_name, text, problem) => {
    write(text);
    const reading = readSandboxSetting(root);
    expect(reading).toEqual({ state: "wrong", path: join(root, SANDBOX_SETTING_FILE), problems: [`${join(root, SANDBOX_SETTING_FILE)}: ${problem}`] });
  });

  it("never repeats a value it does not know, which may be something pasted in the wrong place", () => {
    write("sessions: invented-secret-value\n");
    expect(JSON.stringify(readSandboxSetting(root))).not.toContain("invented-secret-value");
  });
});

describe("an agent's hands off the setting", () => {
  type Permissions = { allow: string[]; deny: string[] };
  const permissionsOf = (settings: Record<string, unknown>): Permissions => settings.permissions as Permissions;
  const denied = (deny: string[]): void => expect(deny).toEqual(expect.arrayContaining([...SANDBOX_SETTING_DENIALS]));

  it("denies editing, writing and naming the file in a command", () => {
    expect(SANDBOX_SETTING_DENIALS).toEqual([`Edit(**/${SANDBOX_SETTING_FILE})`, `Write(**/${SANDBOX_SETTING_FILE})`, `Bash(*${SANDBOX_SETTING_FILE}*)`]);
  });

  it("is in the one list that also denies the spending limit and the install's settings file", () => {
    denied(moneyDenials());
    denied(moneyDenials(root));
  });

  it("is in the settings of the night's probe, of memory compaction and of a benchmark run, with an install named and without", () => {
    for (const installRoot of [undefined, root]) {
      const given = installRoot === undefined ? {} : { installRoot };
      denied(permissionsOf(buildNightSettings({ workDir: "/abs/run", nightDir: "/abs/night", ...given })).deny);
      denied(permissionsOf(buildCompactionSettings({ workDir: "/cache/work", memoryDir: "/repo/memory", cliPath: "/repo/cli.js", ...given })).deny);
      denied(permissionsOf(buildRunSettings({}, "/abs/run", [], {}, [], installRoot)).deny);
    }
  });

  it("allows nothing that would let a session write the file", () => {
    const allowed = [
      ...permissionsOf(buildNightSettings({ workDir: "/abs/run", nightDir: "/abs/night", installRoot: root })).allow,
      ...permissionsOf(buildCompactionSettings({ workDir: "/cache/work", memoryDir: "/repo/memory", cliPath: "/repo/cli.js", installRoot: root })).allow,
    ];
    expect(allowed.filter((rule) => rule.includes(SANDBOX_SETTING_FILE))).toEqual([]);
  });
});

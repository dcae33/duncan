import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeRecord, writeRecord } from "../release/record.js";
import { makeInstallFixture, version, type InstallFixture } from "./helpers/install-fixture.js";

/** engine-verify and the release lines of workspaces, through the real CLI on a fixture install. */

const details = {
  version,
  commit: "0123456789abcdef0123456789abcdef01234567",
  node: "20.0.0",
  trial: false,
  suite: { tests: 10, passed: 10, skipped: 0 },
  scan: { findings: 0 },
};

describe("engine-verify", () => {
  let fixture: InstallFixture;

  beforeAll(async () => {
    fixture = await makeInstallFixture("engine-verify-");
    writeRecord(fixture.engineDir, makeRecord(fixture.engineDir, details));
  });
  afterAll(() => fixture.cleanup());

  it("reports the folder equal to its record and names the release in workspaces", () => {
    expect(fixture.run("engine-verify")).toEqual({
      engineDir: fixture.engineDir,
      inUse: true,
      recorded: version,
      compared: true,
      version,
      commit: details.commit,
      equal: true,
      missing: [],
      changed: [],
      added: [],
    });
    expect(fixture.run("workspaces").engine.release).toEqual({ version, commit: details.commit });
  }, 120_000);

  it("names a changed, a removed and an added file and exits 1, then writes nothing", async () => {
    const changed = join(fixture.engineDir, "UPGRADE.md");
    const removed = join(fixture.engineDir, "scripts", "night-shift.sh");
    const added = join(fixture.engineDir, "stray.txt");
    const original = await readFile(changed, "utf-8");
    const script = await readFile(removed);
    await writeFile(changed, `${original}\nplanted`, "utf-8");
    await rm(removed);
    await writeFile(added, "planted", "utf-8");
    try {
      const result = fixture.runRaw("engine-verify");
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stderr).details).toMatchObject({ equal: false, missing: ["scripts/night-shift.sh"], changed: ["UPGRADE.md"], added: ["stray.txt"] });
      expect(fixture.runRaw("engine-verify").stderr).toBe(result.stderr);
    } finally {
      await writeFile(changed, original, "utf-8");
      await mkdir(join(fixture.engineDir, "scripts"), { recursive: true });
      await writeFile(removed, script);
      await rm(added);
    }
    expect(fixture.run("engine-verify")).toMatchObject({ equal: true });
  }, 120_000);

  it("names the field of a malformed record", async () => {
    const path = join(fixture.engineDir, "release.yaml");
    const original = await readFile(path, "utf-8");
    await writeFile(path, original.replace(/^commit:.*\n/m, ""), "utf-8");
    try {
      const result = fixture.runRaw("engine-verify");
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stderr).error).toMatch(/commit/);
    } finally {
      await writeFile(path, original, "utf-8");
    }
  }, 120_000);
});

describe("engine-verify on an engine folder with no record", () => {
  let fixture: InstallFixture;

  beforeAll(async () => {
    fixture = await makeInstallFixture("engine-verify-bare-");
  });
  afterAll(() => fixture.cleanup());

  it("says there is nothing to compare with and exits 0, and workspaces names no release", () => {
    expect(fixture.run("engine-verify")).toMatchObject({ compared: false, inUse: true, message: expect.stringMatching(/nothing to compare with/) });
    expect(fixture.run("workspaces").engine).toEqual({ dir: fixture.engineDir, version, layout: "own-folder" });
  }, 120_000);
});

describe("engine-verify with a later engine folder beside the one in use", () => {
  let fixture: InstallFixture;
  let laterDir: string;
  const [major, minor, patch] = version.split(".").map(Number);
  const later = `${major}.${minor}.${patch + 1}`;

  beforeAll(async () => {
    fixture = await makeInstallFixture("engine-verify-later-");
    await fixture.addBuiltCommand();
    laterDir = join(fixture.root, "engine", later);
    await cp(fixture.engineDir, laterDir, { recursive: true });
    writeRecord(fixture.engineDir, makeRecord(fixture.engineDir, details));
    writeRecord(laterDir, makeRecord(laterDir, { ...details, version: later }));
  }, 120_000);
  afterAll(() => fixture.cleanup());

  it("names the later folder and its version, compares it and says it is not in use", () => {
    const result = fixture.runBuiltRaw(laterDir, "engine-verify");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      engineDir: laterDir,
      inUse: false,
      recorded: version,
      compared: true,
      version: later,
      commit: details.commit,
      equal: true,
      missing: [],
      changed: [],
      added: [],
    });
  }, 120_000);

  it("exits 1 and names the changed file of the later folder, leaving the folder in use as it is", async () => {
    const changed = join(laterDir, "UPGRADE.md");
    const original = await readFile(changed, "utf-8");
    await writeFile(changed, `${original}\nplanted`, "utf-8");
    try {
      const result = fixture.runBuiltRaw(laterDir, "engine-verify");
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stderr).details).toMatchObject({ engineDir: laterDir, inUse: false, equal: false, changed: ["UPGRADE.md"] });
      expect(JSON.parse(fixture.runBuiltRaw(fixture.engineDir, "engine-verify").stdout)).toMatchObject({ equal: true });
    } finally {
      await writeFile(changed, original, "utf-8");
    }
  }, 120_000);

  it("names the folder in use and says it is in use when started from the folder instance.yaml records, as the launcher does", () => {
    const result = fixture.runBuiltRaw(fixture.engineDir, "engine-verify");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ engineDir: fixture.engineDir, inUse: true, recorded: version, version, equal: true });
  }, 120_000);

  it("checks the folder in use for a command pointed at the install from outside its engine folder", () => {
    expect(fixture.run("engine-verify")).toMatchObject({ engineDir: fixture.engineDir, inUse: true, recorded: version, version });
  }, 120_000);
});

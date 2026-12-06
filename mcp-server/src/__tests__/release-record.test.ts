import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RELEASE_FILE, ReleaseRecordError, compareFolder, makeRecord, readRecord, writeRecord, type ReleaseDetails } from "../release/record.js";

const details: ReleaseDetails = {
  version: "1.0.0",
  commit: "0123456789abcdef0123456789abcdef01234567",
  node: "20.0.0",
  trial: false,
  suite: { tests: 10, passed: 9, skipped: 1 },
  scan: { findings: 0 },
};

describe("the release record", () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "release-record-"));
    mkdirSync(join(folder, "docs", "deep"), { recursive: true });
    writeFileSync(join(folder, "b.txt"), "bravo", "utf-8");
    writeFileSync(join(folder, "a.txt"), "alpha", "utf-8");
    writeFileSync(join(folder, "docs", "deep", "c.txt"), "charlie", "utf-8");
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("is identical when made twice from one folder and lists files in path order", () => {
    const first = makeRecord(folder, details);
    expect(makeRecord(folder, details)).toEqual(first);
    expect(first.files.map((entry) => entry.path)).toEqual(["a.txt", "b.txt", "docs/deep/c.txt"]);
  });

  it("is written, read back and does not list itself", () => {
    const record = makeRecord(folder, details);
    writeRecord(folder, record);
    expect(readRecord(folder)).toEqual(record);
    expect(makeRecord(folder, details)).toEqual(record);
    expect(readFileSync(join(folder, RELEASE_FILE), "utf-8")).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("finds no record in a folder that has none", () => {
    expect(readRecord(folder)).toBeNull();
  });

  it("compares equal, then names a changed, a removed and an added file", () => {
    const record = makeRecord(folder, details);
    expect(compareFolder(folder, record)).toEqual({ missing: [], changed: [], added: [] });
    writeFileSync(join(folder, "a.txt"), "changed", "utf-8");
    rmSync(join(folder, "b.txt"));
    writeFileSync(join(folder, "d.txt"), "delta", "utf-8");
    expect(compareFolder(folder, record)).toEqual({ missing: ["b.txt"], changed: ["a.txt"], added: ["d.txt"] });
  });

  it("records a link with its target and does not follow it", () => {
    const outside = mkdtempSync(join(tmpdir(), "release-record-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "outside", "utf-8");
      symlinkSync(outside, join(folder, "linked"));
      const record = makeRecord(folder, details);
      expect(record.files).toContainEqual({ path: "linked", link: outside });
      expect(record.files.some((entry) => entry.path.startsWith("linked/"))).toBe(false);
      writeFileSync(join(outside, "secret.txt"), "changed", "utf-8");
      expect(compareFolder(folder, record)).toEqual({ missing: [], changed: [], added: [] });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses a record with a missing field and names it", () => {
    const { commit: _commit, ...incomplete } = makeRecord(folder, details);
    writeFileSync(join(folder, RELEASE_FILE), JSON.stringify(incomplete), "utf-8");
    expect(() => readRecord(folder)).toThrow(ReleaseRecordError);
    expect(() => readRecord(folder)).toThrow(/commit/);
  });

  it("names a nested field that is wrong", () => {
    const record = makeRecord(folder, details);
    writeFileSync(join(folder, RELEASE_FILE), JSON.stringify({ ...record, suite: { tests: 1, passed: "x", skipped: 0 } }), "utf-8");
    expect(() => readRecord(folder)).toThrow(/suite\.passed/);
  });
});

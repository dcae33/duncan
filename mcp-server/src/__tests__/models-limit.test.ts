import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_WARN_SHARE, LIMIT_FILE, LimitWriteError, limitPath, readSpendingLimit, writeSpendingLimit } from "../models/limit";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "models-limit-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (text: string): void => writeFileSync(limitPath(root), text);
const problemsOf = (text: string): string[] => {
  put(text);
  const reading = readSpendingLimit(root);
  if (reading.state !== "wrong") throw new Error(`expected a wrong file, got ${reading.state}`);
  return reading.problems;
};

describe("reading the spending limit", () => {
  it("reads a good file", () => {
    put("month: 80\nday: 8\nsession: 3\nwarnShare: 0.5\n");
    expect(readSpendingLimit(root)).toEqual({ state: "set", amounts: { month: 80, day: 8, session: 3, warnShare: 0.5 } });
  });

  it("says none when there is no file", () => {
    expect(readSpendingLimit(root)).toEqual({ state: "none" });
  });

  it("warns at three quarters when the file names no share", () => {
    put("month: 80\nday: 8\nsession: 3\n");
    expect(readSpendingLimit(root)).toEqual({ state: "set", amounts: { month: 80, day: 8, session: 3, warnShare: DEFAULT_WARN_SHARE } });
    expect(DEFAULT_WARN_SHARE).toBe(0.75);
  });

  it.each([
    ["a missing amount", "month: 80\nday: 8\n", "session: is required"],
    ["an amount of zero", "month: 80\nday: 0\nsession: 3\n", "day: must be above zero"],
    ["a negative amount", "month: -1\nday: 8\nsession: 3\n", "month: must be above zero"],
    ["an amount that is text", "month: lots\nday: 8\nsession: 3\n", "month: must be a number of dollars"],
    ["a warning above one", "month: 80\nday: 8\nsession: 3\nwarnShare: 1.5\n", "warnShare: must be at most one"],
    ["a warning of zero", "month: 80\nday: 8\nsession: 3\nwarnShare: 0\n", "warnShare: must be above zero"],
    ["a field that does not belong", "month: 80\nday: 8\nsession: 3\nweek: 20\n", "week: does not belong here"],
  ])("reports %s by its field and never as no limit", (_name, text, line) => {
    expect(problemsOf(text).some((problem) => problem.includes(line))).toBe(true);
  });

  it("reports amounts out of order", () => {
    expect(problemsOf("month: 8\nday: 80\nsession: 3\n")).toEqual(expect.arrayContaining([expect.stringContaining("day: must be no more than month")]));
    expect(problemsOf("month: 80\nday: 3\nsession: 8\n")).toEqual(expect.arrayContaining([expect.stringContaining("session: must be no more than day")]));
  });

  it.each([["an empty file", ""], ["a file that is not YAML", "month: [80\n"], ["a list", "- 1\n- 2\n"]])("reads %s as wrong, never as none", (_name, text) => {
    put(text);
    expect(readSpendingLimit(root).state).toBe("wrong");
  });

  it("names the file in each problem", () => {
    expect(problemsOf("month: 0\nday: 8\nsession: 3\n").every((problem) => problem.startsWith(limitPath(root)))).toBe(true);
    expect(limitPath(root)).toBe(join(root, LIMIT_FILE));
  });
});

describe("writing the spending limit", () => {
  it("writes the file whole and reads it back", () => {
    put("month: 1\nday: 1\nsession: 1\nextra: yes\n");
    writeSpendingLimit(root, { month: 80, day: 8, session: 3, warnShare: 0.75 });
    expect(readSpendingLimit(root)).toEqual({ state: "set", amounts: { month: 80, day: 8, session: 3, warnShare: 0.75 } });
    expect(readFileSync(limitPath(root), "utf-8")).not.toContain("extra");
    expect(existsSync(`${limitPath(root)}.tmp`)).toBe(false);
  });

  it("refuses amounts out of order and leaves the old file", () => {
    writeSpendingLimit(root, { month: 80, day: 8, session: 3, warnShare: 0.75 });
    const before = readFileSync(limitPath(root), "utf-8");
    expect(() => writeSpendingLimit(root, { month: 8, day: 80, session: 3, warnShare: 0.75 })).toThrow(LimitWriteError);
    expect(readFileSync(limitPath(root), "utf-8")).toBe(before);
  });

  it("leaves the old file when the write fails", () => {
    writeSpendingLimit(root, { month: 80, day: 8, session: 3, warnShare: 0.75 });
    const before = readFileSync(limitPath(root), "utf-8");
    // A folder nobody may write into makes the write fail.
    chmodSync(root, 0o500);
    try {
      expect(() => writeSpendingLimit(root, { month: 90, day: 9, session: 3, warnShare: 0.75 })).toThrow(/was not written/);
    } finally {
      chmodSync(root, 0o700);
    }
    expect(readFileSync(limitPath(root), "utf-8")).toBe(before);
  });
});

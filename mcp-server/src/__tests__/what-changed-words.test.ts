import { markWords } from "../what-changed/words";

const pair = (removed: string, added: string) =>
  markWords([
    { kind: "removed", text: removed },
    { kind: "added", text: added },
  ]);

const slices = (text: string, stretches: [number, number][]) => stretches.map(([start, end]) => text.slice(start, end));

describe("markWords", () => {
  it("marks a renamed word on both sides", () => {
    const [left, right] = pair("const total = count + 1;", "const sum = count + 1;");
    expect(slices("const total = count + 1;", left)).toEqual(["total"]);
    expect(slices("const sum = count + 1;", right)).toEqual(["sum"]);
  });

  it("marks an added argument", () => {
    const [left, right] = pair("run(command);", "run(command, options);");
    expect(left).toEqual([]);
    expect(slices("run(command, options);", right)).toEqual([", options"]);
  });

  it("marks a change of indentation", () => {
    const [left, right] = pair("  return value;", "    return value;");
    expect(slices("  return value;", left)).toEqual(["  "]);
    expect(slices("    return value;", right)).toEqual(["    "]);
  });

  it("marks nothing in a pair with nothing in common", () => {
    expect(pair("alpha beta gamma", "123 456 789")).toEqual([[], []]);
  });

  it("compares nothing when the blocks have unequal length", () => {
    const marks = markWords([
      { kind: "removed", text: "one two" },
      { kind: "removed", text: "three four" },
      { kind: "added", text: "one 2" },
    ]);
    expect(marks).toEqual([[], [], []]);
  });

  it("compares block lines pair by pair and leaves unchanged lines alone", () => {
    const marks = markWords([
      { kind: "unchanged", text: "keep" },
      { kind: "removed", text: "a = 1" },
      { kind: "removed", text: "b = 2" },
      { kind: "added", text: "a = 10" },
      { kind: "added", text: "b = 20" },
    ]);
    expect(marks[0]).toEqual([]);
    expect(marks[3]).toEqual([[4, 6]]);
    expect(marks[4]).toEqual([[4, 6]]);
  });

  it("finishes at once on a very long line", () => {
    const long = "word ".repeat(40_000);
    const started = Date.now();
    const marks = pair(long, long + "x");
    expect(marks).toEqual([[], []]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

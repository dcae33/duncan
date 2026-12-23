import type { Change, ChangedFile, ChangeLine } from "../utils/repository-change";
import { checkGiven, identifiersIn, parseGiven, pieceView } from "../what-changed/input";

function file(path: string, rows: string[], status: ChangedFile["status"] = "modified"): ChangedFile {
  let before = 0;
  let after = 0;
  const lines: ChangeLine[] = rows.map((row) => {
    const sign = row[0];
    const text = row.slice(1);
    if (sign === "+") return { kind: "added", before: null, after: ++after, text };
    if (sign === "-") return { kind: "removed", before: ++before, after: null, text };
    return { kind: "unchanged", before: ++before, after: ++after, text };
  });
  return {
    path,
    earlierPath: null,
    status,
    added: lines.filter((line) => line.kind === "added").length,
    removed: lines.filter((line) => line.kind === "removed").length,
    binary: false,
    lines,
  };
}

const change = (folder: string, ...files: ChangedFile[]): Change => ({ folder, from: "a".repeat(40), to: null, files });

const source = file("src/a.ts", [" one", " two", "-three", "+3", " four", " five", " six", " seven", "+eight"]);
const gone = file("old.ts", ["-x", "-y"], "deleted");
const changes = [change("/work/app", source, gone)];

const valid = () => ({
  project: "duncan",
  name: "my-page",
  title: "Pages show what changed",
  lead: "A short lead.",
  repositories: [{ folder: "/work/app", from: "abc1234" }],
  stops: [
    {
      title: "First",
      before: "It was so.",
      now: "It is so now.",
      code: [{ file: "src/a.ts", from: 2, to: 4, notes: [{ line: 3, say: "Why this line." }], leftOut: "The last line." }],
    },
  ],
});

const given = (input: unknown) => {
  const parsed = parseGiven(input);
  if ("problems" in parsed) throw new Error(parsed.problems.join("; "));
  return parsed.given;
};

describe("what-changed input", () => {
  it("takes a valid input", () => {
    expect(checkGiven(given(valid()), changes, ["what-changed"])).toEqual([]);
  });

  it("refuses a file that is not in the change", () => {
    const input = valid();
    input.stops[0].code[0].file = "src/none.ts";
    expect(checkGiven(given(input), changes, [])).toEqual(['stop 1 "First", piece 1: src/none.ts is not in the change']);
  });

  it("refuses lines that hold no changed line", () => {
    const input = valid();
    input.stops[0].code[0] = { file: "src/a.ts", from: 5, to: 7 } as never;
    expect(checkGiven(given(input), changes, [])).toEqual(['stop 1 "First", piece 1: lines 5 to 7 of src/a.ts hold no changed line']);
  });

  it("refuses more than seven stops and none", () => {
    const input = valid();
    input.stops = Array.from({ length: 8 }, () => input.stops[0]);
    expect(parseGiven(input)).toEqual({ problems: ["stops has more than 7 stops"] });
    input.stops = [];
    expect(parseGiven(input)).toEqual({ problems: ["stops needs at least one stop"] });
  });

  it("refuses a stop with no before or no now", () => {
    const input = valid() as Record<string, any>;
    delete input.stops[0].before;
    input.stops[0].now = "  ";
    expect(parseGiven(input)).toEqual({ problems: ['stop 1 "First", before is missing', 'stop 1 "First", now is empty'] });
  });

  it("refuses a note on a line the piece does not show", () => {
    const input = valid();
    input.stops[0].code[0].notes = [{ line: 8, say: "Far away." }];
    expect(checkGiven(given(input), changes, [])).toEqual(['stop 1 "First", piece 1: the note on line 8 is on a line the piece does not show']);
  });

  it("refuses a name that is not kebab-case", () => {
    const input = valid();
    input.name = "My Page";
    expect(parseGiven(input)).toEqual({ problems: ["name must be kebab-case"] });
  });

  it("refuses words that name a task, requirement, criterion or milestone by identifier", () => {
    const input = valid();
    input.title = "Done for P1.2";
    input.lead = "Meets FR-004 and SC-001.";
    input.stops[0].before = "Before what-changed existed.";
    expect(checkGiven(given(input), changes, ["what-changed", "housekeeping"])).toEqual([
      'page: the title names "P1.2" by its identifier; say what it is instead',
      'page: the lead names "FR-004" by its identifier; say what it is instead',
      'page: the lead names "SC-001" by its identifier; say what it is instead',
      'stop 1 "First": before names "what-changed" by its identifier; say what it is instead',
    ]);
  });

  it("leaves text between backticks alone and one-word names to prose", () => {
    expect(identifiersIn("The `P1.1` constant and housekeeping.", ["housekeeping", "plan-a"])).toEqual([]);
    expect(identifiersIn("A plan-a2 file", ["plan-a"])).toEqual([]);
    expect(identifiersIn("See P10.12.", [])).toEqual(["P10.12"]);
  });

  it("refuses an unknown field and a piece with no repository when there are several", () => {
    const input = valid() as Record<string, any>;
    input.stops[0].after = "typo";
    expect(parseGiven(input)).toEqual({ problems: ['stop 1 "First" has unknown field after'] });
    const several = valid();
    several.repositories.push({ folder: "/work/other", from: "abc1234" });
    expect(checkGiven(given(several), [...changes, change("/work/other")], [])).toEqual([
      'stop 1 "First", piece 1: names no repository, and the page has 2',
    ]);
  });

  it("reports three problems at once", () => {
    const input = valid();
    input.lead = "Meets SC-002.";
    input.stops[0].code.push({ file: "src/none.ts", from: 1, to: 2 } as never, { file: "src/a.ts", from: 5, to: 7 } as never);
    expect(checkGiven(given(input), changes, [])).toHaveLength(3);
  });

  it("reads a removed file by the numbers it had and a removed line among its neighbours", () => {
    const view = pieceView(gone, 2, 2);
    expect(view.lines.map((line) => line.text)).toEqual(["y"]);
    expect(pieceView(source, 3, 4).lines.map((line) => line.text)).toEqual(["three", "3", "four"]);
  });
});

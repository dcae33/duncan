import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LAYERS } from "../layers";
import { folderCircles } from "./helpers/layer-check";

const ROOT = join(__dirname, "..", "..", "..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf-8");
/** A text with its line ends as spaces, so that a phrase is found wherever the line breaks. */
const inOneLine = (path: string): string => read(path).replace(/\s+/g, " ");

const GUIDE = "docs/guides/layers.md";

const HEADINGS: Record<string, string> = { core: "### The core", runner: "### The runner", "add-on": "### The add-ons", above: "### Above the layers" };

/** The cells of the rows below a heading whose first cell is a name in code. */
function rowsBelow(heading: string): string[][] {
  const [, after] = read(GUIDE).split(`${heading}\n`);
  if (after === undefined) throw new Error(`${GUIDE} has no heading "${heading}"`);
  return after
    .split(/^#/m)[0]
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) => line.split("|").slice(1, -1).map((cell) => cell.trim()));
}

const nameIn = (cell: string): string => cell.replace(/[`/]/g, "");

describe("the guide on the layers", () => {
  it.each(Object.keys(HEADINGS))("names the folders and files of the layer %s as the map does, each with what it does", (layer) => {
    const rows = rowsBelow(HEADINGS[layer]);
    expect(rows.map(([name]) => nameIn(name)).sort()).toEqual(Object.keys(LAYERS).filter((name) => LAYERS[name].layer === layer).sort());
    expect(rows.filter(([, what]) => what === undefined || what.length < 10)).toEqual([]);
  });

  it("names for each add-on the add-ons it uses, as the map does", () => {
    const said = Object.fromEntries(rowsBelow(HEADINGS["add-on"]).map(([name, , uses]) => [nameIn(name), uses === "none" ? [] : uses.split(", ").map(nameIn).sort()]));
    const mapped = Object.fromEntries(Object.entries(LAYERS).filter(([, { layer }]) => layer === "add-on").map(([name, { uses }]) => [name, [...(uses ?? [])].sort()]));
    expect(said).toEqual(mapped);
  });

  it("says how many folders of the core use each other in a circle", () => {
    const circles = folderCircles(join(__dirname, ".."), LAYERS, "core");
    expect(circles).toHaveLength(1);
    const files = circles[0].filter((name) => name.endsWith(".ts"));
    expect(inOneLine(GUIDE)).toContain(`${circles[0].length - files.length} of its folders and the files ${files.map((name) => `\`${name}\``).join(" and ")} use each other in a circle`);
  });

  it.each([
    ["what each layer may use", "imports the core, the runner and the add-ons its line in the map names"],
    ["how to add a command", "## Add a command"],
    ["where a command is listed", "Put its name under its part in `COMMANDS`"],
    ["how to add an add-on", "## Add an add-on"],
    ["how to add a helper several layers use", "## Add a helper that several layers use"],
    ["which test says no", "`layers.test.ts` fails and names both files"],
    ["what to do then", "Move the helper down"],
    ["the other way", "Hand the answer in"],
    ["that every part still ships", "Every release still holds every part"],
  ])("says %s", (_fact, phrase) => {
    expect(inOneLine(GUIDE)).toContain(phrase);
  });

  it("is one page and holds the drawing", () => {
    expect(read(GUIDE).split("\n").length).toBeLessThan(170);
    expect(read(GUIDE)).toMatch(/```\n[^`]*add-ons[^`]*runner[^`]*core[^`]*```/);
  });
});

describe("the way to it", () => {
  it.each(["README.md", "docs/README.md", "docs/repo-mental-map.md", "docs/guides/mcp-server-architecture.md"])("%s points to it", (path) => {
    expect(read(path)).toContain("layers.md");
  });

  it("is told apart in the mental map from the three layers of the repository", () => {
    expect(inOneLine("docs/repo-mental-map.md")).toContain("The source of the server has three layers of its own");
  });

  it("goes with what a command answers when its part is not in the engine", () => {
    const reference = inOneLine("mcp-server/TOOLS.md");
    expect(reference).toContain("this install does not have the night shift");
    expect(reference).toContain("docs/guides/layers.md");
  });
});

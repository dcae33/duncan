import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSheet, SHEET_FILE, sheetOf, writeSheet } from "../rules/sheet";
import { sheetLines } from "../rules/status";

/** The sheet prints a heading of a core file only when a line of its own follows it, and a sheet behind by headings alone is made again without a word. */

let root: string;
let engineDir: string;

const rule = (name: string, line: string): string => `---\nname: ${name}\nrule: ${line}\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy ${name} exists.\n`;
const workspaceRule = (workspace: string, name: string, line: string): void => {
  mkdirSync(join(root, "workspaces", workspace, "memory", "rules"), { recursive: true });
  writeFileSync(join(root, "workspaces", workspace, "memory", "rules", `${name}.md`), rule(name, line));
};
const core = (workspace: string, text: string): void => writeFileSync(join(root, "workspaces", workspace, "memory", "CORE.md"), text);

function instance(names: string[]): void {
  const listed = names.map((name) => `  - name: ${name}\n    path: workspaces/${name}\n`).join("");
  writeFileSync(join(root, "instance.yaml"), `version: 1\ndefault: ${names[0]}\nworkspaces:\n${listed}`);
  for (const name of names) {
    mkdirSync(join(root, "workspaces", name, "memory"), { recursive: true });
    writeFileSync(join(root, "workspaces", name, "workspace.yaml"), `name: ${name}\nsphere: ${name}\nboundary: never-leaves\n`);
  }
}

const places = () => ({ rootDir: root, engineDir });
const FIVE_HEADINGS = "## Git\n\n## Data and secrets\n\n## Agents and plans\n\n## Work and text\n\n## Operator\n";
const thirdLevel = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("### "));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-sheet-empty-headings-"));
  engineDir = join(root, "engine", "1.0.20");
  mkdirSync(engineDir, { recursive: true });
  instance(["dev", "life"]);
  workspaceRule("dev", "no-database-write", "No database write without approval of that write.");
  workspaceRule("life", "lead-with-facts", "Never agree just because you were challenged.");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a heading of a core file with nothing of its own under it", () => {
  it("adds no line to the sheet when the core file holds five headings and no rule", () => {
    const without = sheetOf(places()).text;
    core("dev", FIVE_HEADINGS);
    expect(sheetOf(places()).text).toBe(without);
  });

  it("is left out when its only lines are given by rule records already", () => {
    core("dev", "## Data and secrets\n- No database write without approval of that write.\n");
    expect(thirdLevel(sheetOf(places()).text)).toEqual([]);
  });

  it("stays, with its line, when one line of its own follows it", () => {
    core("dev", "## Git\n- Never push to main.\n");
    expect(sheetOf(places()).text).toContain("### Git\n- Never push to main.\n");
  });

  it("prints only the second of two headings in a row followed by one line", () => {
    core("dev", "## Git\n## Operator\n- Lead with the outcome.\n");
    expect(thirdLevel(sheetOf(places()).text)).toEqual(["### Operator"]);
  });

  it("leaves out a workspace whose core file gives only empty headings and that has no rule record", () => {
    instance(["dev", "life", "quiet"]);
    core("quiet", FIVE_HEADINGS);
    expect(sheetOf(places()).text).not.toContain("workspace quiet");
  });

  it("keeps the count of rules the same with and without the empty headings", () => {
    const without = sheetOf(places()).count;
    core("dev", `${FIVE_HEADINGS}## Kept\n- One line of its own.\n`);
    expect(sheetOf(places()).count).toBe(without + 1);
    core("dev", "## Kept\n- One line of its own.\n");
    expect(sheetOf(places()).count).toBe(without + 1);
  });

  it("makes again a sheet behind only by headings, and the start of a session says nothing of it", () => {
    writeSheet(places());
    const current = readFileSync(join(root, SHEET_FILE), "utf-8");
    const oldHeadings = "### Git\n### Data and secrets\n### Agents and plans\n### Work and text\n### Operator\n";
    const withHeadings = current.replace("- No database write without approval of that write.\n", `- No database write without approval of that write.\n${oldHeadings}`);
    writeFileSync(join(root, SHEET_FILE), withHeadings);
    expect(thirdLevel(readFileSync(join(root, SHEET_FILE), "utf-8"))).toHaveLength(5);
    expect(sheetLines(checkSheet(places(), { refresh: true }))).toEqual([]);
    expect(readFileSync(join(root, SHEET_FILE), "utf-8")).toBe(current);
  });
});

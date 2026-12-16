import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyPlan, compactPlanSchema } from "../memory/compact";
import { rulesSet } from "../rules/set";
import { SHEET_FILE, checkSheet, sheetOf, writeSheet } from "../rules/sheet";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";

let root: string;
let engineDir: string;
let home: LoadedWorkspace;

const places = () => ({ rootDir: root, engineDir });
const sheetText = (): string => readFileSync(join(root, SHEET_FILE), "utf-8");
const rule = (name: string, line: string): string => `---\nname: ${name}\nrule: ${line}\nlevel: always\ngiven-by: operator\ngiven-on: 2026-12-16\n---\n\nWhy ${name} exists.\n`;
const rulesFolder = (): string => join(home.dir, "memory", "rules");
const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });
const HEADING = "workspace home (boundary: never-leaves)";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "rules-sheet-current-"));
  engineDir = join(root, "engine", "1.0.16");
  mkdirSync(engineDir, { recursive: true });
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\nengine:\n  version: 1.0.16\n");
  const dir = join(root, "workspaces", "home");
  home = { name: "home", sphere: "home", boundary: "never-leaves", path: "workspaces/home", dir, projectsDir: join(dir, "projects"), personalDir: dir };
  mkdirSync(join(dir, "memory", "rules"), { recursive: true });
  writeFileSync(join(dir, "workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
  writeFileSync(join(rulesFolder(), "short-answers.md"), rule("short-answers", "Keep answers short."));
  writeFileSync(join(rulesFolder(), "plain-words.md"), rule("plain-words", "Write plain words."));
});
afterEach(() => {
  chmodSync(root, 0o700);
  rmSync(root, { recursive: true, force: true });
});

describe("what changes a rule makes the sheet again", () => {
  it("the change of the owner's settings", () => {
    writeSheet(places());
    rulesSet({ action: "off", rule: "short-answers" }, places());
    expect(sheetText()).toBe(sheetOf(places()).text);
    expect(sheetText()).not.toContain("Keep answers short.");
    rulesSet({ action: "on", rule: "short-answers" }, places());
    expect(sheetText()).toContain("- Keep answers short.");
    expect(checkSheet(places()).state).toBe("current");
  });

  it("the clean-up of the memory when it rewrites the core rules", async () => {
    git(root, "init", "-q", home.dir);
    git(home.dir, "config", "user.email", "test@example.com");
    git(home.dir, "config", "user.name", "Test");
    writeFileSync(join(home.dir, "memory", "CORE.md"), "- Ask before a database is made.\n");
    writeFileSync(join(home.dir, "memory", "MEMORY.md"), "# Memory index\n");
    git(home.dir, "add", "-A", ".");
    git(home.dir, "commit", "-q", "-m", "seed");
    writeSheet(places());
    const instance: LoadedInstance = { mode: "instance", rootDir: root, default: "home", workspaces: [home], engine: { version: "1.0.16" } };
    const plan = compactPlanSchema.parse({ workspace: "home", core: { text: "- Ask before a database is made.\n- Ask before a database is dropped.\n" } });
    const result = await applyPlan(plan, instance, home, { now: new Date("2026-12-16T10:00:00Z") });
    expect(result).toMatchObject({ coreChanged: true, warnings: [] });
    expect(sheetText()).toBe(sheetOf(places()).text);
    expect(sheetText()).toContain("- Ask before a database is dropped.");
  });
});

describe("the start compares the sheet with the rules", () => {
  it("says the lines added, changed and taken away by hand, once, and not at the next start", () => {
    writeSheet(places());
    writeFileSync(join(rulesFolder(), "short-answers.md"), rule("short-answers", "Keep answers short, two lines at most."));
    rmSync(join(rulesFolder(), "plain-words.md"));
    writeFileSync(join(rulesFolder(), "billing-notes.md"), rule("billing-notes", "Keep the billing notes in the orders folder."));
    writeFileSync(join(rulesFolder(), "orders-first.md"), rule("orders-first", "Read the orders notes first."));

    expect(checkSheet(places())).toEqual({ state: "behind", added: expect.any(Array), removed: expect.any(Array), changed: expect.any(Array) });
    expect(sheetText()).toContain("Write plain words.");

    const first = checkSheet(places(), { refresh: true });
    expect(first).toEqual({
      state: "behind",
      added: [`${HEADING}: - Keep the billing notes in the orders folder.`, `${HEADING}: - Read the orders notes first.`],
      removed: [`${HEADING}: - Write plain words.`],
      changed: [{ before: `${HEADING}: - Keep answers short.`, after: `${HEADING}: - Keep answers short, two lines at most.` }],
      madeAgain: true,
    });
    expect(sheetText()).toBe(sheetOf(places()).text);
    expect(checkSheet(places(), { refresh: true })).toEqual({ state: "current", added: [], removed: [], changed: [] });
  });

  it("says a line taken away, apart from one added elsewhere", () => {
    writeSheet(places());
    rmSync(join(rulesFolder(), "plain-words.md"));
    expect(checkSheet(places(), { refresh: true })).toMatchObject({ state: "behind", added: [], removed: [`${HEADING}: - Write plain words.`], changed: [] });
  });

  it("makes a missing sheet, with every line said as added", () => {
    const check = checkSheet(places(), { refresh: true });
    expect(check).toMatchObject({ state: "missing", removed: [], changed: [], madeAgain: true });
    expect(check.added).toEqual([`${HEADING}: - Write plain words.`, `${HEADING}: - Keep answers short.`]);
    expect(existsSync(join(root, SHEET_FILE))).toBe(true);
  });

  it("says a folder that cannot be written, and the difference stays to be said", () => {
    writeSheet(places());
    rmSync(join(rulesFolder(), "plain-words.md"));
    chmodSync(join(root, ".ai"), 0o500);
    try {
      const check = checkSheet(places(), { refresh: true });
      expect(check).toMatchObject({ state: "behind", removed: [`${HEADING}: - Write plain words.`], fault: expect.stringContaining(".ai/rules.md could not be made again (EACCES)") });
      expect(check).not.toHaveProperty("madeAgain");
      expect(checkSheet(places()).state).toBe("behind");
    } finally {
      chmodSync(join(root, ".ai"), 0o700);
    }
  });
});

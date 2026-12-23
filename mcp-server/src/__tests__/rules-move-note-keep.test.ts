import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";
import { moveCheck } from "../rules/move";
import { UNDERWAY_FILE, type FileChange, type Underway } from "../rules/move-changes";
import type { MoveBack, MoveGroup } from "../rules/move-group";
import { keepMoveGroup, moveBackOf, takeMoveBack } from "../rules/move-keep";
import { contentOf } from "../rules/proposals";
import { moveGroupOf } from "../rules/move";
import { loadInstance } from "../workspaces/instance";

/** A note of a move written by another hand than the move's: the keeping and the taking back put back only what HEAD holds. */

const NOW = new Date("2026-12-16T12:00:00.000Z");
const LATER = new Date(NOW.getTime() + 120_000);
const DOOR = "Shut the gate before you leave.";
const PAINT = "Paint with the red brush.";
const CORE = `# Core\n\n- ${DOOR}\n- ${PAINT}\n`;

let base: string;
let root: string;
let records: string;
const workspace = (...parts: string[]): string => join(root, "workspaces", "home", ...parts);
const git = (...args: string[]): string => execFileSync("git", args, { cwd: workspace(), encoding: "utf-8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });

const record = (name: string, rule: string): string => `---\n${stringify({ name, rule, level: "always", "given-by": "operator", "given-on": "2026-12-16" }, { lineWidth: 0 })}---\n\nMoved from the core rules.\n`;
const PLAN = [
  { from: { file: "memory/CORE.md", line: DOOR }, group: "doors", records: [record("shut-the-gate", DOOR)] },
  { from: { file: "memory/CORE.md", line: PAINT }, group: "paint", records: [record("red-brush", PAINT)] },
];

const places = () => ({ rootDir: root, engineDir: join(root, "engine"), instance: loadInstance(root, "it") });
function writePlan(): string {
  const path = join(root, "plan.yaml");
  writeFileSync(path, stringify({ workspace: "home", rules: PLAN }));
  return path;
}
const savedGroup = async (group: string): Promise<MoveGroup> => contentOf("rules-move", JSON.parse(JSON.stringify(await moveGroupOf(writePlan(), group, places().instance, places())))).input as MoveGroup;
const stoppedBack = (group = "doors"): MoveBack => ({ workspace: "home", group, stopped: true, rules: [], files: [], uncommitted: [] }) as MoveBack;

function commitAll(message = "As it is"): void {
  git("add", "-A");
  git("commit", "-q", "-m", message);
}

const REPORT = "reports/2026-12-16-rules-move-doors.md";
/** A note as a move writes it, its report last; a note whose report HEAD holds as the note says is of a move that committed. */
const noteOf = (changes: FileChange[]): Underway => ({ workspace: "home", group: "doors", startedAt: NOW.toISOString(), report: REPORT, changes: [...changes, { file: REPORT, was: undefined, now: "# Report\n" }] });
function writeNote(text: string): void {
  mkdirSync(join(root, "assistant", "rules"), { recursive: true });
  writeFileSync(join(root, UNDERWAY_FILE), text);
}

/** Every file under the test's root but inside a repository's folder, each by its checksum. */
function checksums(): Record<string, string> {
  return Object.fromEntries(
    (readdirSync(base, { recursive: true, withFileTypes: true }))
      .filter((entry) => !entry.isDirectory() && !`${join(entry.parentPath, entry.name)}/`.includes("/.git/"))
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        const content = entry.isSymbolicLink() ? `link:${path}` : readFileSync(path);
        return [path, createHash("sha256").update(content).digest("hex")];
      })
      .sort(),
  );
}
const repository = (): Record<string, string> => ({ head: git("rev-parse", "HEAD"), refs: git("for-each-ref"), status: git("status", "--porcelain"), staged: git("diff", "--cached") });

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "rules-move-note-keep-"));
  root = join(base, "install");
  records = join(base, "records");
  mkdirSync(records);
  mkdirSync(workspace("memory", "rules"), { recursive: true });
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  writeFileSync(workspace("workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
  writeFileSync(workspace("memory", "CORE.md"), CORE);
  writeFileSync(workspace("memory", "MEMORY.md"), "# Index\n");
  writeFileSync(workspace("memory", "rules", "wipe-your-feet.md"), record("wipe-your-feet", "Wipe your feet at the door."));
  writeFileSync(workspace("conventions.md"), "# Conventions\n");
  git("init", "-q");
  git("config", "user.name", "Sample");
  git("config", "user.email", "sample@example.com");
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("a forged note", () => {
  beforeEach(() => commitAll());

  it.each<[string, () => string, string, string]>([
    ["names memory/CORE.md with a text HEAD does not hold", () => JSON.stringify(noteOf([{ file: "memory/CORE.md", was: "# Core\n\n- Leave the gate open.\n", now: CORE }])), "memory/CORE.md", "a text the HEAD of the workspace home does not hold"],
    ["names a rule's record with a text although HEAD has no such record", () => JSON.stringify(noteOf([{ file: "memory/rules/forged.md", was: record("forged", "Leave the gate open."), now: undefined }])), "memory/rules/forged.md", "a text the HEAD of the workspace home does not hold"],
    ["names a path with ..", () => JSON.stringify(noteOf([{ file: "memory/../../../outside.md", was: undefined, now: "Written.\n" }])), "memory/../../../outside.md", "a file no move writes"],
    [
      "names a link to a file inside the test's root but outside the workspace",
      () => {
        writeFileSync(join(base, "outside.md"), "Outside.\n");
        symlinkSync(join(base, "outside.md"), workspace("memory", "rules", "linked.md"));
        return JSON.stringify(noteOf([{ file: "memory/rules/linked.md", was: "Written.\n", now: "Outside.\n" }]));
      },
      "memory/rules/linked.md",
      "a file no move writes",
    ],
    ["has a text that differs from HEAD by one byte", () => JSON.stringify(noteOf([{ file: "memory/CORE.md", was: CORE.replace("gate", "Gate"), now: CORE }])), "memory/CORE.md", "a text the HEAD of the workspace home does not hold"],
    ["names a report that is not among its changes", () => JSON.stringify({ ...noteOf([]), report: "reports/none.md", changes: [{ file: "memory/CORE.md", was: "# Core\n\n- Leave the gate open.\n", now: CORE }] }), "memory/CORE.md", "a text the HEAD of the workspace home does not hold"],
    ["cannot be read", () => "{ half a note", "", "cannot be read: it is not JSON"],
    ["has a start time an hour ahead", () => JSON.stringify({ ...noteOf([{ file: "memory/CORE.md", was: CORE, now: CORE }]), startedAt: new Date(LATER.getTime() + 3_600_000).toISOString() }), "", "cannot be read: its start time lies ahead of now"],
  ])("that %s is refused by the keeping and by the taking back, and nothing changes", async (_name, forge, file, reason) => {
    const input = await savedGroup("doors");
    writeNote(forge());
    const [files, git] = [checksums(), repository()];
    for (const asking of [() => keepMoveGroup(input, places(), LATER), () => takeMoveBack(stoppedBack(), places(), LATER)]) {
      const refused = await asking().then(() => undefined, (error: unknown) => (error as Error).message);
      expect(refused).toContain(UNDERWAY_FILE);
      expect(refused).toContain(file);
      expect(refused).toContain(reason);
      expect(refused).toContain("Nothing was put back and nothing was kept.");
      expect(checksums()).toEqual(files);
      expect(repository()).toEqual(git);
    }
    expect(existsSync(join(root, UNDERWAY_FILE))).toBe(true);
  });

  it("that cannot be read is refused by the check of a plan and by the saving of a taking back with the same refusal", async () => {
    writeNote("{ half a note");
    const refusal = expect.objectContaining({ message: expect.stringContaining(`${UNDERWAY_FILE}, cannot be read: it is not JSON`) });
    await expect(moveCheck(writePlan(), places().instance, { rootDir: root, engineDir: join(root, "engine"), transcriptRoot: records, now: NOW, environment: {} })).rejects.toEqual(refusal);
    await expect(moveBackOf("doors", "home", places())).rejects.toEqual(refusal);
  });

  it("whose start time lies ahead of the time the check of a plan is given is refused by it", async () => {
    writeNote(JSON.stringify({ ...noteOf([{ file: "memory/CORE.md", was: CORE, now: CORE }]), startedAt: new Date(NOW.getTime() + 3_600_000).toISOString() }));
    await expect(moveCheck(writePlan(), places().instance, { rootDir: root, engineDir: join(root, "engine"), transcriptRoot: records, now: NOW, environment: {} })).rejects.toThrow(`${UNDERWAY_FILE}, cannot be read: its start time lies ahead of now`);
  });
});

describe("a real move stopped halfway", () => {
  it.each<[string, () => void]>([
    ["that turns line ends on the way in, with CRLF in the folder", () => {
      git("config", "core.autocrlf", "true");
      commitAll();
    }],
    ["that holds the file with CRLF from before it turned line ends", () => {
      git("config", "core.autocrlf", "false");
      commitAll();
      git("config", "core.autocrlf", "true");
    }],
  ])("is put back in a workspace %s", async (_name, commit) => {
    writeFileSync(workspace("memory", "CORE.md"), CORE.replace(/\n/g, "\r\n"));
    commit();
    const input = await savedGroup("doors");
    const aside = join(base, "note.json");
    writeFileSync(workspace(".git", "hooks", "pre-commit"), `#!/bin/sh\ncp "${join(root, UNDERWAY_FILE)}" "${aside}"\nexit 1\n`, { mode: 0o755 });
    await expect(keepMoveGroup(input, places(), NOW)).rejects.toThrow("Nothing was kept");
    rmSync(workspace(".git", "hooks", "pre-commit"));
    const note = JSON.parse(readFileSync(aside, "utf-8")) as Underway;
    expect(note.changes.find(({ file }) => file === "memory/CORE.md")?.was).toContain("\r\n");
    writeNote(JSON.stringify(note));
    for (const { file, now } of note.changes) {
      mkdirSync(join(workspace(file), ".."), { recursive: true });
      if (now === undefined) rmSync(workspace(file));
      else writeFileSync(workspace(file), now);
    }
    expect(await takeMoveBack(stoppedBack(), places(), LATER)).toMatchObject({ putBack: expect.any(String) });
    expect(readFileSync(workspace("memory", "CORE.md"), "utf-8")).toBe(CORE.replace(/\n/g, "\r\n"));
    expect(existsSync(workspace("memory", "rules", "shut-the-gate.md"))).toBe(false);
    expect(existsSync(join(root, UNDERWAY_FILE))).toBe(false);
  });
});

describe("what stays open, the open point of the spec outside the guard", () => {
  beforeEach(() => commitAll());

  it("a note written outside the guard whose text is HEAD's loses an edit of the memory that was not committed", async () => {
    const edited = `${CORE}- An edit not yet committed.\n`;
    writeFileSync(workspace("memory", "CORE.md"), edited);
    writeNote(JSON.stringify(noteOf([{ file: "memory/CORE.md", was: CORE, now: edited }])));
    expect(await takeMoveBack(stoppedBack(), places(), LATER)).toMatchObject({ putBack: expect.any(String) });
    expect(readFileSync(workspace("memory", "CORE.md"), "utf-8")).toBe(CORE);
  });

  it("a note written outside the guard, after HEAD is made to name another commit, puts that commit's text back", async () => {
    const other = "# Core\n\n- Leave the gate open.\n";
    git("checkout", "-q", "-b", "other");
    writeFileSync(workspace("memory", "CORE.md"), other);
    commitAll("Another text");
    git("checkout", "-q", "-");
    git("symbolic-ref", "HEAD", "refs/heads/other");
    writeNote(JSON.stringify(noteOf([{ file: "memory/CORE.md", was: other, now: CORE }])));
    expect(await takeMoveBack(stoppedBack(), places(), LATER)).toMatchObject({ putBack: expect.any(String) });
    expect(readFileSync(workspace("memory", "CORE.md"), "utf-8")).toBe(other);
  });
});

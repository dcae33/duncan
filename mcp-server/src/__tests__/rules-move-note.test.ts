import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MoveFault, UNDERWAY_FILE, underwayMove, type FileChange, type Underway } from "../rules/move-changes";
import { isMoveFile, noteFault } from "../rules/move-note";
import { loadInstance } from "../workspaces/instance";

/** The note of a move under way, read with its shape checked and held to the workspace's HEAD. */

const NOW = new Date("2026-12-16T12:00:00.000Z");
const CORE = "# Core\n\n- Shut the gate before you leave.\n";
const RECORD = "---\nname: shut-the-gate\nrule: Shut the gate before you leave.\nlevel: always\n---\n";

let base: string;
let root: string;
const workspace = (...parts: string[]): string => join(root, "workspaces", "home", ...parts);
const git = (...args: string[]): string => execFileSync("git", args, { cwd: workspace(), encoding: "utf-8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });

function commitAll(): void {
  git("init", "-q");
  git("config", "user.name", "Sample");
  git("config", "user.email", "sample@example.com");
  git("add", "-A");
  git("commit", "-q", "-m", "As it is");
}

const instance = () => loadInstance(root, "it");
const noteOf = (changes: FileChange[], workspaceName = "home"): Underway => ({ workspace: workspaceName, group: "doors", startedAt: NOW.toISOString(), report: "reports/2026-12-16-rules-move-doors.md", changes });
const writeNote = (text: string): void => {
  mkdirSync(join(root, "assistant", "rules"), { recursive: true });
  writeFileSync(join(root, UNDERWAY_FILE), text);
};
const files = (): Record<string, string> =>
  Object.fromEntries((readdirSync(workspace(), { recursive: true }) as string[]).filter((path) => !path.startsWith(".git")).sort().map((path) => [path, (() => { try { return readFileSync(workspace(path), "utf-8"); } catch { return "(folder)"; } })()]));

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "rules-move-note-"));
  root = join(base, "install");
  mkdirSync(join(root, "workspaces", "home", "memory", "rules"), { recursive: true });
  mkdirSync(workspace("reports"));
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: home\nworkspaces:\n  - name: home\n    path: workspaces/home\n");
  writeFileSync(workspace("workspace.yaml"), "name: home\nsphere: home\nboundary: never-leaves\n");
  writeFileSync(workspace("memory", "CORE.md"), CORE);
  writeFileSync(workspace("memory", "topic_deliveries.md"), "---\nname: Deliveries\n---\n");
  writeFileSync(workspace("memory", "rules", "shut-the-gate.md"), RECORD);
  writeFileSync(workspace("conventions.md"), "# Conventions\n");
  writeFileSync(workspace("reports", "2026-12-15-rules-move-paint.md"), "# A report\n");
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("the reader of the note", () => {
  it("answers nothing when there is no note, and the note as written when it has its shape", () => {
    expect(underwayMove(root, NOW)).toBeUndefined();
    const note = noteOf([{ file: "memory/CORE.md", was: CORE, now: "# Core\n\n" }, { file: "memory/rules/new.md", was: undefined, now: RECORD }]);
    writeNote(JSON.stringify(note));
    expect(underwayMove(root, NOW)).toEqual(note);
  });

  it.each<[string, string, string]>([
    ["is not JSON", "{ half", "it is not JSON"],
    ["has no change", JSON.stringify(noteOf([])), "it has another shape"],
    ["has a number for a text a file had", JSON.stringify(noteOf([{ file: "memory/CORE.md", was: 3 as unknown as string, now: CORE }])), "it has another shape"],
    ["has a start time that is no time", JSON.stringify({ ...noteOf([{ file: "memory/CORE.md", was: CORE, now: CORE }]), startedAt: "yesterday at noon" }), "its start time is no time"],
    ["has a start time an hour ahead", JSON.stringify({ ...noteOf([{ file: "memory/CORE.md", was: CORE, now: CORE }]), startedAt: new Date(NOW.getTime() + 3_600_000).toISOString() }), "its start time lies ahead of now"],
  ])("refuses a note that %s, naming the note", (_name, text, reason) => {
    writeNote(text);
    expect(() => underwayMove(root, NOW)).toThrow(MoveFault);
    expect(() => underwayMove(root, NOW)).toThrow(`${UNDERWAY_FILE}, cannot be read: ${reason}`);
    expect(readFileSync(join(root, UNDERWAY_FILE), "utf-8")).toBe(text);
  });
});

describe("the files a move writes", () => {
  it.each(["memory/CORE.md", "memory/topic_deliveries.md", "memory/rules/shut-the-gate.md", "conventions.md", "reports/2026-12-16-rules-move-doors.md"])("include %s", (file) => {
    expect(isMoveFile(file)).toBe(true);
  });

  it.each(["memory/../../outside.md", "memory/./CORE.md", "memory//CORE.md", "memory/rules/../CORE.md", "/etc/CORE.md", "reports/deep/report.md", "profile.md", "memory/_archive/old.md", "memory\\CORE.md", "memory/rules/shut-the-gate.txt"])("leave out %s", (file) => {
    expect(isMoveFile(file)).toBe(false);
  });
});

describe("the check before a put-back", () => {
  const refusalOf = async (note: Underway): Promise<string | undefined> => (await noteFault(note, instance()))?.message;

  it("passes a note whose texts are those HEAD holds, for each of the five kinds, and writes nothing", async () => {
    commitAll();
    const before = files();
    const status = git("status", "--porcelain");
    const note = noteOf([
      { file: "memory/rules/new-rule.md", was: undefined, now: RECORD },
      { file: "memory/CORE.md", was: CORE, now: "# Core\n\n" },
      { file: "memory/topic_deliveries.md", was: "---\nname: Deliveries\n---\n", now: "---\n---\n" },
      { file: "memory/rules/shut-the-gate.md", was: RECORD, now: undefined },
      { file: "conventions.md", was: "# Conventions\n", now: "" },
      { file: "reports/2026-12-16-rules-move-doors.md", was: undefined, now: "# Report\n" },
    ]);
    expect(await refusalOf(note)).toBeUndefined();
    expect(files()).toEqual(before);
    expect(git("status", "--porcelain")).toBe(status);
  });

  it.each(["memory/../../outside.md", "memory/./CORE.md", "memory//CORE.md", "memory/rules/../CORE.md", "/etc/CORE.md", "reports/deep/report.md", "profile.md", "memory/_archive/old.md"])("refuses %s, naming it", async (file) => {
    commitAll();
    expect(await refusalOf(noteOf([{ file, was: undefined, now: "Written.\n" }]))).toEqual(expect.stringContaining(`names ${file}, a file no move writes`));
  });

  it("refuses a record that is a link to a file outside the workspace", async () => {
    writeFileSync(join(base, "outside.md"), RECORD);
    symlinkSync(join(base, "outside.md"), workspace("memory", "rules", "linked.md"));
    commitAll();
    expect(await refusalOf(noteOf([{ file: "memory/rules/linked.md", was: RECORD, now: "Written.\n" }]))).toEqual(expect.stringContaining("names memory/rules/linked.md, a file no move writes"));
  });

  it("refuses a file under reports when reports is a link to a folder outside", async () => {
    commitAll();
    rmSync(workspace("reports"), { recursive: true });
    mkdirSync(join(base, "elsewhere"));
    symlinkSync(join(base, "elsewhere"), workspace("reports"));
    expect(await refusalOf(noteOf([{ file: "reports/2026-12-16-rules-move-doors.md", was: undefined, now: "# Report\n" }]))).toEqual(expect.stringContaining("names reports/2026-12-16-rules-move-doors.md, a file no move writes"));
  });

  it("looks at every change: a later one that is no file of a move is refused before HEAD is asked", async () => {
    expect(await refusalOf(noteOf([{ file: "memory/CORE.md", was: CORE, now: "" }, { file: "profile.md", was: undefined, now: "x" }]))).toEqual(expect.stringContaining("names profile.md, a file no move writes"));
  });

  it("refuses a workspace that is not mounted", async () => {
    commitAll();
    expect(await refusalOf(noteOf([{ file: "memory/CORE.md", was: CORE, now: "" }], "away"))).toEqual(expect.stringContaining("names the workspace away, which is not mounted"));
  });

  it.each<[string, FileChange]>([
    ["a text that differs by one byte", { file: "memory/CORE.md", was: CORE.replace("gate", "Gate"), now: "" }],
    ["a text for a file HEAD lacks", { file: "memory/rules/forged.md", was: RECORD, now: undefined }],
    ["no text for a file HEAD has", { file: "memory/rules/shut-the-gate.md", was: undefined, now: "Written.\n" }],
  ])("refuses %s, naming the file and the workspace's HEAD", async (_name, change) => {
    commitAll();
    expect(await refusalOf(noteOf([change]))).toEqual(expect.stringContaining(`names ${change.file} with a text the HEAD of the workspace home does not hold`));
  });

  it("refuses a workspace with no commit", async () => {
    git("init", "-q");
    expect(await refusalOf(noteOf([{ file: "memory/rules/new.md", was: undefined, now: RECORD }]))).toEqual(expect.stringContaining("has no commit"));
  });

  it("passes a text with CRLF line ends in a workspace that turns line ends on the way in, for a file HEAD holds with LF", async () => {
    commitAll();
    git("config", "core.autocrlf", "true");
    expect(await refusalOf(noteOf([{ file: "memory/CORE.md", was: CORE.replace(/\n/g, "\r\n"), now: "" }]))).toBeUndefined();
  });

  it("says in its refusal what the person does, and that nothing was put back or kept", async () => {
    commitAll();
    const message = await refusalOf(noteOf([{ file: "profile.md", was: undefined, now: "x" }]));
    expect(message).toContain(UNDERWAY_FILE);
    expect(message).toContain("Nothing was put back and nothing was kept.");
    expect(message).toContain("remove the note");
    expect(message).toContain("an agent cannot");
  });
});

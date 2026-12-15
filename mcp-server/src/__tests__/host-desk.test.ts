import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as desk from "../host/desk";
import { deskFolder, listDeskSessions, readDeskSession } from "../host/desk";

/** The sessions of the install opened elsewhere, read from fixture transcripts, and only read. */

let base: string;
let root: string;
let vendorFolder: string;
const now = new Date("2026-12-15T12:00:00.000Z");
const daysAgo = (days: number): Date => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "host-desk-"));
  root = join(base, "install");
  vendorFolder = join(base, "vendor");
  mkdirSync(root);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const record = (type: string, minute: number, content: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type, timestamp: new Date(Date.UTC(2026, 11, 14, 9, minute)).toISOString(), cwd: root, message: { role: type, content }, ...extra });

/** A transcript of the folder given, changed when given. */
function transcript(id: string, lines: string[], changed: Date, folder = deskFolder(root, vendorFolder)): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${id}.jsonl`);
  writeFileSync(path, lines.map((line) => `${line}\n`).join(""));
  utimesSync(path, changed, changed);
  return path;
}

const conversation = (words: string, answer: string): string[] => [
  JSON.stringify({ type: "summary", summary: "a title" }),
  record("user", 0, words),
  record("assistant", 1, [{ type: "text", text: `Reading.\n${answer}` }]),
  record("assistant", 2, [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "notes.md" } }]),
  record("user", 3, [{ type: "tool_result", tool_use_id: "toolu_1", content: "# Notes" }]),
  record("assistant", 4, [{ type: "text", text: answer }]),
];

describe("the list", () => {
  it("gives the desk sessions newest first, with when they started and changed, their first words and their last line", async () => {
    transcript("aaaa-1", conversation("Fix the totals.", "Fixed."), daysAgo(2));
    transcript("bbbb-2", conversation("Write the notes.", "Written."), daysAgo(1));
    expect(await listDeskSessions(root, { vendorFolder, now })).toEqual([
      { id: "bbbb-2", startedAt: "2026-12-14T09:00:00.000Z", changedAt: daysAgo(1).toISOString(), firstWords: "Write the notes.", lastLine: "Written." },
      { id: "aaaa-1", startedAt: "2026-12-14T09:00:00.000Z", changedAt: daysAgo(2).toISOString(), firstWords: "Fix the totals.", lastLine: "Fixed." },
    ]);
  });

  it("leaves out one older than seven days, a subagent's file, and one with no words of the person", async () => {
    transcript("old", conversation("Old work.", "Done."), daysAgo(8));
    transcript("new", conversation("New work.", "Done."), daysAgo(6));
    transcript("empty", [JSON.stringify({ type: "summary", summary: "x" })], daysAgo(1));
    const subagents = join(deskFolder(root, vendorFolder), "new", "subagents");
    transcript("agent-x", conversation("Sub.", "Done."), daysAgo(1), subagents);
    expect((await listDeskSessions(root, { vendorFolder, now })).map((session) => session.id)).toEqual(["new"]);
  });

  it("leaves out a transcript of another folder", async () => {
    transcript("mine", conversation("Mine.", "Done."), daysAgo(1));
    transcript("theirs", conversation("Theirs.", "Done."), daysAgo(1), deskFolder(join(base, "other"), vendorFolder));
    expect((await listDeskSessions(root, { vendorFolder, now })).map((session) => session.id)).toEqual(["mine"]);
  });

  it("is empty for an empty folder and for none", async () => {
    expect(await listDeskSessions(root, { vendorFolder, now })).toEqual([]);
    mkdirSync(deskFolder(root, vendorFolder), { recursive: true });
    expect(await listDeskSessions(root, { vendorFolder, now })).toEqual([]);
  });

  it("is the command line's folder for the install's own path", () => {
    expect(deskFolder("/home/someone/duncan", "/v")).toBe("/v/projects/-home-someone-duncan");
  });
});

describe("one desk session", () => {
  it("is read as a session of the host is, the person's words, what the agent said and a step with its result", async () => {
    transcript("aaaa-1", conversation("Fix the totals.", "Fixed."), daysAgo(1));
    const read = await readDeskSession(root, "aaaa-1", { vendorFolder, now });
    expect(read?.session.firstWords).toBe("Fix the totals.");
    expect(read?.reading.items.map((item) => [item.kind, item.place])).toEqual([
      ["sent", 2],
      ["said", 3],
      ["step", 4],
      ["said", 6],
    ]);
    expect(read?.reading.items[2]).toMatchObject({ tool: "Read", what: "notes.md", result: { text: "# Notes", failed: false } });
    expect(read?.reading.last).toBe(6);
  });

  it("leaves out what the command line put in for itself and a subagent's records in the file", async () => {
    transcript("aaaa-1", [record("user", 0, "Hello."), record("user", 1, "<local-command-caveat>x</local-command-caveat>", { isMeta: true }), record("assistant", 2, [{ type: "text", text: "Sub." }], { isSidechain: true }), record("assistant", 3, [{ type: "text", text: "Hi." }])], daysAgo(1));
    const read = await readDeskSession(root, "aaaa-1", { vendorFolder, now });
    expect(read?.reading.items.map((item) => ("text" in item ? item.text : item.kind))).toEqual(["Hello.", "Hi."]);
  });

  it("being written to is read as far as it is whole", async () => {
    const path = transcript("aaaa-1", conversation("Fix the totals.", "Fixed."), daysAgo(1));
    appendFileSync(path, record("assistant", 9, [{ type: "text", text: "Half" }]).slice(0, 40));
    utimesSync(path, daysAgo(1), daysAgo(1));
    const read = await readDeskSession(root, "aaaa-1", { vendorFolder, now });
    expect(read?.reading.last).toBe(6);
    expect(read?.reading.items.map((item) => item.kind)).toEqual(["sent", "said", "step", "said"]);
  });

  it("is given from a place on, with the step whose result came after the place given again", async () => {
    transcript("aaaa-1", conversation("Fix the totals.", "Fixed."), daysAgo(1));
    expect((await readDeskSession(root, "aaaa-1", { vendorFolder, now, after: 4 }))?.reading.items.map((item) => [item.place, item.last])).toEqual([
      [4, 5],
      [6, 6],
    ]);
  });

  it("of another folder, older than seven days, or named so as to climb out, is not there", async () => {
    transcript("old", conversation("Old.", "Done."), daysAgo(9));
    transcript("theirs", conversation("Theirs.", "Done."), daysAgo(1), deskFolder(join(base, "other"), vendorFolder));
    const otherName = deskFolder(join(base, "other"), vendorFolder).split("/").at(-1) ?? "";
    for (const name of ["old", "theirs", `../${otherName}/theirs`, "..", "../../etc/passwd", "a/b", "", "x".repeat(200), "aaaa-1.jsonl"]) {
      expect(await readDeskSession(root, name, { vendorFolder, now })).toBeUndefined();
    }
  });
});

describe("only read", () => {
  it("has no function that writes", () => {
    expect(Object.keys(desk).sort()).toEqual(["DESK_DAYS", "deskFolder", "isDeskId", "listDeskSessions", "readDeskSession"]);
  });
});

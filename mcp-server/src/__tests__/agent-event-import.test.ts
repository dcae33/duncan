import { chmod, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAgentEvents } from "../metrics/agent-event-store";
import { IMPORT_CURSOR_FILE, importTranscripts, readImportCursor } from "../metrics/import";
import {
  appendLines,
  at,
  bash,
  message,
  prompt,
  result,
  sessionPath,
  text,
  usage,
  writeLines,
  writeSubagent,
} from "./helpers/claude-transcript";

const DIR = "-work-repo";

let home: string;
let root: string;
let storeDir: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "agent-event-import-"));
  root = join(home, "transcripts");
  storeDir = join(home, "assistant", "metrics", "agent-events");
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const run = (extra: { dir?: string; dryRun?: boolean; since?: string } = {}) =>
  importTranscripts({ transcriptRoot: root, storeDir, ...extra });

/** A finished two-call session, its turns starting at `start`. */
function session(sessionId: string, start: string) {
  const S = { sessionId };
  return [
    prompt(S, at(0, start)),
    ...message(S, at(1, start), `${sessionId}-m1`, usage(1, 0, 100, 5), [bash(`${sessionId}-t1`, "git status")]),
    result(S, at(2, start), `${sessionId}-t1`),
    ...message(S, at(3, start), `${sessionId}-m2`, usage(1, 0, 200, 5), [bash(`${sessionId}-t2`, "npm test")]),
    result(S, at(9, start), `${sessionId}-t2`),
    ...message(S, at(10, start), `${sessionId}-m3`, usage(1, 0, 300, 5), [text("done")]),
  ];
}

const stored = async () => (await readAgentEvents(storeDir)).events;

describe("importTranscripts", () => {
  it("writes a fixture's events once, however often it runs", async () => {
    await writeLines(sessionPath(root, DIR, "s1"), session("s1", "2026-09-30T23:59:50.000Z"));

    const first = await run();
    expect(first.filesRead).toBe(1);
    expect(first.eventsWritten).toBe(5); // start, two calls, a message, end
    expect(first.messagesDeduplicated).toBe(0);

    const second = await run();
    expect(second).toMatchObject({ filesRead: 0, filesUnchanged: 1, eventsWritten: 0 });

    // A lost cursor reads everything again, and dedup still writes nothing.
    await unlink(join(storeDir, IMPORT_CURSOR_FILE));
    const third = await run();
    expect(third).toMatchObject({ filesRead: 1, eventsWritten: 0, duplicatesDropped: 5 });
    expect(await stored()).toHaveLength(5);
  });

  it("reads only what an appended session added", async () => {
    const path = sessionPath(root, DIR, "s1");
    const S = { sessionId: "s1" };
    await writeLines(path, session("s1", "2026-10-01T09:00:00.000Z"));
    await run();
    const cursorBefore = (await readImportCursor(storeDir)).files[path];

    await appendLines(path, [
      prompt(S, at(100)),
      ...message(S, at(101), "s1-m4", usage(1, 0, 400, 5), [bash("s1-t4", "git diff")]),
      result(S, at(102), "s1-t4"),
    ]);
    const again = await run();
    expect(again.filesRead).toBe(1);
    expect(again.eventsWritten).toBe(2); // the new call, and the session's later end

    const events = await stored();
    expect(events.filter((event) => event.toolUseId === "s1-t4")).toHaveLength(1);
    expect(events.filter((event) => event.kind === "session-start")).toHaveLength(1);
    expect((await readImportCursor(storeDir)).files[path].offset).toBeGreaterThan(cursorBefore.offset);
  });

  it("re-reads a file that shrank from the start, without duplicating", async () => {
    const path = sessionPath(root, DIR, "s1");
    await writeLines(path, session("s1", "2026-10-01T09:00:00.000Z"));
    await run();
    await writeLines(path, session("s1", "2026-10-01T09:00:00.000Z").slice(0, 3));
    const again = await run();
    expect(again).toMatchObject({ filesRead: 1, eventsWritten: 1 }); // only the earlier end is new
    expect((await stored()).filter((event) => event.kind === "tool-call")).toHaveLength(2);
  });

  it("imports subagent files with their session", async () => {
    await writeLines(sessionPath(root, DIR, "s1"), session("s1", "2026-10-01T09:00:00.000Z"));
    await writeSubagent(root, DIR, "s1", "a1", session("a1", "2026-10-01T09:00:01.000Z").map((record) => ({
      ...record,
      agentId: "a1",
      sessionId: "s1",
    })), { toolUseId: "s1-t1" });
    const first = await run();
    expect(first.filesRead).toBe(2);
    const events = await stored();
    expect(events.find((event) => event.kind === "subagent-start")).toMatchObject({
      sessionId: "a1",
      parentSessionId: "s1",
    });
  });

  it("reports each directory's coverage window and the gap a pruned session leaves", async () => {
    await writeLines(sessionPath(root, DIR, "old"), session("old", "2026-08-20T10:00:00.000Z"));
    await writeLines(sessionPath(root, DIR, "new"), session("new", "2026-10-01T10:00:00.000Z"));
    await writeLines(sessionPath(root, "-other", "x"), session("x", "2026-09-01T10:00:00.000Z"));

    const first = await run();
    expect(first.coverage).toEqual([
      { dir: "-other", files: 1, earliest: "2026-09-01T10:00:00.000Z", latest: "2026-09-01T10:00:10.000Z" },
      { dir: DIR, files: 2, earliest: "2026-08-20T10:00:00.000Z", latest: "2026-10-01T10:00:10.000Z" },
    ]);
    expect(first.pruned).toEqual([]);

    // The host's retention deletes the oldest session.
    await unlink(sessionPath(root, DIR, "old"));
    const after = await run();
    expect(after.coverage.find((window) => window.dir === DIR)).toMatchObject({
      files: 1,
      earliest: "2026-10-01T10:00:00.000Z",
    });
    expect(after.pruned).toEqual([
      { dir: DIR, files: 1, earliest: "2026-08-20T10:00:00.000Z", latest: "2026-08-20T10:00:10.000Z" },
    ]);
    // Pruning removes nothing that was already imported.
    expect((await stored()).filter((event) => event.sessionId === "old")).toHaveLength(5);
  });

  it("names an unreadable directory and imports the rest", async () => {
    await writeLines(sessionPath(root, DIR, "s1"), session("s1", "2026-10-01T09:00:00.000Z"));
    const locked = join(root, "-locked");
    await mkdir(locked);
    await chmod(locked, 0o000);
    try {
      const outcome = await run();
      expect(outcome.unreadable).toEqual([{ path: locked, reason: "EACCES" }]);
      expect(outcome.coverage.map((window) => [window.dir, window.files])).toEqual([
        ["-locked", 0],
        [DIR, 1],
      ]);
      expect(outcome.eventsWritten).toBe(5);
    } finally {
      await chmod(locked, 0o755);
    }

    const missing = await run({ dir: "-nowhere" });
    expect(missing.unreadable).toEqual([{ path: join(root, "-nowhere"), reason: "ENOENT" }]);
    const noRoot = await importTranscripts({ transcriptRoot: join(home, "none"), storeDir });
    expect(noRoot.unreadable[0]).toMatchObject({ path: join(home, "none"), reason: "ENOENT" });
  });

  it("writes neither events nor cursor on a dry run, and counts what it would write", async () => {
    await writeLines(sessionPath(root, DIR, "s1"), session("s1", "2026-10-01T09:00:00.000Z"));
    const dry = await run({ dryRun: true });
    expect(dry).toMatchObject({ dryRun: true, filesRead: 1, eventsWritten: 5 });
    expect(await stored()).toEqual([]);
    await expect(readFile(join(storeDir, IMPORT_CURSOR_FILE), "utf-8")).rejects.toThrow();
  });

  it("keeps a since window to its events and leaves the cursor alone", async () => {
    await writeLines(sessionPath(root, DIR, "s1"), session("s1", "2026-10-01T09:00:00.000Z"));
    await writeFile(join(root, DIR, "notes.txt"), "not a transcript");
    const windowed = await run({ since: "2026-10-01T09:00:03.000Z" });
    expect(windowed.eventsWritten).toBe(3); // the second call, the message, the end
    await expect(readFile(join(storeDir, IMPORT_CURSOR_FILE), "utf-8")).rejects.toThrow();

    const full = await run();
    expect(full.eventsWritten).toBe(2);
  });
});

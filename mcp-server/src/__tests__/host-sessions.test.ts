import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SESSIONS_FOLDER, SessionIdError, appendEvent, conversationFolder, createSession, isSessionId, listSessions, readEvents, readSession, sessionFolder, sessionsFolder, updateSession, type SessionState } from "../host/sessions";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "host-sessions-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 15, 10, minute));

describe("a session's folder and record", () => {
  it("is made under assistant/host/sessions with its record, and a conversation's folder that only its owner opens", () => {
    const record = createSession(root, { project: "billing", firstWords: "Fix the invoice totals.", now: at(0) });
    expect(isSessionId(record.id)).toBe(true);
    expect(sessionFolder(root, record.id)).toBe(join(root, SESSIONS_FOLDER, record.id));
    expect(SESSIONS_FOLDER).toBe(join("assistant", "host", "sessions"));
    expect(statSync(conversationFolder(root, record.id)).mode & 0o077).toBe(0);
    expect(readSession(root, record.id)).toEqual({
      format: 1,
      id: record.id,
      project: "billing",
      firstWords: "Fix the invoice totals.",
      state: "done",
      startedAt: at(0).toISOString(),
      changedAt: at(0).toISOString(),
      conversation: null,
      waiting: [],
      runs: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 },
      costUsd: 0,
    });
  });

  it("has an identifier made from the system's randomness, another each time", () => {
    const identifiers = new Set(Array.from({ length: 20 }, () => createSession(root, { project: null, firstWords: "x" }).id));
    expect(identifiers.size).toBe(20);
  });

  it("is changed whole, and says when it last changed", () => {
    const { id } = createSession(root, { project: null, firstWords: "Look at the logs.", now: at(0) });
    const changed = updateSession(root, id, (record) => ({ ...record, state: "running", conversation: "c-1", runs: 1 }), at(5));
    expect(changed).toMatchObject({ state: "running", conversation: "c-1", runs: 1, startedAt: at(0).toISOString(), changedAt: at(5).toISOString() });
    expect(readSession(root, id)).toEqual(changed);
  });

  it("keeps its identifier and its form whatever a change returns", () => {
    const { id } = createSession(root, { project: null, firstWords: "x" });
    updateSession(root, id, (record) => ({ ...record, id: "0".repeat(32) }));
    expect(readSession(root, id)?.id).toBe(id);
  });

  it("keeps the name it was made with, in a format of its own, whatever a change returns, and takes none on later", () => {
    const named = createSession(root, { project: null, firstWords: "x", name: "Ada" });
    const question = createSession(root, { kind: "question", project: null, firstWords: "x", name: "Ada" });
    const unnamed = createSession(root, { project: null, firstWords: "x" });
    updateSession(root, named.id, (record) => ({ ...record, name: "Bea", format: 1 }));
    updateSession(root, question.id, ({ name: _name, kind: _kind, ...record }) => record);
    updateSession(root, unnamed.id, (record) => ({ ...record, name: "Bea", format: 3 }));
    expect(readSession(root, named.id)).toMatchObject({ format: 3, name: "Ada" });
    expect(readSession(root, question.id)).toMatchObject({ format: 3, kind: "question", name: "Ada" });
    expect(readSession(root, unnamed.id)).toMatchObject({ format: 1 });
    expect(readSession(root, unnamed.id)).not.toHaveProperty("name");
  });

  it.each([
    ["a name without its format", { name: "Ada" }],
    ["the format without a name", { format: 3 }],
    ["a name of a wrong form", { format: 3, name: "Ada " }],
  ])("hides a record with %s", (_what, change) => {
    const { id } = createSession(root, { project: null, firstWords: "x" });
    writeFileSync(join(sessionFolder(root, id), "session.json"), JSON.stringify({ ...readSession(root, id), ...change }));
    expect(listSessions(root)).toEqual({ sessions: [], hidden: [{ folder: id, reason: "its record is not a session's" }] });
  });

  it("is left whole by two changes at once, each of which lands", async () => {
    const { id } = createSession(root, { project: null, firstWords: "x" });
    await Promise.all([
      Promise.resolve().then(() => updateSession(root, id, (record) => ({ ...record, waiting: [...record.waiting, { id: "m1", text: "one", at: at(1).toISOString() }] }))),
      Promise.resolve().then(() => updateSession(root, id, (record) => ({ ...record, waiting: [...record.waiting, { id: "m2", text: "two", at: at(2).toISOString() }] }))),
    ]);
    expect(readSession(root, id)?.waiting.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(readdirSync(sessionFolder(root, id)).filter((name) => name.endsWith(".next"))).toEqual([]);
  });

  it("is changed by nothing when there is no session", () => {
    expect(updateSession(root, "a".repeat(32), (record) => record)).toBeUndefined();
    expect(readSession(root, "a".repeat(32))).toBeUndefined();
  });

  it("keeps the events of its runs in the order they came, and leaves out a line that cannot be read", () => {
    const { id } = createSession(root, { project: null, firstWords: "x" });
    appendEvent(root, id, { run: 1, at: at(1).toISOString(), line: '{"type":"system","subtype":"init"}' });
    writeFileSync(join(sessionFolder(root, id), "events.jsonl"), "half a line\n", { flag: "a" });
    appendEvent(root, id, { run: 1, at: at(2).toISOString(), host: "The run was stopped." });
    expect(readEvents(root, id)).toEqual([
      { run: 1, at: at(1).toISOString(), line: '{"type":"system","subtype":"init"}' },
      { run: 1, at: at(2).toISOString(), host: "The run was stopped." },
    ]);
  });
});

describe("an identifier cannot leave the sessions' folder", () => {
  it.each(["../host", "..", "a/b", "/etc", `${"a".repeat(31)}/`, "A".repeat(32), "", `${"a".repeat(32)}/../..`])("refuses %p", (id) => {
    expect(isSessionId(id)).toBe(false);
    expect(() => sessionFolder(root, id)).toThrow(SessionIdError);
    expect(() => appendEvent(root, id, { run: 1, at: "", host: "x" })).toThrow(SessionIdError);
    expect(readSession(root, id)).toBeUndefined();
    expect(updateSession(root, id, (record) => record)).toBeUndefined();
  });
});

describe("the list of sessions", () => {
  function made(state: SessionState, minute: number, words: string = state): string {
    const { id } = createSession(root, { project: null, firstWords: words, now: at(0) });
    updateSession(root, id, (record) => ({ ...record, state }), at(minute));
    return id;
  }

  it("is empty with no index", () => {
    expect(listSessions(root)).toEqual({ sessions: [], hidden: [] });
  });

  it("gives each state, waiting for the person first, then running, then the rest, each newest first", () => {
    const done = made("done", 1, "done, older");
    const running = made("running", 2, "running, older");
    const waitingTurn = made("waiting-turn", 3);
    const person = made("waiting-for-person", 4, "the person, older");
    const interrupted = made("interrupted", 5);
    const runningNewer = made("running", 6, "running, newer");
    const personNewer = made("waiting-for-person", 7, "the person, newer");
    const doneNewer = made("done", 8, "done, newer");
    expect(listSessions(root).sessions.map((record) => record.id)).toEqual([personNewer, person, runningNewer, running, doneNewer, interrupted, waitingTurn, done]);
    expect(new Set(listSessions(root).sessions.map((record) => record.state))).toEqual(new Set(["waiting-for-person", "running", "waiting-turn", "interrupted", "done"]));
  });

  it("hides a damaged record, an empty folder and a folder that is not a session's, each alone and named", () => {
    const good = made("done", 1);
    const damaged = made("done", 2);
    writeFileSync(join(sessionFolder(root, damaged), "session.json"), '{"format":1,"id":');
    const empty = "b".repeat(32);
    mkdirSync(join(sessionsFolder(root), empty));
    const notASession = "c".repeat(32);
    mkdirSync(join(sessionsFolder(root), notASession));
    writeFileSync(join(sessionsFolder(root), notASession, "session.json"), JSON.stringify({ format: 1, kind: "something else" }));
    const another = "d".repeat(32);
    mkdirSync(join(sessionsFolder(root), another));
    writeFileSync(join(sessionsFolder(root), another, "session.json"), JSON.stringify(readSession(root, good)));
    mkdirSync(join(sessionsFolder(root), "notes"));
    writeFileSync(join(sessionsFolder(root), "stray.txt"), "x");
    const list = listSessions(root);
    expect(list.sessions.map((record) => record.id)).toEqual([good]);
    expect(list.hidden).toEqual(
      expect.arrayContaining([
        { folder: damaged, reason: "its record cannot be read" },
        { folder: empty, reason: "it holds no record" },
        { folder: notASession, reason: "its record is not a session's" },
        { folder: another, reason: "its record is another session's" },
        { folder: "notes", reason: "its name is not a session's" },
      ]),
    );
    expect(list.hidden).toHaveLength(5);
  });

  it("outlives whoever wrote it: nothing of the index is removed by a reader", () => {
    const id = made("done", 1);
    listSessions(root);
    readSession(root, id);
    expect(existsSync(join(sessionFolder(root, id), "session.json"))).toBe(true);
    expect(existsSync(conversationFolder(root, id))).toBe(true);
  });
});

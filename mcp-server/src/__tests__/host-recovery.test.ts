import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isGroupAlive } from "../utils/process-group";
import { currentPidSpace } from "../heavy/registry";
import { askingFoldersOf, writeRequest } from "../host/asking";
import { ASKED_LOST_AT_START, INTERRUPTED_AT_START, LINE_LOST_AT_START, goOnMessage, openStepOf, recoverSessions } from "../host/recovery";
import { INTERRUPTED_BY_HOST_END, createHostRuns, type HostRuns } from "../host/runs";
import { readSessionItems } from "../host/reading";
import { appendEvent, createSession, readEvents, readSent, readSession, sessionFolder, updateSession, type HostSessionRecord, type SessionEvent } from "../host/sessions";
import { startTimeOf } from "../models/session";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

let base: string;
let root: string;
let hold: string;
let fake: FakeClaude;
let runs: HostRuns;
const strays: ChildProcess[] = [];

const hostRuns = (environment: NodeJS.ProcessEnv = {}): HostRuns =>
  createHostRuns({ install: { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], environment: { FAKE_HOLD: hold, ...environment } });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "host-recovery-")));
  root = join(base, "install");
  hold = join(base, "hold");
  mkdirSync(root);
  mkdirSync(hold);
  mkdirSync(root, { recursive: true });
  fake = makeFakeClaude(base);
  runs = hostRuns();
});

afterEach(async () => {
  for (const name of readdirSync(hold).filter((file) => file.endsWith(".held"))) writeFileSync(join(hold, name.replace(".held", ".release")), "");
  await runs.idle();
  for (const child of strays.splice(0)) if (child.pid !== undefined && isGroupAlive(child.pid)) process.kill(-child.pid, "SIGKILL");
  rmSync(base, { recursive: true, force: true });
});

async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const held = async (count = 1): Promise<number[]> => {
  const pids = (): number[] => readdirSync(hold).filter((name) => name.endsWith(".held")).map((name) => Number(name.split(".")[0]));
  await until(() => pids().length >= count);
  return pids();
};

const beats = (file: string): number => (existsSync(file) ? readFileSync(file, "utf-8").split("\n").length : 0);
async function grows(file: string): Promise<boolean> {
  const before = beats(file);
  await new Promise((resolve) => setTimeout(resolve, 600));
  return beats(file) > before;
}

/** A process in a group of its own that this test started, as the run of a host would leave it. */
function strayGroup(): number {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  strays.push(child);
  return child.pid as number;
}

/** The record a host that was killed leaves: a run going, of a host that is gone. */
function leftByAKilledHost(group: { pid: number; processStarted: string | null } | undefined, extra: Partial<HostSessionRecord> = {}): string {
  const { id } = createSession(root, { project: null, firstWords: "Work." });
  updateSession(root, id, (record) => ({
    ...record,
    state: "running",
    runs: 1,
    conversation: "c-1",
    running: { number: 1, startedAt: new Date().toISOString(), host: { pid: 4_194_300, processStarted: "1", pidSpace: currentPidSpace() }, ...(group === undefined ? {} : { group }) },
    ...extra,
  }));
  return id;
}

describe("an orderly end of the host", () => {
  it("ends the run that is going and what it started, and records the session as interrupted", async () => {
    const heart = join(base, "beats");
    runs = hostRuns({ FAKE_CHILD: heart });
    const started = runs.start({ project: null, words: "Work." });
    if (!("session" in started)) throw new Error(started.refused);
    const [pid] = await held();
    await until(() => beats(heart) > 2);
    await runs.endAll();
    expect(isGroupAlive(pid)).toBe(false);
    expect(await grows(heart)).toBe(false);
    const record = readSession(root, started.session.id);
    expect(record).toMatchObject({ state: "interrupted", conversation: `fake-${pid}` });
    expect(record).not.toHaveProperty("running");
    expect(readEvents(root, started.session.id).at(-1)).toEqual({ run: 1, at: expect.any(String) as string, host: INTERRUPTED_BY_HOST_END });
  });

  it("while a step waits for the person: the run ends, what it held is dropped, and which steps waited is kept", async () => {
    const started = runs.start({ project: null, words: "Work." });
    if (!("session" in started)) throw new Error(started.refused);
    const { id } = started.session;
    const [pid] = await held();
    writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: "toolu_w", tool: "Bash", input: { command: "touch a" } });
    await until(() => readSession(root, id)?.state === "waiting-for-person");
    await runs.endAll();
    expect(isGroupAlive(pid)).toBe(false);
    const record = readSession(root, id);
    expect(record).toMatchObject({ state: "interrupted", waited: ["toolu_w"] });
    expect(record).not.toHaveProperty("held");
    expect(record).not.toHaveProperty("running");
  });

  it("takes every session out of its line, its messages kept", async () => {
    runs = createHostRuns({ install: { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], environment: { FAKE_HOLD: hold }, atOnce: { count: 1 } });
    runs.start({ project: null, words: "One." });
    await held();
    const second = runs.start({ project: null, words: "Two." });
    if (!("session" in second)) throw new Error(second.refused);
    await runs.endAll();
    expect(readSession(root, second.session.id)).toMatchObject({ state: "done", waiting: [{ text: "Two." }] });
    expect(fake.calls()).toHaveLength(1);
  });
});

describe("a start over the records of a host that was killed", () => {
  it("calls interrupted a session whose run was going, and ends what is left of its run", async () => {
    const group = strayGroup();
    await until(() => startTimeOf(group) !== undefined);
    const id = leftByAKilledHost({ pid: group, processStarted: startTimeOf(group) ?? null });
    expect(await recoverSessions(root)).toEqual({ interrupted: [id], ended: [id] });
    await until(() => !isGroupAlive(group));
    expect(readSession(root, id)).toMatchObject({ state: "interrupted", conversation: "c-1" });
    expect(readSession(root, id)).not.toHaveProperty("running");
    expect(readEvents(root, id)).toEqual([{ run: 1, at: expect.any(String) as string, host: INTERRUPTED_AT_START }]);
  });

  it("leaves alone another process that took the run's number later", async () => {
    const other = strayGroup();
    await until(() => startTimeOf(other) !== undefined);
    const id = leftByAKilledHost({ pid: other, processStarted: "1" });
    expect(await recoverSessions(root)).toEqual({ interrupted: [id], ended: [] });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(isGroupAlive(other)).toBe(true);
    expect(readSession(root, id)?.state).toBe("interrupted");
  });

  it("leaves alone a run of another space of process numbers, and one whose group it never knew", async () => {
    const other = strayGroup();
    await until(() => startTimeOf(other) !== undefined);
    const elsewhere = leftByAKilledHost(undefined, {});
    updateSession(root, elsewhere, (record) => ({ ...record, running: { ...(record.running as NonNullable<HostSessionRecord["running"]>), host: { pid: 1, processStarted: "1", pidSpace: "another" }, group: { pid: other, processStarted: startTimeOf(other) ?? null } } }));
    const unknown = leftByAKilledHost(undefined);
    expect((await recoverSessions(root)).ended).toEqual([]);
    expect(isGroupAlive(other)).toBe(true);
    expect([readSession(root, elsewhere)?.state, readSession(root, unknown)?.state]).toEqual(["interrupted", "interrupted"]);
  });

  it("starts nothing by itself: messages that waited and turns in a line wait for the person", async () => {
    const left = leftByAKilledHost(undefined, { waiting: [{ id: "m1", text: "Then this.", at: new Date().toISOString() }] });
    const { id: inLine } = createSession(root, { project: null, firstWords: "Two." });
    updateSession(root, inLine, (record) => ({ ...record, state: "waiting-turn", place: 1, waiting: [{ id: "m2", text: "Two.", at: new Date().toISOString() }] }));
    await recoverSessions(root);
    runs = hostRuns();
    await runs.idle();
    expect(fake.calls()).toEqual([]);
    expect(readSession(root, left)).toMatchObject({ state: "interrupted", waiting: [{ text: "Then this." }] });
    expect(readSession(root, inLine)).toMatchObject({ state: "done", waiting: [{ text: "Two." }] });
    expect(readSession(root, inLine)).not.toHaveProperty("place");
    expect(readEvents(root, inLine)).toEqual([{ run: 0, at: expect.any(String) as string, host: LINE_LOST_AT_START }]);
  });

  it("drops what a session held when its host was killed, keeps which steps waited, and says so", async () => {
    const id = leftByAKilledHost(undefined, { state: "waiting-for-person", held: [{ id: "toolu_w", tool: "Bash", input: { command: "touch a" }, at: new Date().toISOString(), run: 1 }] });
    expect(await recoverSessions(root)).toEqual({ interrupted: [id], ended: [] });
    const record = readSession(root, id);
    expect(record).toMatchObject({ state: "interrupted", waited: ["toolu_w"] });
    expect(record).not.toHaveProperty("held");
    expect(readEvents(root, id).map((event) => ("host" in event ? event.host : ""))).toEqual([INTERRUPTED_AT_START, ASKED_LOST_AT_START]);
  });

  it("leaves a session that is done as it is", async () => {
    const { id } = createSession(root, { project: null, firstWords: "x" });
    const before = readSession(root, id);
    expect(await recoverSessions(root)).toEqual({ interrupted: [], ended: [] });
    expect(readSession(root, id)).toEqual(before);
  });
});

describe("the result of a run a killed host left", () => {
  const init = { type: "system", subtype: "init" };
  const words = { type: "assistant", message: { content: [{ type: "text", text: "Looking." }] } };
  const result = { type: "result", subtype: "success", is_error: false, result: "Done.", total_cost_usd: 0.3, usage: {} };

  async function leftWith(lines: (Record<string, unknown> | string)[], extra: Partial<HostSessionRecord> = {}, run = 1): Promise<string> {
    const id = leftByAKilledHost(undefined, extra);
    for (const line of lines) appendEvent(root, id, { run, at: new Date().toISOString(), line: typeof line === "string" ? line : JSON.stringify(line) });
    await recoverSessions(root);
    return id;
  }
  const endOf = (id: string): unknown => readSession(root, id)?.ended?.at(-1);

  it("is none where the run was cut before it printed one", async () => {
    const id = await leftWith([init, words]);
    expect(endOf(id)).toMatchObject({ run: 1, how: "interrupted", reason: INTERRUPTED_AT_START, costIs: "unknown" });
  });

  it("is read also where another line follows it", async () => {
    const id = await leftWith([init, result, { type: "system", subtype: "hook_started", hook_id: "stop-1" }]);
    expect(endOf(id)).toMatchObject({ how: "answered", costUsd: 0.3, costIs: "reported" });
    expect(readSession(root, id)).toMatchObject({ costUsd: 0.3 });
  });

  it("is read also where a half-written line follows it", async () => {
    const id = await leftWith([init, result, '{"type":"system","subtype":"ho']);
    expect(endOf(id)).toMatchObject({ how: "answered", costUsd: 0.3 });
  });

  it("is not taken from a line of another type that carries the fields of one", async () => {
    const id = await leftWith([init, { ...result, type: "system", total_cost_usd: 9 }]);
    expect(endOf(id)).toMatchObject({ how: "interrupted", costIs: "unknown" });
    expect(readSession(root, id)).toMatchObject({ costUsd: 0 });
  });

  it("is not taken from an earlier run of the session", async () => {
    const left = { runs: 2, running: { number: 2, startedAt: new Date().toISOString(), host: { pid: 4_194_300, processStarted: "1", pidSpace: currentPidSpace() } } };
    const id = leftByAKilledHost(undefined, left);
    appendEvent(root, id, { run: 1, at: new Date().toISOString(), line: JSON.stringify(result) });
    appendEvent(root, id, { run: 2, at: new Date().toISOString(), line: JSON.stringify(words) });
    await recoverSessions(root);
    expect(endOf(id)).toMatchObject({ run: 2, how: "interrupted", costIs: "unknown" });
  });
});

describe("the message to go on with", () => {
  const at = new Date().toISOString();
  const line = (run: number, event: Record<string, unknown>): SessionEvent => ({ run, at, line: JSON.stringify(event) });
  const toolUse = (run: number, id: string, name: string, input: Record<string, unknown>): SessionEvent => line(run, { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  const toolResult = (run: number, id: string): SessionEvent => line(run, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "done" }] } });
  const record = (runs: number): HostSessionRecord => ({ ...createSession(root, { project: null, firstWords: "x" }), runs, state: "interrupted" });

  it("names the step that was being taken when the run was cut, says it had begun and that its outcome is unknown", () => {
    const events = [line(2, { type: "system", subtype: "init" }), toolUse(2, "t1", "Bash", { command: "ls" }), toolResult(2, "t1"), toolUse(2, "t2", "Bash", { command: "npm run migrate" })];
    expect(openStepOf(events, 2)).toEqual({ tool: "Bash", what: "npm run migrate", begun: true });
    expect(goOnMessage(record(2), events)).toBe(
      "Your last run in this conversation was interrupted: the host that ran it stopped. The step that was open then was Bash: npm run migrate. It had begun, and its outcome is unknown: it may have been done in part, in full or not at all. Do not take it again before you have looked. Look at what was done before you go on, and ask again for whatever needs asking.",
    );
  });

  it("says a step that waited for an answer had not begun, was not taken and is to be asked for again", () => {
    const events = [toolUse(1, "t9", "Edit", { file_path: "/x/a.ts" })];
    expect(openStepOf(events, 1, ["t9"])).toEqual({ tool: "Edit", what: "/x/a.ts", begun: false });
    expect(goOnMessage({ ...record(1), waited: ["t9"] }, events)).toBe(
      "Your last run in this conversation was interrupted: the host that ran it stopped. The step that was open then was Edit: /x/a.ts. It had not begun: it was waiting for the person's answer, which never came, and it was not taken. Ask for it again if it is still needed. Look at what was done before you go on, and ask again for whatever needs asking.",
    );
  });

  it("says a step had begun when it was allowed and being taken, even beside one that waited", () => {
    const events = [toolUse(1, "t8", "Bash", { command: "make build" })];
    expect(goOnMessage({ ...record(1), waited: ["t9"] }, events)).toContain("It had begun, and its outcome is unknown");
  });

  it("names no step for a run cut between steps", () => {
    const events = [toolUse(1, "t1", "Bash", { command: "ls" }), toolResult(1, "t1")];
    expect(openStepOf(events, 1)).toBeUndefined();
    expect(goOnMessage(record(1), events)).toBe("Your last run in this conversation was interrupted: the host that ran it stopped. No step was open when it stopped. Look at what was done before you go on, and ask again for whatever needs asking.");
  });

  it("names no step for a run cut before its first event, whatever an earlier run left open", () => {
    const events = [toolUse(1, "t1", "Bash", { command: "ls" })];
    expect(goOnMessage(record(2), events)).toContain("No step was open when it stopped.");
  });
});

describe("going on", () => {
  it("continues the same conversation with the host's message, and refuses a session that was not interrupted", async () => {
    const id = leftByAKilledHost(undefined);
    appendEvent(root, id, { run: 1, at: new Date().toISOString(), line: JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "make deploy" } }] } }) });
    await recoverSessions(root);
    const answer = runs.goOn(id);
    expect(answer).toMatchObject({ waits: false });
    await held();
    for (const pid of await held()) writeFileSync(join(hold, `${pid}.release`), "");
    await runs.idle();
    const [call] = fake.calls();
    expect(call.argv[call.argv.indexOf("--resume") + 1]).toBe("c-1");
    expect(call.input).toContain("The step that was open then was Bash: make deploy.");
    expect(readSession(root, id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
    expect(readSession(root, id)).not.toHaveProperty("waited");
    expect(runs.goOn(id)).toEqual({ refused: "The session was not interrupted: send it a message to go on." });
    expect(readSent(root, id).at(-1)).toMatchObject({ by: "host" });
    expect(readSessionItems(root, id)?.items.filter((item) => item.kind === "sent").at(-1)).toMatchObject({ by: "host" });
  });

  it("sends the host's message first when the person sends a message to an interrupted session, and theirs after it", async () => {
    const id = leftByAKilledHost(undefined);
    appendEvent(root, id, { run: 1, at: new Date().toISOString(), line: JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "make deploy" } }] } }) });
    await recoverSessions(root);
    const answer = runs.send(id, "Do the other thing instead.");
    expect(answer).toMatchObject({ message: { text: "Do the other thing instead." }, waits: true });
    expect(readSession(root, id)?.waiting.map((message) => message.text)).toEqual(["Do the other thing instead."]);
    for (const pid of await held()) writeFileSync(join(hold, `${pid}.release`), "");
    for (const pid of await held(2)) writeFileSync(join(hold, `${pid}.release`), "");
    await runs.idle();
    const said = fake.calls().map((call) => call.input);
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("The step that was open then was Bash: make deploy.");
    expect(said[1]).toBe("Do the other thing instead.");
    expect(readSession(root, id)).toMatchObject({ state: "done", waiting: [], lastEnd: { how: "answered" } });
    expect(readSession(root, id)).not.toHaveProperty("waited");
    const sent = readSent(root, id);
    expect(sent.slice(-2)).toMatchObject([{ text: said[0], by: "host" }, { text: "Do the other thing instead." }]);
    expect(sent.at(-1)).not.toHaveProperty("by");
    expect(readSessionItems(root, id)?.items.filter((item) => item.kind === "sent").slice(-2)).toMatchObject([{ by: "host" }, { text: "Do the other thing instead." }]);
  });
});

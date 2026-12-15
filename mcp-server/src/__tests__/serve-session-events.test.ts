import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request, type ClientRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { makeHostPass } from "../host/pass";
import { createHostRuns, type HostRuns } from "../host/runs";
import { appendEvent, createSession, readSession, sessionFolder, updateSession } from "../host/sessions";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** The reads of the host's sessions and the stream a page follows, from the files alone. */

let handle: ServeHandle;
const readers: ClientRequest[] = [];

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-session-events-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  handle = await startServer(0, { pass: makeHostPass() });
});

afterEach(async () => {
  for (const reader of readers.splice(0)) reader.destroy();
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<{ status: number; type: string | null; body: string }> => {
  const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
  return { status: answer.status, type: answer.headers.get("content-type"), body: await answer.text() };
};

const at = (): string => new Date().toISOString();

/** A session with these lines of its run in its events. */
function sessionWith(lines: string[], state: "done" | "running" = "done"): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Work.", state });
  for (const line of lines) appendEvent(TEST_ROOT, id, { run: 1, at: at(), line });
  return id;
}

const said = (number: number): string => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: `line ${number}` }] } });

interface Frame {
  id?: string;
  event: string;
  data: string;
}

/** A reader of the stream, as a browser's EventSource reads it. */
function follow(id: string, headers: Record<string, string> = {}, query = ""): { frames: () => Frame[]; until: (condition: (frames: Frame[]) => boolean) => Promise<Frame[]>; status: Promise<number>; leave: () => void } {
  const frames: Frame[] = [];
  let unfinished = "";
  let status: (code: number) => void = () => undefined;
  const statusOf = new Promise<number>((resolve) => (status = resolve));
  const reader = request({ host: "127.0.0.1", port: handle.port, path: `/host/sessions/${id}/stream${query}`, headers }, (response) => {
    status(response.statusCode ?? 0);
    response.setEncoding("utf-8");
    response.on("data", (chunk: string) => {
      const blocks = (unfinished + chunk).split("\n\n");
      unfinished = blocks.pop() ?? "";
      for (const block of blocks) {
        const fields = Object.fromEntries(block.split("\n").filter((line) => !line.startsWith(":") && line.includes(": ")).map((line) => [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)]));
        if (fields.event !== undefined) frames.push({ ...(fields.id === undefined ? {} : { id: fields.id }), event: fields.event, data: fields.data });
      }
    });
  });
  reader.on("error", () => undefined);
  reader.end();
  readers.push(reader);
  return {
    frames: () => frames,
    status: statusOf,
    until: async (condition) => {
      const end = Date.now() + 10_000;
      while (!condition(frames)) {
        if (Date.now() > end) throw new Error(`waited too long; had ${JSON.stringify(frames)}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return frames;
    },
    leave: () => reader.destroy(),
  };
}

const lineIds = (frames: Frame[]): string[] => frames.filter((frame) => frame.event === "line").map((frame) => String(frame.id));
const states = (frames: Frame[]): string[] => frames.filter((frame) => frame.event === "state").map((frame) => (JSON.parse(frame.data) as { state: string }).state);

describe("the reads", () => {
  it("lists the sessions in the index's order with those hidden named apart, and gives one session's record, as data", async () => {
    const done = sessionWith([]);
    const running = sessionWith([], "running");
    mkdirSync(join(TEST_ROOT, "assistant", "host", "sessions", "b".repeat(32)));
    const list = await get("/host/sessions");
    expect(list.type).toBe("application/json; charset=utf-8");
    expect(JSON.parse(list.body)).toEqual({ sessions: [readSession(TEST_ROOT, running), readSession(TEST_ROOT, done)], hidden: [{ folder: "b".repeat(32), reason: "it holds no record" }] });
    const one = await get(`/host/sessions/${done}`);
    expect([one.status, JSON.parse(one.body)]).toEqual([200, readSession(TEST_ROOT, done)]);
  });

  it("gives the events after a place, each with its place, and a line that cannot be read keeps its place", async () => {
    const id = sessionWith([said(1), said(2)]);
    appendFileSync(join(sessionFolder(TEST_ROOT, id), "events.jsonl"), "not an event\n");
    appendEvent(TEST_ROOT, id, { run: 1, at: at(), line: said(4) });
    appendEvent(TEST_ROOT, id, { run: 1, at: at(), host: "The run was stopped on the person's word." });
    const read = JSON.parse((await get(`/host/sessions/${id}/events?after=1`)).body) as { events: { place: number }[]; last: number };
    expect(read.events.map((placed) => placed.place)).toEqual([2, 4, 5]);
    expect(read.last).toBe(5);
    expect(JSON.parse((await get(`/host/sessions/${id}/events`)).body).events).toHaveLength(4);
    expect(JSON.parse((await get(`/host/sessions/${id}/events?after=5`)).body)).toEqual({ events: [], last: 5 });
  });

  it("never gives a line that is still being written", async () => {
    const id = sessionWith([said(1)]);
    appendFileSync(join(sessionFolder(TEST_ROOT, id), "events.jsonl"), '{"run":1,"at":"x","li');
    expect(JSON.parse((await get(`/host/sessions/${id}/events`)).body).events.map((placed: { place: number }) => placed.place)).toEqual([1]);
  });

  it("answers a session that is not there as a page that is not there", async () => {
    for (const path of [`/host/sessions/${"c".repeat(32)}`, `/host/sessions/${"c".repeat(32)}/events`, `/host/sessions/${"c".repeat(32)}/stream`, "/host/sessions/..%2F..%2Fetc", "/host/sessions/not-an-id/events"]) {
      expect(await get(path)).toEqual({ status: 404, type: "text/plain", body: "Session not found" });
    }
  });

  it("refuses a place that is not of the form", async () => {
    const id = sessionWith([said(1)]);
    for (const query of ["?after=-1", "?after=abc", "?after=1.5", "?after="]) {
      const refused = await get(`/host/sessions/${id}/events${query}`);
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body).error).toContain("not of the form");
    }
    const reader = follow(id, { "last-event-id": "seven" });
    expect(await reader.status).toBe(400);
  });

  it("asks for no pass and changes nothing", async () => {
    const id = sessionWith([said(1)]);
    const before = readSession(TEST_ROOT, id);
    expect((await get(`/host/sessions/${id}`)).status).toBe(200);
    expect(readSession(TEST_ROOT, id)).toEqual(before);
  });
});

describe("the stream", () => {
  it("sends a reader that comes after the end everything, and tells it the session is not running", async () => {
    const id = sessionWith([said(1), said(2), said(3)]);
    const frames = await follow(id).until((got) => lineIds(got).length === 3 && states(got).length === 1);
    expect(lineIds(frames)).toEqual(["1", "2", "3"]);
    expect(JSON.parse(frames[0].data)).toMatchObject({ run: 1, line: said(1) });
    expect(states(frames)).toEqual(["done"]);
  });

  it("sends a reader that leaves in the middle and comes back with the last place it saw everything after it, and nothing twice", async () => {
    const id = sessionWith([said(1), said(2), said(3)], "running");
    const first = follow(id);
    await first.until((got) => lineIds(got).length === 3);
    first.leave();
    for (const number of [4, 5, 6]) appendEvent(TEST_ROOT, id, { run: 1, at: at(), line: said(number) });
    const again = follow(id, { "last-event-id": "3" });
    expect(lineIds(await again.until((got) => lineIds(got).length === 3))).toEqual(["4", "5", "6"]);
    appendEvent(TEST_ROOT, id, { run: 1, at: at(), line: said(7) });
    expect(lineIds(await again.until((got) => lineIds(got).length === 4))).toEqual(["4", "5", "6", "7"]);
    const named = follow(id, {}, "?after=5");
    expect(lineIds(await named.until((got) => lineIds(got).length === 2))).toEqual(["6", "7"]);
  });

  it("gives two readers at once each every event once, and one leaving changes nothing for the other or for the session", async () => {
    const id = sessionWith([said(1)], "running");
    const one = follow(id);
    const two = follow(id);
    await one.until((got) => lineIds(got).length === 1);
    await two.until((got) => lineIds(got).length === 1);
    appendEvent(TEST_ROOT, id, { run: 1, at: at(), line: said(2) });
    await one.until((got) => lineIds(got).length === 2);
    one.leave();
    const before = readSession(TEST_ROOT, id);
    appendEvent(TEST_ROOT, id, { run: 1, at: at(), line: said(3) });
    expect(lineIds(await two.until((got) => lineIds(got).length === 3))).toEqual(["1", "2", "3"]);
    expect(lineIds(one.frames())).toEqual(["1", "2"]);
    expect(readSession(TEST_ROOT, id)).toEqual(before);
  });

  it("sends what a session says as data, never as markup", async () => {
    const id = sessionWith([JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "<script>alert(1)</script>\n\nevent: state\ndata: forged" }] } })]);
    const frames = await follow(id).until((got) => lineIds(got).length === 1 && states(got).length === 1);
    expect(frames.filter((frame) => frame.event === "state")).toHaveLength(1);
    expect(JSON.parse(JSON.parse(frames[0].data).line).message.content[0].text).toContain("<script>");
  });

  it("follows a run from its start to its end, and sees the state change", async () => {
    const root = TEST_ROOT;
    const hold = join(root, "hold");
    mkdirSync(join(root, "workspaces", "main", "projects"), { recursive: true });
    mkdirSync(hold);
    mkdirSync(root, { recursive: true });
    const fake = makeFakeClaude(root);
    const runs: HostRuns = createHostRuns({ install: { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], environment: { FAKE_HOLD: hold }, approvalProgram: ["/usr/bin/node", "/engine/index.js"] });
    const started = runs.start({ project: null, words: "Work." });
    if (!("session" in started)) throw new Error(started.refused);
    const reader = follow(started.session.id);
    await reader.until((got) => states(got).includes("running") && lineIds(got).length >= 2);
    const held = () => readdirSync(hold).filter((name) => name.endsWith(".held"));
    while (held().length === 0) await new Promise((resolve) => setTimeout(resolve, 20));
    for (const name of held()) writeFileSync(join(hold, name.replace(".held", ".release")), "");
    await runs.idle();
    const frames = await reader.until((got) => states(got).includes("done"));
    expect(states(frames)).toEqual(["running", "done"]);
    const lines = frames.filter((frame) => frame.event === "line").map((frame) => JSON.parse(frame.data) as { line?: string });
    expect(lines.map((event) => (event.line === undefined ? "host" : (JSON.parse(event.line) as { type: string }).type))).toEqual(["system", "system", "result"]);
    expect(lineIds(frames)).toEqual(["1", "2", "3"]);
  });

  it("is fed from the file, so a host started again sends the same places", async () => {
    const id = sessionWith([said(1), said(2)]);
    updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "interrupted" }));
    await handle.close();
    handle = await startServer(0, { pass: makeHostPass() });
    const frames = await follow(id, { "last-event-id": "1" }).until((got) => lineIds(got).length === 1 && states(got).length === 1);
    expect(lineIds(frames)).toEqual(["2"]);
    expect(states(frames)).toEqual(["interrupted"]);
  });
});

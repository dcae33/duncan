import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { endHost, startHost, type HostStart } from "../host/instance";
import { readSession, sessionsFolder, type HostSessionRecord } from "../host/sessions";
import { makeFakeClaude } from "./helpers/fake-claude";
import { openLink } from "./helpers/open-link";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** A reach at the address of a start: its form, what is refused beside it, and the pages of a session that has one. */

jest.setTimeout(30_000);

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";
const A_REACH = 'A reach is {"read": [full paths], "write": [full paths]}; a list may be left out, and nothing else is taken. No session was started.';
const NOT_HERE = "A reach is named when a session is started: a question takes none, and neither does a message. Nothing was done.";

let folder: string;
let host: Extract<HostStart, { started: true }> | undefined;
let headers: Record<string, string>;
let docs: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "serve-reach-"));
  TEST_ROOT = join(folder, "install");
  docs = join(TEST_ROOT, "docs");
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  mkdirSync(join(TEST_ROOT, "assistant", "host", "sessions"), { recursive: true });
  mkdirSync(docs);
});
afterEach(async () => {
  if (host !== undefined) await endHost(TEST_ROOT, host);
  host = undefined;
  await rm(folder, { recursive: true, force: true });
});

async function start(kind: "program" | "person" = "program"): Promise<void> {
  const passFile = join(folder, "pass");
  writeFileSync(passFile, `${PASS}\n`);
  chmodSync(passFile, 0o600);
  const started = await startHost(TEST_ROOT, 0, { ...(kind === "program" ? { program: { passFile } } : {}), runs: { program: [makeFakeClaude(folder).program], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } });
  if (!started.started) throw new Error(started.sentence);
  host = started;
  headers = kind === "program" ? { authorization: `Bearer ${PASS}` } : { ...(await openLink(started.link)), origin: `http://127.0.0.1:${started.handle.port}` };
}

function ask(path: string, body?: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const sent = request({ host: "127.0.0.1", port: host?.handle.port, path, method: text === undefined ? "GET" : "POST", agent: false, headers: { ...headers, ...(text === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) }) } }, (response) => {
      let read = "";
      response.on("data", (chunk: Buffer) => (read += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body: read }));
    });
    sent.setTimeout(8_000, () => sent.destroy(new Error(`no answer from ${path}`)));
    sent.on("error", reject);
    sent.end(text);
  });
}

const startWith = (reach: unknown, more: Record<string, unknown> = {}): ReturnType<typeof ask> => ask("/api/session-start", { project: null, words: "Hello.", ...more, reach });
const errorOf = (answer: { body: string }): string => (JSON.parse(answer.body) as { error: string }).error;
const sessionsThere = (): string[] => readdirSync(sessionsFolder(TEST_ROOT));

describe.each(["program", "person"] as const)("a reach at the start's address, on a %s's host", (kind) => {
  it("is taken beside the name and the class, with a list left out for an empty one, and shown in the record", async () => {
    await start(kind);
    const answer = await startWith({ read: [docs] }, { modelClass: "light", ...(kind === "program" ? { name: "Ada" } : {}) });
    expect(answer.status).toBe(200);
    const { session } = JSON.parse(answer.body) as { session: HostSessionRecord };
    expect(session.reach).toEqual({ read: [docs], write: [], own: join(sessionsFolder(TEST_ROOT), session.id, "own") });
    expect(session.format).toBe(4);
    expect(existsSync((session.reach as { own: string }).own)).toBe(true);
    expect(JSON.parse((await ask(`/host/sessions/${session.id}${kind === "program" ? "?name=Ada" : ""}`)).body)).toMatchObject({ reach: session.reach });
    const empty = await startWith({});
    expect((JSON.parse(empty.body) as { session: HostSessionRecord }).session.reach).toMatchObject({ read: [], write: [] });
    const page = await ask(`/sessions/${session.id}`);
    if (kind === "person") expect(page).toMatchObject({ status: 200, body: expect.stringContaining("Conversation") });
    expect((await ask("/host/sessions")).status).toBe(200);
  });

  it("is refused in any other form, with its sentence and nothing left", async () => {
    await start(kind);
    for (const reach of [null, "docs", [docs], { read: docs }, { read: [1] }, { read: [docs], more: [] }, { reads: [docs] }]) {
      expect({ reach, error: errorOf(await startWith(reach)) }).toEqual({ reach, error: A_REACH });
    }
    expect(sessionsThere()).toEqual([]);
  });
});

describe("a reach where none is taken", () => {
  it("is refused on a question's address and with a message, with a sentence and not ignored", async () => {
    await start();
    const first = JSON.parse((await startWith({ read: [docs] })).body) as { session: HostSessionRecord };
    const before = sessionsThere();
    const question = await ask("/api/session-ask", { words: "What?", reach: { read: [docs] } });
    const message = await ask("/api/session-send", { session: first.session.id, text: "More.", reach: { read: [] } });
    for (const answer of [question, message]) expect({ status: answer.status, error: errorOf(answer) }).toEqual({ status: 400, error: NOT_HERE });
    expect(sessionsThere()).toEqual(before);
    expect(readSession(TEST_ROOT, first.session.id)?.waiting.map((waiting) => waiting.text)).not.toContain("More.");
  });

  it("is refused for what it names, with the host's own sentence and nothing left, also for ten thousand folders", async () => {
    await start();
    expect(errorOf(await startWith({ write: [join(TEST_ROOT, "assistant")] }))).toContain("no session is given");
    expect(errorOf(await startWith({ read: Array.from({ length: 10_000 }, (_, number) => `${docs}/${number}`) }))).toBe("A reach names at most 50 folders, and this one names 10000. No session was started.");
    expect(sessionsThere()).toEqual([]);
  });
});

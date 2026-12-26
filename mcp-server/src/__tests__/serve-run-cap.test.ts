import { chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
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
import { CAP_NEEDS_GO_ON, NOT_A_CAP, NO_CAP_ON_SUBSCRIPTION } from "../host/runs";
import { createSession, readSession, sessionsFolder, type HostSessionRecord } from "../host/sessions";
import { SURFACE_PARTS } from "../host/surface";
import { makeFakeClaude } from "./helpers/fake-claude";
import { openLink } from "./helpers/open-link";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** A cap at the addresses of the acts that start a run, on a program's host and on a person's. */

jest.setTimeout(30_000);

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";

let folder: string;
let host: Extract<HostStart, { started: true }> | undefined;
let headers: Record<string, string>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "serve-run-cap-"));
  TEST_ROOT = join(folder, "install");
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  mkdirSync(join(TEST_ROOT, "assistant", "host", "sessions"), { recursive: true });
});
afterEach(async () => {
  if (host !== undefined) await endHost(TEST_ROOT, host);
  host = undefined;
  await rm(folder, { recursive: true, force: true });
});

function onKey(): void {
  const keyFile = join(folder, "key");
  writeFileSync(keyFile, "sk-a-key-of-the-test-only\n", { mode: 0o600 });
  writeFileSync(join(TEST_ROOT, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile: keyFile } }));
}

async function start(kind: "program" | "person"): Promise<void> {
  const passFile = join(folder, "pass");
  writeFileSync(passFile, `${PASS}\n`);
  chmodSync(passFile, 0o600);
  const started = await startHost(TEST_ROOT, 0, { ...(kind === "program" ? { program: { passFile } } : {}), runs: { program: [makeFakeClaude(folder).program], install: { workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX } } });
  if (!started.started) throw new Error(started.sentence);
  host = started;
  headers = kind === "program" ? { authorization: `Bearer ${PASS}` } : { ...(await openLink(started.link)), origin: `http://127.0.0.1:${started.handle.port}` };
}

function ask(path: string, text?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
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
const post = (path: string, body: unknown): ReturnType<typeof ask> => ask(path, JSON.stringify(body));
const errorOf = (answer: { body: string }): string => (JSON.parse(answer.body) as { error: string }).error;
const sessionIn = (answer: { body: string }): HostSessionRecord => (JSON.parse(answer.body) as { session: HostSessionRecord }).session;

async function ended(id: string, count: number): Promise<HostSessionRecord> {
  const end = Date.now() + 10_000;
  for (;;) {
    const record = readSession(TEST_ROOT, id);
    if ((record?.ended?.length ?? 0) >= count && record?.state === "done") return record;
    if (Date.now() > end) throw new Error("the run did not end");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe.each(["program", "person"] as const)("a cap at the addresses of a %s's host", (kind) => {
  it("is taken with a start, a question, a message and going on, and each run's entry is read back", async () => {
    onKey();
    await start(kind);
    const first = sessionIn(await post("/api/session-start", { project: null, words: "Hello.", capUsd: 1 })).id;
    await ended(first, 1);
    expect((await post("/api/session-send", { session: first, text: "More.", capUsd: 2 })).status).toBe(200);
    await ended(first, 2);
    const question = sessionIn(await post("/api/session-ask", { words: "What?", capUsd: 3 })).id;
    await ended(question, 1);
    const interrupted = createSession(TEST_ROOT, { project: null, firstWords: "words", state: "interrupted" }).id;
    expect(errorOf(await post("/api/session-send", { session: interrupted, text: "More.", capUsd: 2 }))).toBe(CAP_NEEDS_GO_ON);
    expect((await post("/api/session-go-on", { session: interrupted, capUsd: 4 })).status).toBe(200);
    await ended(interrupted, 1);
    const read = JSON.parse((await ask(`/host/sessions/${first}`)).body) as HostSessionRecord;
    expect(read.ended?.map((run) => [run.run, run.how, run.capUsd, run.costIs])).toEqual([[1, "answered", 1, "reported"], [2, "answered", 2, "reported"]]);
    expect(readSession(TEST_ROOT, question)?.ended?.[0].capUsd).toBe(3);
    expect(readSession(TEST_ROOT, interrupted)?.ended?.[0].capUsd).toBe(4);
  });

  it("is refused in words when it is no sum, with nothing left", async () => {
    onKey();
    await start(kind);
    for (const cap of ['"2"', "null", "-1", "0", "0.01", "1e999", "1e21", "[2]"]) {
      const answer = await ask("/api/session-start", `{"project":null,"words":"Hello.","capUsd":${cap}}`);
      expect({ cap, status: answer.status, error: errorOf(answer) }).toEqual({ cap, status: 400, error: NOT_A_CAP });
    }
    expect(readdirSync(sessionsFolder(TEST_ROOT))).toEqual([]);
  });

  it("is refused on a subscription", async () => {
    await start(kind);
    expect(errorOf(await post("/api/session-start", { project: null, words: "Hello.", capUsd: 2 }))).toBe(NO_CAP_ON_SUBSCRIPTION);
    expect(readdirSync(sessionsFolder(TEST_ROOT))).toEqual([]);
  });
});

describe("what the surface offers", () => {
  it("names the cap and the record of the runs among its parts", () => {
    expect(SURFACE_PARTS).toEqual(expect.arrayContaining(["caps", "costs"]));
  });

  it("is used by no page of a person's own host: nothing there sends a cap", async () => {
    onKey();
    await start("person");
    const { id } = createSession(TEST_ROOT, { project: null, firstWords: "words" });
    for (const path of ["/sessions", `/sessions/${id}`]) expect((await ask(path)).body).not.toContain("capUsd");
  });
});

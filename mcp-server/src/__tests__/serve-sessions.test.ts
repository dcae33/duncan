import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { askingFoldersOf, readAnswer, writeRequest } from "../host/asking";
import { NOT_THE_PERSONS_BROWSER, PASS_HEADER, makeHostPass, type HostPass } from "../host/pass";
import { createHostRuns, type HostRuns } from "../host/runs";
import { listSessions, readSession, sessionFolder, sessionsFolder } from "../host/sessions";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { openLink, type PassHeaders } from "./helpers/open-link";

/**
 * The console's addresses that act on the host's sessions: each behind the refusals of every write, in
 * their order, then the pass, and each answering with what the host's own function answers.
 */

let root: string;
let hold: string;
let fake: FakeClaude;
let runs: HostRuns;
let handle: ServeHandle;
let pass: HostPass;
let browser: PassHeaders;
const environment: NodeJS.ProcessEnv = {};

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-sessions-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  root = join(TEST_ROOT, "install");
  hold = join(TEST_ROOT, "hold");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(hold);
  mkdirSync(root, { recursive: true });
  fake = makeFakeClaude(TEST_ROOT);
  for (const name of Object.keys(environment)) delete environment[name];
  environment.FAKE_HOLD = hold;
  runs = createHostRuns({ install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program], environment, approvalProgram: ["/usr/bin/node", "/engine/index.js"] });
  pass = makeHostPass();
  handle = await startServer(0, { pass, runs });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
});

afterEach(async () => {
  // Also a run that holds only after this began, so that a failing case leaves none behind.
  const release = (): void => readdirSync(hold).filter((file) => file.endsWith(".held")).forEach((file) => writeFileSync(join(hold, file.replace(".held", ".release")), ""));
  release();
  const releasing = setInterval(release, 50);
  await runs.idle();
  clearInterval(releasing);
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

/** A POST with the headers given, through node:http, which lets a test name another host as a page could. */
function post(path: string, headers: Record<string, string>, body: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port: handle.port, path, method: "POST", headers }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, text }));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

const own = (): Record<string, string> => ({ host: `127.0.0.1:${handle.port}`, "content-type": "application/json" });
const asPerson = (command: string, body: unknown): Promise<{ status: number; text: string }> => post(`/api/${command}`, { ...own(), ...browser }, JSON.stringify(body));
const parsed = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;

async function until(condition: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const heldRuns = (): number => readdirSync(hold).filter((name) => name.endsWith(".held")).length;

/** A session started through the address, its run held before its result. */
async function startedSession(): Promise<string> {
  const answer = await asPerson("session-start", { project: "billing", words: "Fix the totals." });
  expect(answer.status).toBe(200);
  const id = String((parsed(answer.text).session as { id: string }).id);
  await until(() => heldRuns() === 1, "the run");
  return id;
}

/** A step held in the session, asked as the approval tool asks it. */
async function heldStep(id: string, stepId: string, tool = "Bash", input: Record<string, unknown> = { command: "touch notes.md" }): Promise<void> {
  writeRequest(askingFoldersOf(sessionFolder(root, id)).asked, { id: stepId, tool, input });
  await until(() => readSession(root, id)?.held?.some((step) => step.id === stepId) === true, "the hold");
}

const ID = "a".repeat(32);
const ADDRESSES: [string, Record<string, unknown>][] = [
  ["session-start", { project: "billing", words: "Fix the totals." }],
  ["session-send", { session: ID, text: "And the summary." }],
  ["session-take-back", { session: ID, message: "m1" }],
  ["session-stop", { session: ID }],
  ["session-go-on", { session: ID }],
  ["session-answer-step", { session: ID, step: "toolu_1", decision: "allow" }],
  ["session-answer-question", { session: ID, step: "toolu_1", decision: "answer", answers: { "Which?": { choices: ["A"] } } }],
];

describe("each address with the pass reaches the host's own function", () => {
  it("starts a session, and answers with its record and no more", async () => {
    const answer = await asPerson("session-start", { project: "billing", words: "Fix the totals." });
    expect(answer.status).toBe(200);
    const { session } = parsed(answer.text) as { session: { id: string } };
    expect(Object.keys(parsed(answer.text))).toEqual(["session"]);
    await until(() => heldRuns() === 1, "the run");
    expect(session).toMatchObject({ format: 1, project: "billing", firstWords: "Fix the totals.", state: "running" });
    expect(Object.keys(session).every((key) => key in (readSession(root, session.id) ?? {}) || key === "waiting")).toBe(true);
    expect(listSessions(root).sessions.map((entry) => entry.id)).toEqual([session.id]);
    expect(fake.calls()[0].input).toBe("The work is in the project billing.\n\nFix the totals.");
  });

  it("takes a name every object has, such as constructor, for no address at all", async () => {
    expect(await asPerson("constructor", { anything: true })).toEqual({ status: 404, text: JSON.stringify({ error: "Unknown command: constructor" }) });
  });

  it("refuses a start in the function's own words, with the status of a refused write", async () => {
    const answer = await asPerson("session-start", { project: "orders", words: "Hello." });
    expect(answer).toEqual({ status: 400, text: JSON.stringify({ error: "There is no project orders in this install: no session was started." }) });
  });

  it("sends a message that waits during a run, and takes it back", async () => {
    const id = await startedSession();
    const sent = await asPerson("session-send", { session: id, text: "And the summary." });
    expect(sent.status).toBe(200);
    const { message, waits } = parsed(sent.text) as { message: { id: string }; waits: boolean };
    expect(waits).toBe(true);
    expect(await asPerson("session-take-back", { session: id, message: message.id })).toEqual({ status: 200, text: JSON.stringify({ takenBack: message.id }) });
    expect(readSession(root, id)?.waiting).toEqual([]);
    expect(await asPerson("session-take-back", { session: id, message: message.id })).toMatchObject({ status: 400, text: expect.stringContaining("is not waiting in this session") as string });
  });

  it("stops a run, and says in the function's words when there is nothing to stop", async () => {
    const id = await startedSession();
    expect(await asPerson("session-stop", { session: id })).toEqual({ status: 200, text: JSON.stringify({ stopped: true, sentence: "The run was stopped on the person's word." }) });
    expect(readSession(root, id)?.lastEnd?.how).toBe("stopped");
    expect(await asPerson("session-stop", { session: id })).toEqual({ status: 400, text: JSON.stringify({ error: "The session has no run going: nothing was stopped." }) });
  });

  it("goes on after an interruption, and refuses a session that was not interrupted in the function's words", async () => {
    const id = await startedSession();
    await runs.stop(id);
    expect(await asPerson("session-go-on", { session: id })).toEqual({ status: 400, text: JSON.stringify({ error: "The session was not interrupted: send it a message to go on." }) });
  });

  it("allows and refuses a held step, and the first answer counts", async () => {
    const id = await startedSession();
    await heldStep(id, "toolu_1");
    await heldStep(id, "toolu_2");
    const allowed = await asPerson("session-answer-step", { session: id, step: "toolu_1", decision: "allow" });
    expect(allowed.status).toBe(200);
    expect(parsed(allowed.text)).toMatchObject({ session: id, step: { id: "toolu_1", tool: "Bash" }, answered: { decision: "allow", input: { command: "touch notes.md" } } });
    expect(await asPerson("session-answer-step", { session: id, step: "toolu_2", decision: "refuse", words: "Not now." })).toMatchObject({ status: 200 });
    expect(readAnswer(askingFoldersOf(sessionFolder(root, id)).answers, "toolu_2")).toMatchObject({ decision: "refuse", words: "Not now." });
    expect(await asPerson("session-answer-step", { session: id, step: "toolu_1", decision: "refuse" })).toMatchObject({ status: 400, text: expect.stringContaining("answered already") as string });
  });

  it("answers a question, and refuses a wrong answer in plain words", async () => {
    const id = await startedSession();
    await heldStep(id, "toolu_q", "AskUserQuestion", { questions: [{ question: "Which format?", options: [{ label: "Summary" }, { label: "Detailed" }], multiSelect: false }] });
    expect(await asPerson("session-answer-question", { session: id, step: "toolu_q", decision: "answer", answers: { "Which format?": { choices: ["Brief"] } } })).toEqual({
      status: 400,
      text: JSON.stringify({ error: '"Brief" is not a choice of the question "Which format?": nothing was answered.' }),
    });
    const answered = await asPerson("session-answer-question", { session: id, step: "toolu_q", decision: "answer", answers: { "Which format?": { choices: ["Summary"] } } });
    expect(answered.status).toBe(200);
    expect(parsed(answered.text)).toMatchObject({ answered: { decision: "answer", answers: { "Which format?": "Summary" } } });
  });
});

describe("each address refuses, with the refusal that comes first, and changes nothing", () => {
  const nothingStarted = (): void => {
    expect(fake.calls()).toEqual([]);
    expect(existsSync(sessionsFolder(root))).toBe(false);
  };

  it.each(ADDRESSES)("%s without the pass", async (command, body) => {
    const refused = await post(`/api/${command}`, own(), JSON.stringify(body));
    expect(refused).toEqual({ status: 403, text: JSON.stringify({ error: NOT_THE_PERSONS_BROWSER }) });
    nothingStarted();
  });

  it.each(ADDRESSES)("%s with the cookie alone, as another server of the machine is sent it, or with the header alone", async (command, body) => {
    const alone: Record<string, string>[] = [{ cookie: browser.cookie }, { [PASS_HEADER]: browser[PASS_HEADER] }];
    for (const held of alone) {
      expect(await post(`/api/${command}`, { ...own(), ...held }, JSON.stringify(body))).toEqual({ status: 403, text: JSON.stringify({ error: NOT_THE_PERSONS_BROWSER }) });
    }
    nothingStarted();
  });

  it.each(ADDRESSES)("%s from another site's page, with or without the pass", async (command, body) => {
    for (const headers of [{ ...own(), origin: "https://evil.example.com" }, { ...own(), origin: "https://evil.example.com", ...browser }, { ...own(), "sec-fetch-site": "cross-site", ...browser }]) {
      expect(await post(`/api/${command}`, headers, JSON.stringify(body))).toEqual({ status: 403, text: JSON.stringify({ error: "a page of another site may not change anything here" }) });
    }
    nothingStarted();
  });

  it.each(ADDRESSES)("%s under another host's name, with or without the pass", async (command, body) => {
    for (const headers of [{ ...own(), host: "evil.example.com" }, { ...own(), host: "evil.example.com", ...browser }]) {
      expect(await post(`/api/${command}`, headers, JSON.stringify(body))).toEqual({ status: 403, text: "This server answers only to this machine's own name" });
    }
    nothingStarted();
  });

  it.each(ADDRESSES)("%s as a plain form, with or without the pass", async (command) => {
    for (const headers of [{ ...own(), "content-type": "application/x-www-form-urlencoded" }, { ...own(), "content-type": "text/plain", ...browser }]) {
      expect(await post(`/api/${command}`, headers, "session=x")).toEqual({ status: 403, text: JSON.stringify({ error: "send JSON, as application/json" }) });
    }
    nothingStarted();
  });

  it.each(ADDRESSES)("%s with a body that is not of the form, in plain words", async (command) => {
    for (const body of [{}, { session: 5 }, { project: "billing", words: "x", extra: true }]) {
      const refused = await asPerson(command, body);
      expect(refused.status).toBe(400);
      expect(String(parsed(refused.text).error)).toMatch(/^The request is not of the form this address takes: send \{.+\}\.$/);
    }
    nothingStarted();
  });

  it.each([
    ["session-start", { project: null, words: "  \n\t " }],
    ["session-send", { session: "0".repeat(32), text: "   " }],
  ])("%s with a message of spaces alone, which reaches no session", async (command, body) => {
    const refused = await asPerson(command, body);
    expect(refused.status).toBe(400);
    expect(String(parsed(refused.text).error)).toMatch(/^The request is not of the form this address takes: /);
    nothingStarted();
  });

  it("session-start with a class that is not a word, naming the field that may be left out", async () => {
    const refused = await asPerson("session-start", { project: "billing", words: "x", modelClass: 5 });
    expect(refused.status).toBe(400);
    expect(String(parsed(refused.text).error)).toBe('The request is not of the form this address takes: send {"project": the name of a project or null, "words": what is wanted, "modelClass": one of light, standard, frontier, which may be left out}.');
    nothingStarted();
  });

  it("a session of the host holds no pass, so a request from inside it cannot answer", async () => {
    const values = [browser.cookie.split("=")[1], browser[PASS_HEADER]];
    environment.FAKE_FIND = Buffer.from(values[0]).toString("hex");
    const id = await startedSession();
    await heldStep(id, "toolu_1");
    const [call] = fake.calls();
    expect(call.found).toEqual([]);
    for (const file of ["session.json", "events.jsonl", "run-settings.json"]) for (const value of values) expect(readFileSync(join(sessionFolder(root, id), file), "utf-8")).not.toContain(value);
    expect(await post("/api/session-answer-step", own(), JSON.stringify({ session: id, step: "toolu_1", decision: "allow" }))).toEqual({ status: 403, text: JSON.stringify({ error: NOT_THE_PERSONS_BROWSER }) });
    expect(readAnswer(askingFoldersOf(sessionFolder(root, id)).answers, "toolu_1")).toBeUndefined();
    expect(readSession(root, id)?.held?.map((step) => step.id)).toEqual(["toolu_1"]);
  });
});

describe("a server with no sessions", () => {
  it("answers the addresses of sessions with the plain sentence that it runs none", async () => {
    const plain = await startServer(0, { pass });
    try {
      const answered = await fetch(`http://127.0.0.1:${plain.port}/api/session-start`, { method: "POST", headers: { "content-type": "application/json", ...browser }, body: JSON.stringify({ project: null, words: "x" }) });
      expect(answered.status).toBe(404);
    } finally {
      await plain.close();
    }
  });

  it("started without a pass, takes no write at all", async () => {
    const open = await startServer(0);
    try {
      const answered = await fetch(`http://127.0.0.1:${open.port}/api/claim-task`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: "demo" }) });
      expect([answered.status, (await answered.json()) as unknown]).toEqual([403, { error: NOT_THE_PERSONS_BROWSER }]);
    } finally {
      await open.close();
    }
  });
});

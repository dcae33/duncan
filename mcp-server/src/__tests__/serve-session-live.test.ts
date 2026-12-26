import { mkdirSync } from "node:fs";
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
import { addressesOf, isNewlyWaiting, placeDrawn, placesOf, SESSION_SCRIPT, writeOf } from "../dashboard/session-script";
import { LIST_POLL_MS, FIRST_PAGE_SCRIPT, lacksPass, listSignature, mayReload } from "../dashboard/sessions-view";
import { PASS_HEADER, PASS_STORAGE, makeHostPass, type HostPass } from "../host/pass";
import type { HostRuns } from "../host/runs";
import { appendEvent, createSession, updateSession, type HostSessionRecord } from "../host/sessions";
import { openLink, type PassHeaders } from "./helpers/open-link";

/** A session's page followed live: the drawing from a place on, what each button sends, and the script that does it. */

let handle: ServeHandle;
let pass: HostPass;
let browser: PassHeaders;
/** What the host's functions were called with, through the console's own addresses. */
const calls: unknown[][] = [];

const runs = {
  start: (given: unknown) => (calls.push(["start", given]), { refused: "not here" }),
  send: (id: string, text: string) => (calls.push(["send", id, text]), { message: { id: "m", text, at: "x" }, waits: false }),
  takeBack: (id: string, message: string) => (calls.push(["takeBack", id, message]), { takenBack: message }),
  stop: async (id: string) => (calls.push(["stop", id]), { stopped: true, sentence: "Stopped." }),
  goOn: (id: string) => (calls.push(["goOn", id]), { message: { id: "m", text: "t", at: "x" }, waits: false }),
  endAll: async () => undefined,
  idle: async () => undefined,
  approvals: {
    answerStep: (id: string, step: string, word: unknown) => (calls.push(["answerStep", id, step, word]), { answered: {}, session: id, step: {} }),
    answerQuestion: (id: string, step: string, word: unknown) => (calls.push(["answerQuestion", id, step, word]), { answered: {}, session: id, step: {} }),
    watch: () => () => [],
    settle: () => undefined,
  },
} as unknown as HostRuns;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-session-live-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  calls.splice(0);
  pass = makeHostPass();
  handle = await startServer(0, { pass, runs, vendorFolder: join(TEST_ROOT, "vendor") });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
});

afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<{ status: number; headers: Headers; body: string }> => {
  const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
  return { status: answer.status, headers: answer.headers, body: await answer.text() };
};

/** A write as the page's script sends it from the console's own page: the headers the script gives it, and the cookie the browser adds. */
function sendAsPage(address: string, body: unknown, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port: handle.port, path: address, method: "POST", headers: { host: `127.0.0.1:${handle.port}`, cookie: browser.cookie, ...headers } }, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    sent.on("error", reject);
    sent.end(JSON.stringify(body));
  });
}

const at = "2026-12-15T10:00:00.000Z";
const line = (id: string, value: unknown): void => appendEvent(TEST_ROOT, id, { run: 1, at, line: JSON.stringify(value) });
const said = (text: string): unknown => ({ type: "assistant", message: { content: [{ type: "text", text }] } });

function sessionWith(change: Partial<HostSessionRecord> = {}): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Work." });
  updateSession(TEST_ROOT, id, (record) => ({ ...record, runs: 1, ...change }));
  return id;
}

interface Part {
  last: number;
  state: string;
  items: { key: string; html: string }[];
  "session-top": string;
  "held-apart": string;
  controls: string;
  mark: string;
}

describe("the drawing from a place on", () => {
  it("gives nothing before the place, and again whole a step that changed after it, drawn as the whole page draws it", async () => {
    const id = sessionWith({ state: "running" });
    line(id, said("One."));
    line(id, { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }] } });
    line(id, said("Three."));
    line(id, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.md" }] } });
    const whole = (await get(`/sessions/${id}`)).body;
    const answer = await get(`/sessions/${id}/items?after=3`);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const part = JSON.parse(answer.body) as Part;
    expect(part.last).toBe(4);
    expect(part.state).toBe("running");
    expect(part.items.map((item) => item.key)).toEqual(["step-toolu_1"]);
    expect(whole).toContain(part.items[0].html);
    expect(part.items[0].html).toContain('<pre class="text-box">a.md</pre>');
    expect(whole).toContain(part["session-top"]);
    expect(whole).toContain(part.controls);
    expect(part.mark).toBe("");
  });

  it("gives every item from place 0, none after the last, and the place asked from when nothing came", async () => {
    const id = sessionWith();
    line(id, said("One."));
    expect((JSON.parse((await get(`/sessions/${id}/items?after=0`)).body) as Part).items.map((item) => item.key)).toEqual(["sent-1-0", "said-1-0"]);
    expect(JSON.parse((await get(`/sessions/${id}/items?after=9`)).body)).toMatchObject({ items: [], last: 9 });
  });

  it("draws a step that came to wait again with its buttons, by the host's sentence that says so", async () => {
    const id = sessionWith({ state: "running" });
    line(id, { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "truncate -s 5 a" } }] } });
    updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "truncate -s 5 a" }, at, run: 1 }] }));
    appendEvent(TEST_ROOT, id, { run: 1, at, host: "The session waits for the person: it asks to use Bash: truncate -s 5 a." });
    const part = JSON.parse((await get(`/sessions/${id}/items?after=1`)).body) as Part;
    expect(part.state).toBe("waiting-for-person");
    expect(part.items.map((item) => item.key)).toEqual(["step-toolu_1"]);
    expect(part.items[0].html).toContain(" open>");
    expect(part.items[0].html).toContain('data-decision="allow"');
    expect(part["session-top"]).toContain('data-state="waiting-for-person"');
    expect(part.mark).toContain(`href="#step-toolu_1"`);
  });

  it("answers a place not of the form and a session that is not there", async () => {
    const id = sessionWith();
    expect((await get(`/sessions/${id}/items?after=-1`)).status).toBe(400);
    expect((await get(`/sessions/${id}/items?after=x`)).status).toBe(400);
    expect((await get(`/sessions/${"0".repeat(32)}/items?after=0`)).status).toBe(404);
  });
});

describe("a session the host holds as out of the line while its record still says otherwise", () => {
  const left = (record: HostSessionRecord): HostSessionRecord => {
    const { place: _place, ...rest } = record;
    return { ...rest, state: "done" };
  };
  afterEach(() => delete (runs as { asItStands?: unknown }).asItStands);

  it("is drawn as the host holds it, whole, in the part and on the console", async () => {
    const id = sessionWith({ state: "waiting-turn", place: 1 });
    const pages = async (): Promise<string[]> => [(await get(`/sessions/${id}`)).body, (JSON.parse((await get(`/sessions/${id}/items?after=0`)).body) as Part).controls];
    for (const page of await pages()) expect(page).toContain("Leave the line");
    (runs as { asItStands?: unknown }).asItStands = left;
    for (const page of await pages()) expect(page).not.toContain("Leave the line");
    expect((await get("/")).body).not.toContain("number 1 in the line");
  });
});

describe("what each button sends, accepted by its address and reaching the host's function", () => {
  const session = "0123456789abcdef0123456789abcdef";
  const cases: [string, Parameters<typeof writeOf>[2], string, unknown, unknown[]][] = [
    ["step", { step: "toolu_1", decision: "allow", words: "ignored" }, "/api/session-answer-step", { session, step: "toolu_1", decision: "allow" }, ["answerStep", session, "toolu_1", { decision: "allow" }]],
    ["step", { step: "toolu_1", decision: "refuse", words: "Not this file." }, "/api/session-answer-step", { session, step: "toolu_1", decision: "refuse", words: "Not this file." }, ["answerStep", session, "toolu_1", { decision: "refuse", words: "Not this file." }]],
    ["step", { step: "toolu_1", decision: "refuse", words: "  " }, "/api/session-answer-step", { session, step: "toolu_1", decision: "refuse" }, ["answerStep", session, "toolu_1", { decision: "refuse" }]],
    [
      "question",
      { step: "toolu_q", decision: "answer", words: "", picked: [{ question: "Which format?", choices: ["Summary"], words: "" }] },
      "/api/session-answer-question",
      { session, step: "toolu_q", decision: "answer", answers: { "Which format?": { choices: ["Summary"] } } },
      ["answerQuestion", session, "toolu_q", { decision: "answer", answers: { "Which format?": { choices: ["Summary"] } } }],
    ],
    [
      "question",
      { step: "toolu_q", decision: "answer", picked: [{ question: "Which format?", choices: ["Summary"], words: "" }, { question: "Which sections?", choices: ["Introduction", "Conclusion"], words: "" }] },
      "/api/session-answer-question",
      { session, step: "toolu_q", decision: "answer", answers: { "Which format?": { choices: ["Summary"] }, "Which sections?": { choices: ["Introduction", "Conclusion"] } } },
      ["answerQuestion", session, "toolu_q", { decision: "answer", answers: { "Which format?": { choices: ["Summary"] }, "Which sections?": { choices: ["Introduction", "Conclusion"] } } }],
    ],
    [
      "question",
      { step: "toolu_q", decision: "answer", picked: [{ question: "Which format?", choices: ["Summary"], words: "A table, please." }] },
      "/api/session-answer-question",
      { session, step: "toolu_q", decision: "answer", answers: { "Which format?": { words: "A table, please." } } },
      ["answerQuestion", session, "toolu_q", { decision: "answer", answers: { "Which format?": { words: "A table, please." } } }],
    ],
    ["question", { step: "toolu_q", decision: "refuse", words: "Not now." }, "/api/session-answer-question", { session, step: "toolu_q", decision: "refuse", words: "Not now." }, ["answerQuestion", session, "toolu_q", { decision: "refuse", words: "Not now." }]],
    ["send", { text: "Then the tests." }, "/api/session-send", { session, text: "Then the tests." }, ["send", session, "Then the tests."]],
    ["take-back", { message: "m1" }, "/api/session-take-back", { session, message: "m1" }, ["takeBack", session, "m1"]],
    ["stop", {}, "/api/session-stop", { session }, ["stop", session]],
    ["go-on", {}, "/api/session-go-on", { session }, ["goOn", session]],
  ];

  it.each(cases)("%s %j", async (action, values, address, body, call) => {
    const write = writeOf(action, session, values, browser[PASS_HEADER]);
    expect(write).toEqual({ address, headers: { "content-type": "application/json", [PASS_HEADER]: browser[PASS_HEADER] }, body });
    expect(await sendAsPage(String(write?.address), write?.body, write?.headers ?? {})).toBe(200);
    expect(calls).toEqual([call]);
  });

  it.each(cases)("%s %j from a browser that keeps no second value is still sent, and refused with the pass's sentence", async (action, values, address, body) => {
    for (const kept of [null, undefined, ""]) {
      const write = writeOf(action, session, values, kept);
      expect(write).toEqual({ address, headers: { "content-type": "application/json" }, body });
      expect(await sendAsPage(String(write?.address), write?.body, write?.headers ?? {})).toBe(403);
    }
    expect(calls).toEqual([]);
  });

  it("sends nothing for a button it does not know", () => {
    expect(writeOf("allow-always", session, {})).toBeUndefined();
  });
});

describe("the place followed and what is replaced", () => {
  it("follows from the place the page was drawn at", async () => {
    const id = sessionWith();
    line(id, said("One."));
    line(id, said("Two."));
    const body = (await get(`/sessions/${id}`)).body;
    const drawnAt = placeDrawn(/id="conversation" data-session="[0-9a-f]+" data-last="(\d+)"/.exec(body)?.[1]);
    expect(drawnAt).toBe(2);
    expect(addressesOf(id, drawnAt)).toEqual({ items: `/sessions/${id}/items?after=2`, stream: `/host/sessions/${id}/stream?after=2` });
    expect(placeDrawn(null)).toBe(0);
    expect(placeDrawn("2x")).toBe(0);
  });

  it("replaces an item shown under the same key, and adds a new one at the end, once", () => {
    expect(placesOf(["sent-1-0", "step-toolu_1"], [{ key: "step-toolu_1" }, { key: "said-5-0" }, { key: "said-5-0" }])).toEqual([
      { key: "step-toolu_1", put: "replace" },
      { key: "said-5-0", put: "append" },
      { key: "said-5-0", put: "replace" },
    ]);
  });

  it("tells the person once, when the session comes to wait", () => {
    expect(isNewlyWaiting("running", "waiting-for-person")).toBe(true);
    expect(isNewlyWaiting("waiting-for-person", "waiting-for-person")).toBe(false);
    expect(isNewlyWaiting("waiting-for-person", "running")).toBe(false);
  });
});

describe("the script", () => {
  it("is one file the host serves, under the policy, with the functions the tests call", async () => {
    const script = await get("/scripts/session.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    expect(script.body).toBe(SESSION_SCRIPT);
    for (const name of ["headersOf", "writeOf", "bodyOf", "placeDrawn", "addressesOf", "placesOf", "isNewlyWaiting", "drawSign", "countedTime", "signAtSend", "signAfterAnswer", "lostSign", "onStream", "signNews"]) expect(script.body).toContain(`function ${name}(`);
    expect(script.body).toContain(`var WRITE_PASS = ${JSON.stringify({ header: PASS_HEADER, storage: PASS_STORAGE })};`);
    expect(script.body).toContain("window.localStorage.getItem(WRITE_PASS.storage)");
    expect(script.body).toContain("headers: write.headers");
    expect(script.body).not.toContain('headers: { "content-type": "application/json" }, body');
    expect(script.body).toContain("new EventSource(");
    expect(script.body).toContain("prefers-reduced-motion: reduce");
    expect(() => new Function(script.body)).not.toThrow();
  });

  it("is the page's only script, and no script or handler is written into the page", async () => {
    const id = sessionWith({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "ls" }, at, run: 1 }] });
    const { body, headers } = await get(`/sessions/${id}`);
    expect(headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(body.match(/<script\b[^>]*>/g)).toEqual(['<script src="/scripts/session.js">']);
    expect(body).not.toMatch(/\son[a-z]+=|javascript:/i);
  });
});

describe("the first page's script follows the list", () => {
  const idle = { typed: false, writing: false, hidden: false };

  it("compares which sessions there are and in which state, whatever their order or last line", () => {
    const one = { id: "a", state: "running" };
    const two = { id: "b", state: "done" };
    expect(listSignature({ sessions: [one, two] })).toBe(listSignature({ sessions: [two, { ...one }] }));
    expect(listSignature({ sessions: [one, two] })).not.toBe(listSignature({ sessions: [one, { ...two, state: "waiting-for-person" }] }));
    expect(listSignature({ sessions: [one] })).not.toBe(listSignature({ sessions: [one, two] }));
    expect(listSignature({ sessions: [] })).toBe("");
    for (const notAList of [null, undefined, {}, { error: "x" }]) expect(listSignature(notAList)).toBeUndefined();
  });

  it("reloads when the list says something else, and never while the form is typed in, a write is under way or the tab is hidden", () => {
    expect(mayReload("a:running", "a:waiting-for-person", idle)).toBe(true);
    expect(mayReload("a:running", "a:running", idle)).toBe(false);
    expect(mayReload("a:running", "a:waiting-for-person", { ...idle, typed: true })).toBe(false);
    expect(mayReload("a:running", "a:waiting-for-person", { ...idle, writing: true })).toBe(false);
    expect(mayReload("a:running", "a:waiting-for-person", { ...idle, hidden: true })).toBe(false);
    expect(mayReload(undefined, "a:running", idle)).toBe(false);
    expect(mayReload("a:running", undefined, idle)).toBe(false);
  });

  it("says no pass when the browser's storage holds no second value, and nothing when it does", () => {
    for (const none of [null, undefined, ""]) expect(lacksPass(none)).toBe(true);
    expect(lacksPass("a-second-value")).toBe(false);
  });

  it("is the one file the host serves, with these functions as they are, asking every few seconds and not while the tab is hidden", async () => {
    const script = await get("/scripts/first-page.js");
    expect(script.body).toBe(FIRST_PAGE_SCRIPT);
    for (const name of ["listSignature", "mayReload", "lacksPass"]) expect(script.body).toContain(`function ${name}(`);
    expect(script.body).toContain('fetch("/host/sessions"');
    expect(script.body).toContain(`setInterval(follow, ${LIST_POLL_MS})`);
    expect(script.body).toContain("if (document.hidden) return;");
    expect(script.body).toContain("location.reload()");
    expect(() => new Function(script.body)).not.toThrow();
  });
});

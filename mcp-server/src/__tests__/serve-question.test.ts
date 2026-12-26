import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

// The machine's check: full, or a trial where a case says so.
let mockTrial = false;
jest.mock("../sandbox/bubblewrap", () => ({
  ...jest.requireActual<typeof import("../sandbox/bubblewrap")>("../sandbox/bubblewrap"),
  checkSandbox: () =>
    mockTrial
      ? { available: false, reason: "bubblewrap is not installed: there is no bwrap on the path", installLine: "sudo apt install bubblewrap" }
      : { available: true, program: "/usr/bin/bwrap", version: "0.9.0", installLine: "sudo apt install bubblewrap" },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { ASK_SENTENCE, FIRST_PAGE_SCRIPT, SESSIONS_STYLE } from "../dashboard/sessions-view";
import { PASS_HEADER, makeHostPass } from "../host/pass";
import { createHostRuns, type HostRuns, type HostRunsContext } from "../host/runs";
import { listSessions, readSent, readSession, updateSession } from "../host/sessions";
import { makeFakeClaude, type FakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";
import { openLink, type PassHeaders } from "./helpers/open-link";

/** Asking a question on the pages: the one box, the address that takes the words, and what a question's page says. */

let root: string;
let hold: string;
let fake: FakeClaude;
let runs: HostRuns | undefined;
let handle: ServeHandle | undefined;
let browser: PassHeaders;

async function serve(extra: Partial<HostRunsContext> = {}, open = true): Promise<HostRuns> {
  await handle?.close();
  runs = createHostRuns({
    install: { rootDir: root, workspaces: [{ name: "main", dir: join(root, "workspaces", "main") }], checkSpending: () => undefined, ...(open ? OUTSIDE_SANDBOX : {}) },
    program: [fake.program],
    environment: { FAKE_HOLD: hold },
    approvalProgram: ["/usr/bin/node", "/engine/index.js"],
    ...extra,
  });
  const pass = makeHostPass();
  handle = await startServer(0, { pass, runs, vendorFolder: join(TEST_ROOT, "vendor") });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
  return runs;
}

beforeEach(async () => {
  mockTrial = false;
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-question-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  root = TEST_ROOT;
  hold = join(TEST_ROOT, "hold");
  mkdirSync(join(root, "workspaces", "main", "projects", "billing"), { recursive: true });
  mkdirSync(hold);
  fake = makeFakeClaude(TEST_ROOT);
});

const release = (): void => readdirSync(hold).filter((file) => file.endsWith(".held")).forEach((file) => writeFileSync(join(hold, file.replace(".held", ".release")), ""));

afterEach(async () => {
  const releasing = setInterval(release, 50);
  await runs?.idle();
  clearInterval(releasing);
  await handle?.close();
  runs = undefined;
  handle = undefined;
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const own = (): Record<string, string> => ({ host: `127.0.0.1:${handle?.port}`, "content-type": "application/json" });

function post(path: string, body: unknown, headers: Record<string, string> = { ...own(), ...browser }): Promise<{ status: number; answer: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port: handle?.port, path, method: "POST", headers }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, answer: JSON.parse(text) as Record<string, unknown> }));
    });
    sent.on("error", reject);
    sent.end(JSON.stringify(body));
  });
}

const page = async (path: string): Promise<string> => (await fetch(`http://127.0.0.1:${handle?.port}${path}`)).text();
const formOf = (body: string): string => body.slice(body.indexOf('<form id="start-form"'), body.indexOf("</form>"));

async function until(condition: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > end) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const heldRuns = (): number => readdirSync(hold).filter((name) => name.endsWith(".held")).length;

async function asked(words = "Which port does the service use?"): Promise<string> {
  const { status, answer } = await post("/api/session-ask", { words });
  expect({ status, answer }).toMatchObject({ status: 200 });
  return (answer.session as { id: string }).id;
}

describe("the one box of the first page", () => {
  it("holds Ask under the text with what it does, and on a wide screen the project and the model before the text", async () => {
    await serve();
    const form = formOf(await page("/"));
    const order = ["<h2>Ask, or start a session</h2>", '<p class="muted for-session">For a session</p>', 'id="start-project"', 'id="start-class"', ">What do you want to know, or have done?</label>", 'id="start-words"', '<button type="button" id="ask-button" disabled>Ask</button>', `<span class="muted">${ASK_SENTENCE}</span>`, 'id="start-refusal"', 'id="start-button"'].map((mark) => form.indexOf(mark));
    expect(order.every((place, index) => place > 0 && (index === 0 || place > order[index - 1]))).toBe(true);
    expect(ASK_SENTENCE).toBe("Ask answers from your files and from what the model knows. It changes nothing and looks nothing up on the web.");
    expect(form).toContain('<button type="submit" id="start-button" disabled>Start</button>');
  });

  it("on a phone puts the heading, the text and Ask above the choices that are a session's alone", () => {
    const phone = SESSIONS_STYLE.slice(SESSIONS_STYLE.indexOf("@media (max-width: 640px)"));
    expect(phone).toContain(".start-form h2 { order: -4; }");
    expect(phone).toContain('.start-form label[for="start-words"], #start-words { order: -3; }');
    expect(phone).toContain(".start-form .ask { order: -2; }");
    expect(phone).toContain(".start-form .needs-script, #start-no-pass, #start-refusal { order: -1; }");
  });

  it("gives way to the card on a trial and where no session could start", async () => {
    mockTrial = true;
    await serve({}, false);
    expect(await page("/")).not.toContain('id="ask-button"');
    mockTrial = false;
    await serve({ notReady: () => ({ missing: "No sign-in.", todo: "Sign in." }) });
    const body = await page("/");
    expect(body).toContain("<h2>No session can start yet</h2>");
    expect(body).not.toContain('id="ask-button"');
  });
});

/** The served script run against a page of just the parts it asks for, with a record of what it sends. */
function scripted(): { words: { value: string }; ask: () => void; start: () => void; off: () => boolean[]; refusal: () => string; sent: { address: string; body: unknown }[]; lose: () => Promise<void>; answer: (status: number, body: unknown) => Promise<void> } {
  const listeners: Record<string, ((event?: unknown) => void)[]> = {};
  const element = (name: string): Record<string, unknown> => ({ hidden: false, disabled: true, textContent: "", value: "", addEventListener: (kind: string, listener: () => void) => void (listeners[`${name}:${kind}`] ??= []).push(listener) });
  const parts: Record<string, Record<string, unknown>> = Object.fromEntries(["start-form", "start-button", "ask-button", "start-refusal", "start-no-pass", "start-class-choice", "start-class", "start-needs-script"].map((id) => [id, element(id)]));
  const words = { value: "" };
  parts["start-class"].value = "standard";
  const project = Object.assign(element("project"), { selectedOptions: [] });
  parts["start-form"].elements = { words, project };
  const sent: { address: string; body: unknown }[] = [];
  let respond: (value: unknown) => void = () => {};
  let drop: (error: Error) => void = () => {};
  runInNewContext(FIRST_PAGE_SCRIPT, {
    document: { hidden: true, getElementById: (id: string) => parts[id], addEventListener: () => {} },
    window: { addEventListener: () => {}, localStorage: { getItem: () => "kept" } },
    location: { assign: () => {}, replace: () => {}, reload: () => {} },
    setInterval: () => 0,
    fetch: (address: string, options: { body: string }) => {
      sent.push({ address, body: JSON.parse(options.body) });
      return new Promise((resolve, reject) => ((respond = resolve), (drop = reject)));
    },
  });
  return {
    words,
    ask: () => listeners["ask-button:click"].forEach((listener) => listener()),
    start: () => listeners["start-form:submit"].forEach((listener) => listener({ preventDefault: () => {} })),
    off: () => [parts["start-button"].disabled as boolean, parts["ask-button"].disabled as boolean],
    refusal: () => parts["start-refusal"].textContent as string,
    sent,
    lose: async () => {
      drop(new Error("the connection ended"));
      await new Promise((resolve) => setImmediate(resolve));
    },
    answer: async (status, body) => {
      respond({ ok: status === 200, status, json: () => Promise.resolve(body) });
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe("the two buttons", () => {
  it.each(["ask", "start"] as const)("say what is wanted first when %s is pressed with no words, and send nothing", (button) => {
    const shown = scripted();
    shown.words.value = "  ";
    shown[button]();
    expect(shown.refusal()).toBe("Say what is wanted first.");
    expect(shown.sent).toEqual([]);
  });

  it("send the words alone when Ask is pressed, both off while it goes, and a refusal in the one place", async () => {
    const shown = scripted();
    expect(shown.off()).toEqual([false, false]);
    shown.words.value = "Which port?";
    shown.ask();
    expect(shown.off()).toEqual([true, true]);
    expect(shown.sent).toEqual([{ address: "/api/session-ask", body: { words: "Which port?" } }]);
    await shown.answer(400, { error: "No sign-in. Sign in." });
    expect(shown.refusal()).toBe("No sign-in. Sign in.");
    expect(shown.off()).toEqual([false, false]);
    shown.start();
    expect(shown.sent.at(-1)).toEqual({ address: "/api/session-start", body: { project: null, words: "Which port?", modelClass: "standard" } });
  });
});

describe("a connection that breaks while the words go", () => {
  it.each(["ask", "start"] as const)("does not say that nothing was started when %s was pressed, since only the answer may be lost", async (button) => {
    const shown = scripted();
    shown.words.value = "Which port?";
    shown[button]();
    await shown.lose();
    expect(shown.refusal()).toBe("The host could not be reached: it may have stopped. What you sent may have started all the same: look at the list before you send it again.");
    expect(shown.words.value).toBe("Which port?");
    expect(shown.off()).toEqual([false, false]);
  });
});

describe("the address that asks", () => {
  it("makes a question of the words, which is followed up and read back over the pages", async () => {
    const made = await serve();
    const id = await asked();
    expect(readSession(root, id)).toMatchObject({ kind: "question", project: null, firstWords: "Which port does the service use?" });
    await until(() => heldRuns() === 1);
    const running = await page(`/sessions/${id}`);
    expect(running).toContain("<h1>Question</h1>");
    expect(running).toContain(`<p class="muted asks">${ASK_SENTENCE} To have something done, <a href="/">start a session</a>.</p>`);
    expect(running).toContain('<label for="message-text">Ask on</label>');
    expect(running).toContain("A question sent while a run goes waits for it to end.");
    expect(running).toContain(">Stop</button>");
    expect(running).not.toContain("data-decision");
    expect(running).toContain('<span class="pill">Question</span>');

    expect((await post("/api/session-send", { session: id, text: "And the host?" })).answer).toMatchObject({ waits: true });
    const waiting = await page(`/sessions/${id}`);
    expect(waiting).toContain("Waiting to be sent");
    expect(waiting).toContain(">Take back</button>");
    release();
    await until(() => heldRuns() === 2);
    release();
    await made.idle();
    const done = await page(`/sessions/${id}`);
    expect(readSent(root, id).map((sent) => sent.text)).toEqual(["Which port does the service use?", "And the host?"]);
    expect(done).toContain("And the host?");
    expect(done).not.toContain("This is a question:");
    expect(done).toContain("A question starts the next run.");
    // Only an answered question says where its page opens.
    expect(done).toContain(`data-session="${id}" data-answered `);
    expect(running).not.toContain("data-answered");
    expect(waiting).not.toContain("data-answered");
    expect((JSON.parse(await page(`/sessions/${id}/items?after=0`)) as { controls: string }).controls).toContain(">Ask on</label>");
    const list = await page("/");
    expect(list).toContain('<span class="pill done">Done</span><span class="pill">Question</span>');
  });

  it("leaves a session's page and list line as they were", async () => {
    await serve();
    const { answer } = await post("/api/session-start", { project: "billing", words: "Fix the totals." });
    const { id } = answer.session as { id: string };
    await until(() => heldRuns() === 1);
    const shown = await page(`/sessions/${id}`);
    expect(shown).toContain("<h1>Session</h1>");
    expect(shown).toContain("A message sent while a run goes waits for it to end.");
    expect(shown).not.toContain("Ask on");
    expect(shown).not.toContain(ASK_SENTENCE);
    expect(await page("/")).not.toContain('<span class="pill">Question</span>');
  });

  it("says where a question waits behind a session, and lets it leave the line", async () => {
    await serve({ atOnce: { count: 1 } });
    await post("/api/session-start", { project: null, words: "Do it." });
    await until(() => heldRuns() === 1);
    const id = await asked();
    const shown = await page(`/sessions/${id}`);
    expect(shown).toContain("Waits for a free place: number 1 in the line.");
    expect(shown).toContain(">Leave the line</button>");
  });

  it("says of an interrupted question that the question ran, and goes on as one", async () => {
    await serve();
    const id = await asked();
    await until(() => heldRuns() === 1);
    release();
    await runs?.idle();
    updateSession(root, id, (record) => ({ ...record, state: "interrupted" }));
    const shown = await page(`/sessions/${id}`);
    expect(shown).toContain("The host stopped while this question ran.");
    expect(shown).toContain("A question goes on first with the words above, then sends yours.");
    expect(shown).toContain(">Go on</button>");
  });

  it.each([
    ["a project", { words: "x", project: null }],
    ["a model", { words: "x", modelClass: "light" }],
    ["a kind", { words: "x", kind: "question" }],
    ["no words", {}],
    ["spaces alone", { words: "  \n " }],
  ])("refuses a body with %s, and makes nothing", async (_name, body) => {
    await serve();
    const { status, answer } = await post("/api/session-ask", body);
    expect({ status, error: answer.error }).toEqual({ status: 400, error: 'The request is not of the form this address takes: send {"words": what you want to know}.' });
    expect(listSessions(root).sessions).toEqual([]);
  });

  it.each([
    ["from another site", () => ({ ...own(), ...browser, origin: "http://elsewhere.example" })],
    ["with the cookie alone", () => ({ ...own(), cookie: browser.cookie })],
    ["with neither value of the pass", () => own()],
  ])("is refused %s", async (_name, headers) => {
    await serve();
    expect(browser[PASS_HEADER]).toEqual(expect.any(String));
    expect((await post("/api/session-ask", { words: "x" }, headers())).status).toBe(403);
    expect(listSessions(root).sessions).toEqual([]);
  });

  it("refuses with the card's reason on a trial and leaves nothing behind", async () => {
    mockTrial = true;
    await serve({}, false);
    const { status, answer } = await post("/api/session-ask", { words: "x" });
    expect(status).toBe(400);
    expect(answer.error).toContain("This install is a trial of Duncan, since this machine cannot build the sandbox");
    expect(listSessions(root).sessions).toEqual([]);
    expect(existsSync(join(root, "assistant", "host", "sessions"))).toBe(false);
    expect(fake.calls()).toEqual([]);
  });

  it("refuses with the sentence of what is missing and leaves nothing behind", async () => {
    await serve({ notReady: () => ({ missing: "No sign-in.", todo: "Sign in." }) });
    expect(await post("/api/session-ask", { words: "x" })).toEqual({ status: 400, answer: { error: "No sign-in. Sign in." } });
    expect(listSessions(root).sessions).toEqual([]);
  });
});

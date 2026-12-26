import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

// The machine's check: full where these tests draw the form, a trial where they say so.
let mockTrial = false;
jest.mock("../sandbox/bubblewrap", () => ({
  ...jest.requireActual<typeof import("../sandbox/bubblewrap")>("../sandbox/bubblewrap"),
  checkSandbox: () =>
    mockTrial
      ? { available: false, reason: "bubblewrap is not installed: there is no bwrap on the path", installLine: "sudo apt install bubblewrap" }
      : { available: true, program: "/usr/bin/bwrap", version: "0.9.0", installLine: "sudo apt install bubblewrap" },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { buildDashboardModel } from "../dashboard/model";
import { renderDashboard, renderPortfolioPage, renderProjectPage } from "../dashboard/templates";
import { renderCardsPage } from "../dashboard/cards-view";
import { firstPageStyleElement } from "../dashboard/sessions-view";
import { sessionPagePolicy } from "../dashboard/session-text";
import { deskFolder } from "../host/desk";
import { PASS_HEADER, PASS_STORAGE, makeHostPass, type HostPass } from "../host/pass";
import { openLink } from "./helpers/open-link";
import { appendEvent, appendSent, createSession, sessionsFolder, updateSession, type HostSessionRecord } from "../host/sessions";
import { drawItem, sessionPageStyleElement } from "../dashboard/session-view";
import { createHostRuns } from "../host/runs";
import { readSession } from "../host/sessions";
import { makeFakeClaude } from "./helpers/fake-claude";

/** The pages of the host's sessions, as the server draws them. */

let handle: ServeHandle;
let vendorFolder: string;
let pass: HostPass;

function writeProject(slug: string): void {
  const dir = join(TEST_ROOT, "domains", "it", "projects", slug);
  mkdirSync(join(dir, "state", "milestones"), { recursive: true });
  writeFileSync(join(dir, "project.md"), `# ${slug}\n\nThe ${slug} project.\n`);
  writeFileSync(join(dir, "state", "meta.yaml"), "version: 1\nlastUpdated: x\nactiveMilestones: []\n");
}

beforeEach(async () => {
  mockTrial = false;
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-session-pages-"));
  vendorFolder = join(TEST_ROOT, "vendor");
  writeProject("alpha");
  writeProject("beta");
  handle = await startServer(0, { pass: (pass = makeHostPass()), vendorFolder });
});

afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<{ status: number; headers: Headers; body: string }> => {
  const answer = await fetch(`http://127.0.0.1:${handle.port}${path}`);
  return { status: answer.status, headers: answer.headers, body: await answer.text() };
};

const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);

/** A session in the state given, changed some minutes ago. */
function session(change: Partial<HostSessionRecord>, minutes: number, project: string | null = "alpha"): HostSessionRecord {
  const { id } = createSession(TEST_ROOT, { project, firstWords: "Fix the totals." });
  return updateSession(TEST_ROOT, id, (record) => ({ ...record, ...change }), minutesAgo(minutes)) as HostSessionRecord;
}

const sessionsPart = (body: string): string => body.slice(body.indexOf("<h1>Sessions</h1>"), body.indexOf("<h2>Opened elsewhere</h2>"));

describe("the sessions on the first page", () => {
  it("are drawn in the index's order, waiting for the person first, then running, then the rest, each with its state in a word", async () => {
    const done = session({ state: "done", lastEnd: { how: "answered", at: "x" }, lastLine: "The totals add up now.", runs: 1, tokens: { input: 1000, output: 200, cacheRead: 30, cacheCreation: 4 }, costUsd: 0.0123 }, 1);
    const running = session({ state: "running", lastLine: "Reading the invoices." }, 30, null);
    const waiting = session({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "truncate -s 5 notes.md" }, at: "x", run: 1 }] }, 60);
    const interrupted = session({ state: "interrupted" }, 120);
    const turn = session({ state: "waiting-turn", place: 2 }, 3);
    const { body } = await get("/");
    const part = sessionsPart(body);
    const order = [waiting, running, done, turn, interrupted].map((record) => part.indexOf(`href="/sessions/${record.id}"`));
    expect(order.every((at, index) => at > 0 && (index === 0 || at > order[index - 1]))).toBe(true);
    expect(part).toContain('<span class="pill ask">Waits for you</span>');
    expect(part).toContain("Asks to use Bash: truncate -s 5 notes.md");
    expect(part).toContain('<span class="pill prog">Running</span>');
    expect(part).toContain("Reading the invoices.");
    expect(part).toContain('<span class="muted">No project</span>');
    expect(part).toContain('<span class="pill pend">Waits its turn</span>');
    expect(part).toContain("Waits for a free place: number 2 in the line.");
    expect(part).toContain('<span class="pill block">Interrupted</span>');
    expect(part).toContain("The host stopped while it ran. Open it to go on.");
    expect(part).toContain('<span class="pill done">Done</span>');
    expect(part).toContain("The totals add up now.");
    expect(part).toContain("1,234 tokens, $0.01 counted");
    expect(part).toContain("2 hours ago");
    expect(part).toContain("1 minute ago");
  });

  it("says why the starter refused a start, in its own words, and asks a question in its words", async () => {
    session({ state: "done", lastEnd: { how: "refused", at: "x", reason: "the spending limit of this month is reached" } }, 1);
    session({ state: "waiting-for-person", held: [{ id: "toolu_2", tool: "AskUserQuestion", input: {}, at: "x", run: 1, questions: [{ question: "Which format?", options: [{ label: "Summary" }] }] }] }, 1);
    const part = sessionsPart((await get("/")).body);
    expect(part).toContain('<span class="pill block">Not started</span>');
    expect(part).toContain("the spending limit of this month is reached");
    expect(part).toContain("Asks: Which format?");
  });

  it("names an entry the index hid in one quiet line, and hides nothing else", async () => {
    const shown = session({ state: "done" }, 1);
    mkdirSync(join(sessionsFolder(TEST_ROOT), "not-a-session"));
    const { body } = await get("/");
    expect(body).toContain(`href="/sessions/${shown.id}"`);
    expect(body).toContain(`<p class="muted">One entry of the index is not shown, since it cannot be read: <span class="text-line">not-a-session</span> (its name is not a session's).</p>`);
  });

  it("shows what a session wrote as text", async () => {
    session({ state: "done", lastLine: '<img src="x" onerror="alert(1)">' }, 1);
    const { body } = await get("/");
    expect(body).toContain("&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;");
    expect(body).not.toContain("<img");
  });

  it("shows a last line as its words: a link as the words of the link, strong words and code without their marks, and no element", async () => {
    session({ state: "done", lastLine: "See [the report](https://example.com/r) for **all** of `npm test` and [odd](javascript:x) <b>no</b>." }, 1);
    const part = sessionsPart((await get("/")).body);
    expect(part).toContain('<span class="text-line">See the report for all of npm test and odd &lt;b&gt;no&lt;/b&gt;.</span>');
    expect(part).not.toMatch(/<a href="https|<strong>|<code>|\*\*|\]\(/);
  });

  it("says so when there is no session at all", async () => {
    const { status, body } = await get("/");
    expect(status).toBe(200);
    expect(body).toContain("No session yet. Start one below.");
    expect(body).not.toContain('class="sessions"');
  });
});

describe("the form that starts a session", () => {
  it("offers no project or each project of the install, the class, asks what is wanted, and needs the page's script", async () => {
    const { body } = await get("/");
    const form = body.slice(body.indexOf('<form id="start-form"'), body.indexOf("</form>"));
    expect(form).toMatch(/<option value="" data-class="standard">No project<\/option><option value="alpha" data-class="standard">alpha<\/option><option value="beta" data-class="standard">beta<\/option>/);
    expect(form).toContain('<option value="light">Light (haiku)</option><option value="standard" selected>Standard (sonnet)</option><option value="frontier">Frontier (opus)</option>');
    expect(form).toContain('<textarea id="start-words" name="words" rows="4" required></textarea>');
    expect(form).toContain('<button type="submit" id="start-button" disabled>Start</button>');
    expect(form).toContain("Starting a session needs the page's script, which has not loaded.");
    expect(form).not.toMatch(/action=|method=|\son[a-z]+=/);
  });

  it("is sent by the host's own script file, and no script is written into the page", async () => {
    const { body } = await get("/");
    expect(body.match(/<script\b[^>]*>/g)).toEqual(['<script src="/scripts/first-page.js">']);
    expect(body).toContain('<script src="/scripts/first-page.js"></script>');
    const script = await get("/scripts/first-page.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    expect(script.body).toContain('send("/api/session-start"');
    expect(script.body).toContain('location.assign("/sessions/"');
    expect(script.body).toContain("body.error");
  });

  it("sends the second value this browser keeps, under the names the pass's module gives, with the form's write", async () => {
    const script = (await get("/scripts/first-page.js")).body;
    expect(script).toContain(`var WRITE_PASS = ${JSON.stringify({ header: PASS_HEADER, storage: PASS_STORAGE })};`);
    expect(script).toContain("window.localStorage.getItem(WRITE_PASS.storage)");
    expect(script).toContain("headers[WRITE_PASS.header] = held");
    expect(script).toContain('fetch(address, { method: "POST", headers: headers,');
    expect(() => new Function(script)).not.toThrow();
  });
});

describe("the line about the pass beside the form", () => {
  it("is in the page's form, hidden until the script decides it, and says what makes the browser able", async () => {
    const { body } = await get("/");
    const form = body.slice(body.indexOf('<form id="start-form"'), body.indexOf("</form>"));
    expect(form).toContain('<p class="muted" id="start-no-pass" hidden>This browser cannot change things here yet. Open the link the host printed in its terminal to make it able.</p>');
    expect(form).not.toContain("—");
  });

  it("is shown by the script when the browser's storage holds no second value, and goes when it does", async () => {
    const script = (await get("/scripts/first-page.js")).body;
    expect(script).toContain("noPass.hidden = !lacksPass(kept())");
    expect(script).toContain("function lacksPass(");
  });
});

describe("the pages the server draws", () => {
  it("hold neither value of the pass, after the link was opened", async () => {
    const browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
    const values = [browser.cookie.split("=")[1], browser[PASS_HEADER]];
    const record = session({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "ls" }, at: minutesAgo(1).toISOString(), run: 1 }] }, 1);
    for (const path of ["/", `/sessions/${record.id}`, `/sessions/${record.id}/items?after=0`, "/alpha.html", "/scripts/first-page.js", "/scripts/session.js"]) {
      const answered = await fetch(`http://127.0.0.1:${handle.port}${path}`, { headers: browser });
      expect(answered.status).toBe(200);
      const body = await answered.text();
      for (const value of values) expect(body).not.toContain(value);
    }
  });
});

describe("the desk sessions", () => {
  it("are listed apart under their own heading, said to be read only", async () => {
    const folder = deskFolder(TEST_ROOT, vendorFolder);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, "desk-1.jsonl");
    writeFileSync(path, `${JSON.stringify({ type: "user", timestamp: new Date().toISOString(), message: { content: "Tidy the <b>notes</b>." } })}\n${JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { content: [{ type: "text", text: "Tidied." }] } })}\n`);
    utimesSync(path, minutesAgo(5), minutesAgo(5));
    const { body } = await get("/");
    const part = body.slice(body.indexOf("<h2>Opened elsewhere</h2>"), body.indexOf("<h1>Portfolio</h1>"));
    expect(part).toContain("They can only be read here.");
    expect(part).toContain('href="/desk/desk-1"');
    expect(part).toContain('<span class="pill">Read only</span>');
    expect(part).toContain("Tidy the &lt;b&gt;notes&lt;/b&gt;.");
    expect(part).toContain("Tidied.");
    expect(part).toContain("5 minutes ago");
    expect(sessionsPart(body)).not.toContain("desk-1");
  });

  it("says when there are none", async () => {
    expect((await get("/")).body).toContain("None in the last seven days.");
  });
});

describe("what stays as it was", () => {
  const generated = /Generated [^<]* · read-only snapshot/;

  it("the projects below, drawn as the portfolio draws them", async () => {
    const { body } = await get("/");
    const portfolio = renderPortfolioPage(await buildDashboardModel());
    const projects = portfolio.slice(portfolio.indexOf("<h1>Portfolio</h1>"), portfolio.indexOf("</div></body>"));
    expect(body.replace(generated, "")).toContain(projects.replace(generated, ""));
    expect(body.indexOf("<h1>Sessions</h1>")).toBeLessThan(body.indexOf("<h1>Portfolio</h1>"));
  });

  it("the static pages the dashboard command writes, with no session, form or script", async () => {
    session({ state: "waiting-for-person" }, 1);
    const pages = renderDashboard(await buildDashboardModel());
    for (const html of Object.values(pages)) {
      expect(html).not.toMatch(/<script|Sessions|start-form|Opened elsewhere/);
    }
  });
});

describe("the policy", () => {
  it("is sent with the first page", async () => {
    const { headers } = await get("/");
    expect(headers.get("content-security-policy")).toBe(sessionPagePolicy(firstPageStyleElement()));
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("allows the page's one style element by its hash", async () => {
    const { body } = await get("/");
    const style = /<style>([\s\S]*)<\/style>/.exec(body)?.[1];
    expect(style).toBe(firstPageStyleElement());
    expect(body).not.toMatch(/\sstyle="/);
  });
});

describe("the mark of a session that waits for the person", () => {
  const MARK = /<p class="card" id="waiting-mark" role="status">.*?<\/p>/;
  const pages = ["/", "/alpha.html", "/cards/alpha/m1"];

  it("is at the top of the first page, a project's page and the cards' page while one waits, leading to it", async () => {
    const waiting = session({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "ls" }, at: minutesAgo(5).toISOString(), run: 1 }] }, 5);
    session({ state: "running" }, 1);
    for (const path of pages) {
      const { body } = await get(path);
      expect(body).toContain(`<div class="wrap"><p class="card" id="waiting-mark" role="status"><b>A session waits for you.</b> <a href="/sessions/${waiting.id}">Open it</a></p>`);
    }
  });

  it("says how many wait when two do, and leads to the one that has waited longest", async () => {
    const older = session({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "ls" }, at: minutesAgo(50).toISOString(), run: 1 }] }, 1);
    session({ state: "waiting-for-person", held: [{ id: "toolu_2", tool: "Bash", input: { command: "pwd" }, at: minutesAgo(10).toISOString(), run: 1 }] }, 2);
    const { body } = await get("/alpha.html");
    expect(MARK.exec(body)?.[0]).toBe(`<p class="card" id="waiting-mark" role="status"><b>2 sessions wait for you.</b> <a href="/sessions/${older.id}">Open the one that has waited longest</a></p>`);
  });

  it("is not there when nothing waits, and each page is the page of today to the character", async () => {
    session({ state: "running" }, 1);
    session({ state: "interrupted" }, 2);
    for (const path of pages) expect((await get(path)).body).not.toMatch(MARK);
    const model = await buildDashboardModel("alpha");
    expect((await get("/alpha.html")).body).toBe(renderProjectPage(model.projects[0]));
    expect((await get("/cards/alpha/m1")).body).toBe(renderCardsPage([], { project: "alpha", milestone: "m1", staleness: {} }));
  });

  it("is never on the static pages, which no host draws", async () => {
    session({ state: "waiting-for-person" }, 1);
    for (const html of Object.values(renderDashboard(await buildDashboardModel()))) expect(html).not.toMatch(MARK);
  });
});

describe("the session's page", () => {
  const at = new Date().toISOString();
  const line = (id: string, value: unknown, run = 1): void => appendEvent(TEST_ROOT, id, { run, at, line: JSON.stringify(value) });
  const use = (stepId: string, name: string, input: Record<string, unknown>): unknown => ({ type: "assistant", message: { content: [{ type: "tool_use", id: stepId, name, input }] } });
  const result = (stepId: string, content: string, isError = false): unknown => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: stepId, content, is_error: isError }] } });
  const conversationOf = (body: string): string => body.slice(body.indexOf('<div class="conversation"'), body.indexOf('<form class="card message"'));

  it("shows at its top the project, the state in a word and the figures as the record has them", async () => {
    const record = session({ state: "done", runs: 2, tokens: { input: 1200, output: 340, cacheRead: 5000, cacheCreation: 60 }, costUsd: 0.4567 }, 3);
    const { status, body } = await get(`/sessions/${record.id}`);
    expect(status).toBe(200);
    const top = body.slice(body.indexOf('<div class="card session-top"'), body.indexOf("</div>", body.indexOf('<div class="card session-top"')));
    expect(top).toContain('<span class="pill done">Done</span>');
    expect(top).toContain('<span class="project">alpha</span>');
    expect(top).toContain("6,600 tokens, $0.46 counted");
    expect(top).toContain("1,200 in, 340 out, 5,000 read from the cache, 60 written to it");
    expect(top).toContain("2 runs.");
  });

  it("shows the host's message under a label of its own, and the person's as sent", async () => {
    const { id } = session({ state: "done", runs: 2 }, 1);
    appendSent(TEST_ROOT, id, { run: 1, at, text: "The person's words." });
    appendSent(TEST_ROOT, id, { run: 2, at, text: "Your last run was interrupted.", by: "host" });
    appendEvent(TEST_ROOT, id, { run: 1, at, host: "x" });
    appendEvent(TEST_ROOT, id, { run: 2, at, host: "y" });
    const { body } = await get(`/sessions/${id}`);
    expect(body).toMatch(/<p class="who muted">Sent<\/p><p class="sent-text"><span class="text-line">The person's words\.<\/span>/);
    expect(body).toMatch(/<p class="who muted">Sent by the host<\/p><p class="sent-text"><span class="text-line">Your last run was interrupted\.<\/span>/);
    const items = (await get(`/sessions/${id}/items?after=0`)).body;
    expect(items).toContain("Sent by the host");
  });

  it("draws each state with its word", async () => {
    const states: [Partial<HostSessionRecord>, string][] = [
      [{ state: "running" }, '<span class="pill prog">Running</span>'],
      [{ state: "waiting-for-person" }, '<span class="pill ask">Waits for you</span>'],
      [{ state: "waiting-turn", place: 1 }, "Waits for a free place: number 1 in the line."],
      [{ state: "waiting-turn", behindName: true }, "Waits its turn: another session of its name is before it."],
      [{ state: "interrupted" }, '<span class="pill block">Interrupted</span>'],
      [{ state: "done", lastEnd: { how: "stopped", at } }, '<span class="pill pend">Stopped</span>'],
    ];
    for (const [change, words] of states) expect((await get(`/sessions/${session(change, 1).id}`)).body).toContain(words);
  });

  it("says of a session whose name is before it why it waits, in the list and on its page", async () => {
    const { id } = session({ state: "waiting-turn", behindName: true }, 1);
    const words = "Waits its turn: another session of its name is before it.";
    expect(sessionsPart((await get("/")).body)).toContain(words);
    expect((await get(`/sessions/${id}`)).body).toContain(`0 runs. ${words}`);
  });

  it("shows the conversation in order: the message sent, what the agent said, each step as a line that opens, and the end of the run quietly", async () => {
    const { id } = session({ state: "done", runs: 1 }, 1);
    appendSent(TEST_ROOT, id, { run: 1, at, text: "Look at the notes." });
    line(id, { type: "assistant", message: { content: [{ type: "text", text: "## Plan\n\n| a | b |\n|---|---|\n| 1 | 2 |" }] } });
    line(id, use("toolu_1", "Read", { file_path: "notes.md" }));
    line(id, result("toolu_1", "# Notes"));
    line(id, use("toolu_2", "Bash", { command: "false" }));
    line(id, result("toolu_2", "exit 1", true));
    line(id, use("toolu_3", "Bash", { command: "sleep 100" }));
    line(id, { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.02, usage: { input_tokens: 10, output_tokens: 5 } });
    const conversation = conversationOf((await get(`/sessions/${id}`)).body);
    const order = ['class="item sent"', 'class="item agent"', 'id="step-toolu_1"', 'id="step-toolu_2"', 'id="step-toolu_3"', 'class="item end muted"'].map((mark) => conversation.indexOf(mark));
    expect(order.every((place, index) => place > 0 && (index === 0 || place > order[index - 1]))).toBe(true);
    expect(conversation).toContain('<p class="sent-text"><span class="text-line">Look at the notes.</span></p>');
    expect(conversation).toContain("<h4>Plan</h4>");
    expect(conversation).toContain('<div class="scroll"><table>');
    expect(conversation).toMatch(/<details class="item step" id="step-toolu_1" data-key="step-toolu_1" data-last="3"><summary><span class="tool">Read<\/span> <span class="text-line">notes.md<\/span><\/summary>/);
    expect(conversation).toContain('<p class="muted part-label">Result</p><pre class="text-box"># Notes</pre>');
    expect(conversation).toMatch(/id="step-toolu_2"[^>]*><summary>.*<span class="pill block">Failed<\/span><\/summary>/);
    expect(conversation).toContain('<p class="muted part-label">Result, failed</p><pre class="text-box">exit 1</pre>');
    expect(conversation).toMatch(/id="step-toolu_3"[^>]*><summary>.*<span class="pill pend">Open<\/span><\/summary>/);
    expect(conversation).not.toMatch(/<details[^>]* open>/);
    expect(conversation).toContain("Run 1 ended: answered. 15 tokens, $0.02 reported so far.");
    expect((await get(`/sessions/${id}`)).body).toContain('data-last="7"');
  });

  it("shows each row of failed calls tried again as one quiet line, in the drawing whole and in the part the page asks for, also after the run", async () => {
    const retry = (attempt: number, status: number | null = null): unknown => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 600, error_status: status, error: "unknown" });
    const { id } = session({ state: "done", runs: 1 }, 1);
    line(id, retry(1));
    line(id, { type: "assistant", message: { content: [{ type: "text", text: "Part of it." }] } });
    line(id, retry(1, 529));
    line(id, retry(2, 529));
    line(id, retry(3, 529));
    line(id, { type: "result", subtype: "success", is_error: false, total_cost_usd: 0.02, usage: { input_tokens: 10, output_tokens: 5 } });
    const conversation = conversationOf((await get(`/sessions/${id}`)).body);
    expect(conversation).toContain('<p class="item host muted" data-key="retry-1" data-last="1"><span class="text-line">A call to the service failed and was tried again once. The command line gave no cause.</span></p>');
    expect(conversation).toContain('<p class="item host muted" data-key="retry-3" data-last="5"><span class="text-line">A call to the service failed and was tried again 3 times (status 529).</span></p>');
    const part = JSON.parse((await get(`/sessions/${id}/items?after=3`)).body) as { items: { key: string; html: string }[] };
    expect(part.items.map((item) => item.key)).toEqual(["retry-3", "end-6"]);
  });

  it("hides a credential in what the line of failed calls says of the fault, as every text of a session", () => {
    const row = { key: "retry-1", kind: "retry" as const, place: 1, last: 1, run: 1, at, attempts: 2, most: 10, status: "refused for sk-made-for-the-test" };
    const drawn = drawItem(row, { hidden: ["sk-made-for-the-test"], held: new Map() });
    expect(drawn).toContain("tried again 2 times (status refused for ");
    expect(drawn).not.toContain("sk-made-for-the-test");
  });

  it("shows a held step open and in full with the buttons to allow and refuse and a field for words, and no way to allow always", async () => {
    const command = `${"x".repeat(3000)} ; echo end-of-the-command`;
    const held = { id: "toolu_1", tool: "Bash", input: { command, description: "A long step" }, at, run: 1 };
    const { id } = session({ state: "waiting-for-person", held: [held] }, 1);
    line(id, use("toolu_1", "Bash", held.input));
    const { body } = await get(`/sessions/${id}`);
    expect(body).toContain('<details class="item step" id="step-toolu_1" data-key="step-toolu_1" data-last="1" open>');
    expect(body).toContain(`<p class="muted part-label">Command</p><pre class="text-box">${command}</pre>`);
    expect(body).toContain("&quot;description&quot;: &quot;A long step&quot;");
    expect(body).toContain(`<form class="answer" data-answer="step" data-session="${id}" data-step="toolu_1">`);
    expect(body).toContain("Allow this as it is shown, or refuse it.");
    expect(body.replace(/<[^>]*>/g, "")).not.toContain("toolu_1");
    expect(body).toContain('<button type="button" data-decision="refuse" disabled>Refuse</button><button type="button" class="primary" data-decision="allow" disabled>Allow</button>');
    expect(body).toContain('<label for="words-toolu_1">Words for the agent, with a refusal</label>');
    expect(body).not.toMatch(/always/i);
    expect(body).toContain("The buttons on this page need its script, which has not loaded.");
  });

  it("shows a held request no step made, whole, with its buttons", async () => {
    const { id } = session({ state: "waiting-for-person", held: [{ id: "toolu_9", tool: "Bash", input: { command: "rm -rf build" }, at, run: 1 }] }, 1);
    const { body } = await get(`/sessions/${id}`);
    expect(body).toContain('<div class="card held" id="step-toolu_9">');
    expect(body).toContain('<pre class="text-box">rm -rf build</pre>');
    expect(body).toContain('data-step="toolu_9"');
  });

  it("shows a change to a file as what is taken out and what is put in", async () => {
    const edit = { id: "toolu_1", tool: "Edit", input: { file_path: "/w/a.ts", old_string: "const a = 1;", new_string: "const a = 2;" }, at, run: 1 };
    const { id } = session({ state: "waiting-for-person", held: [edit] }, 1);
    line(id, use("toolu_1", "Edit", edit.input));
    line(id, use("toolu_2", "Write", { file_path: "/w/b.md", content: "# B" }));
    const { body } = await get(`/sessions/${id}`);
    expect(body).toContain('<div class="part"><p class="muted part-label">File</p><pre class="text-box">/w/a.ts</pre></div>');
    expect(body).toContain('<div class="part taken-out"><p class="muted part-label">Taken out</p><pre class="text-box">const a = 1;</pre></div>');
    expect(body).toContain('<div class="part put-in"><p class="muted part-label">Put in</p><pre class="text-box">const a = 2;</pre></div>');
    expect(body).toContain('<div class="part put-in"><p class="muted part-label">Put in, the whole file</p><pre class="text-box"># B</pre></div>');
  });

  it("shows a question with its choices as buttons with their descriptions, several where it takes several, own words, and two answered together", async () => {
    const questions = [
      { question: "Which format?", header: "Format", options: [{ label: "Summary", description: "A short one" }, { label: "Full" }] },
      { question: "Which sections?", options: [{ label: "Introduction" }, { label: "Conclusion" }], multiSelect: true },
    ];
    const held = { id: "toolu_q", tool: "AskUserQuestion", input: { questions }, at, run: 1, questions };
    const { id } = session({ state: "waiting-for-person", held: [held] }, 1);
    line(id, use("toolu_q", "AskUserQuestion", held.input));
    const { body } = await get(`/sessions/${id}`);
    expect(body).toContain(`<form class="answer" data-answer="question" data-session="${id}" data-step="toolu_q">`);
    expect(body).toContain("The questions are answered together.");
    expect(body).toContain('<fieldset class="question" data-question="Which format?">');
    expect(body).toContain('<input type="radio" name="q0-toolu_q" value="Summary"><span><b><span class="text-line">Summary</span></b><br><span class="muted"><span class="text-line">A short one</span></span></span>');
    expect(body).toContain('<input type="checkbox" name="q1-toolu_q" value="Introduction">');
    expect(body).toContain("Pick one or more.");
    expect(body).toContain('<input type="text" id="q0-toolu_q-own" name="q0-toolu_q-own">');
    expect(body).toContain('data-decision="answer" disabled>Answer</button>');
    expect(body).toContain('<summary><span class="tool">AskUserQuestion</span> <span class="text-line">Which format? Which sections?</span>');
  });

  it("lists the messages that wait, each with a way to take it back, and the box and the stop while a run goes", async () => {
    const { id } = session({ state: "running", waiting: [{ id: "m1", text: "Then the tests.", at }] }, 1);
    const { body } = await get(`/sessions/${id}`);
    expect(body).toContain("<h2>Waiting to be sent</h2>");
    expect(body).toContain('<p class="sent-text"><span class="text-line">Then the tests.</span></p><div class="actions"><button type="button" data-take-back="m1" disabled>Take back</button>');
    expect(body).toContain('<textarea id="message-text" name="text" rows="3"></textarea>');
    expect(body).toContain('<button type="button" data-stop disabled>Stop</button>');
  });

  it("has no stop for a session that is done", async () => {
    expect((await get(`/sessions/${session({ state: "done" }, 1).id}`)).body).not.toContain("data-stop");
  });

  it("offers an interrupted session the button that goes on, saying beforehand the words the host will send", async () => {
    const { id } = session({ state: "interrupted", runs: 1 }, 1);
    line(id, use("toolu_1", "Bash", { command: "make build" }));
    const { body } = await get(`/sessions/${id}`);
    expect(body).toContain("Going on sends the agent these words:");
    expect(body).toContain("The step that was open then was Bash: make build. It had begun");
    expect(body).toContain('<button type="button" class="primary" data-go-on disabled>Go on</button>');
  });

  it("shows what a session wrote as text", async () => {
    const { id } = session({ state: "done", runs: 1 }, 1);
    line(id, { type: "assistant", message: { content: [{ type: "text", text: "<script>alert(1)</script>" }] } });
    line(id, use("toolu_1", "Read", { file_path: '<img src="x" onerror="alert(1)">' }));
    line(id, result("toolu_1", "<form><input></form>"));
    const { body } = await get(`/sessions/${id}`);
    expect(body.match(/<script\b[^>]*>/g)).toEqual(['<script src="/scripts/session.js">']);
    expect(body).not.toMatch(/<img|<form>|onerror="/);
  });

  it("answers a session that is not there as not found", async () => {
    for (const path of [`/sessions/${"0".repeat(32)}`, "/sessions/nope", "/sessions/..%2f..%2fetc"]) {
      const { status, body } = await get(path);
      expect([status, body]).toEqual([404, "Session not found"]);
    }
  });

  it("is sent with the policy, its style allowed by its hash, and carries the mark of a waiting session", async () => {
    const waiting = session({ state: "waiting-for-person", held: [{ id: "toolu_1", tool: "Bash", input: { command: "ls" }, at, run: 1 }] }, 1);
    const { headers, body } = await get(`/sessions/${waiting.id}`);
    expect(headers.get("content-security-policy")).toBe(sessionPagePolicy(sessionPageStyleElement()));
    expect(/<style>([\s\S]*)<\/style>/.exec(body)?.[1]).toBe(sessionPageStyleElement());
    expect(body).not.toMatch(/\sstyle="|\son[a-z]+="/);
    expect(body).toContain(`<div class="wrap"><p class="card" id="waiting-mark" role="status"><b>This session waits for you.</b> <a href="#step-toolu_1">Go to it</a></p>`);
    expect(body).toContain('id="step-toolu_1"');
  });

  it("says beside its own mark when others wait too, and on the page of one that does not wait, only that they do", async () => {
    const held = (id: string): object => ({ state: "waiting-for-person", held: [{ id, tool: "Bash", input: { command: "ls" }, at, run: 1 }] });
    const here = session(held("toolu_1"), 1);
    const other = session(held("toolu_2"), 3);
    const quiet = session({ state: "done" }, 1);
    const mark = `<b>This session waits for you.</b> <a href="#step-toolu_1">Go to it</a> <a href="/sessions/${other.id}">Another one waits too</a>`;
    expect((await get(`/sessions/${here.id}`)).body).toContain(mark);
    expect((JSON.parse((await get(`/sessions/${here.id}/items?after=0`)).body) as { mark: string }).mark).toContain(mark);
    expect((await get(`/sessions/${quiet.id}`)).body).toContain("<b>2 sessions wait for you.</b>");
  });
});

describe("the first page on a trial", () => {
  const SENTENCE =
    "This install is a trial of Duncan, since this machine cannot build the sandbox: bubblewrap is not installed: there is no bwrap on the path. The workflow works here; what Duncan starts by itself, a model session, does not. The install becomes full once bubblewrap is installed. Install bubblewrap with: sudo apt install bubblewrap";

  it("shows one card in place of the form: a trial, why, and what makes it full, in the look of the other cards", async () => {
    mockTrial = true;
    session({ state: "done", lastEnd: { how: "answered", at: "x" }, lastLine: "The totals add up now.", runs: 1 }, 1);
    const { body } = await get("/");
    expect(body).not.toContain('<form id="start-form"');
    const card = body.slice(body.indexOf("<h2>This install is a trial</h2>") - '<div class="card">\n      '.length, body.indexOf("<h2>Opened elsewhere</h2>"));
    expect(card).toContain('<div class="card">\n      <h2>This install is a trial</h2>');
    expect(card).toContain("<p>It cannot start sessions, since this machine cannot build the sandbox: bubblewrap is not installed: there is no bwrap on the path.</p>");
    expect(card).toContain('<p class="muted">The install becomes full once bubblewrap is installed. Install bubblewrap with: sudo apt install bubblewrap</p>');
    expect(card).not.toMatch(/\sstyle="|<script/);
    expect(body).toContain("The totals add up now.");
    expect(body).toContain("<h2>Opened elsewhere</h2>");
    expect(/<style>([\s\S]*)<\/style>/.exec(body)?.[1]).toBe(firstPageStyleElement());
  });

  it("says no session yet without asking to start one, and a full install still draws the form", async () => {
    mockTrial = true;
    expect((await get("/")).body).toContain('<p class="muted">No session yet.</p>');
    mockTrial = false;
    const { body } = await get("/");
    expect(body).toContain("No session yet. Start one below.");
    expect(body).toContain('<form id="start-form"');
    expect(body).not.toContain("This install is a trial");
  });

  it("refuses a start sent to the address anyway with the starter's sentence, and starts nothing", async () => {
    mockTrial = true;
    await handle.close();
    const fake = makeFakeClaude(TEST_ROOT);
    const runs = createHostRuns({ install: { rootDir: TEST_ROOT, workspaces: [], checkSpending: () => undefined }, program: [fake.program] });
    handle = await startServer(0, { pass: (pass = makeHostPass()), runs, vendorFolder });
    const browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
    const answer = await fetch(`http://127.0.0.1:${handle.port}/api/session-start`, { method: "POST", headers: { ...browser, "content-type": "application/json" }, body: JSON.stringify({ project: null, words: "Hello." }) });
    const { session: started } = (await answer.json()) as { session: HostSessionRecord };
    await runs.idle();
    expect(readSession(TEST_ROOT, started.id)?.lastEnd).toEqual({ how: "refused", at: expect.any(String) as string, reason: SENTENCE });
    expect(fake.calls()).toEqual([]);
  });
});

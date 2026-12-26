import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, engineDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { answerScroll, isJustShown, SESSION_SCRIPT } from "../dashboard/session-script";
import { drawItem, SESSION_STYLE } from "../dashboard/session-view";
import { renderFirstPage, type FirstPageView } from "../dashboard/sessions-view";
import { startServer } from "../dashboard/server";
import type { StepItem } from "../host/reading";
import { createSession, type HeldStep, type HostSessionRecord } from "../host/sessions";

/** The pages as a phone shows them, and a page that was away. */

const record = (id: string, state: HostSessionRecord["state"], words: string): HostSessionRecord =>
  ({ id, state, project: null, firstWords: words, startedAt: "2026-03-01T10:00:00.000Z", changedAt: "2026-03-01T10:00:00.000Z", runs: 1, tokens: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 }, costUsd: 0, waiting: [] }) as unknown as HostSessionRecord;

const view = (sessions: HostSessionRecord[]): FirstPageView => ({
  model: { generatedAt: "now", totals: { projects: 0, activeMilestones: 0, completedMilestones: 0, openTasks: 0 }, projects: [] },
  sessions: { sessions, hidden: [] },
  desk: [],
  projects: [],
  classes: { noProject: { modelClass: "standard", fixed: false }, projects: {} },
  hidden: [],
  now: new Date("2026-03-01T11:00:00.000Z"),
});

describe("the first page", () => {
  it("opens on what waits, then the box, then the other sessions", () => {
    const html = renderFirstPage(view([record("a", "idle" as never, "finished work"), record("b", "waiting-for-person", "asking work")]));
    const at = (text: string): number => html.indexOf(text);
    expect(at("asking work")).toBeGreaterThan(0);
    expect(at("asking work")).toBeLessThan(at('id="start-words"'));
    expect(at('id="start-words"')).toBeLessThan(at("finished work"));
    expect(html.match(/asking work/g)).toHaveLength(1);
  });

  it("has the box of both asking and starting after what waits", () => {
    const html = renderFirstPage(view([record("b", "waiting-for-person", "asking work")]));
    expect(html.indexOf("asking work")).toBeLessThan(html.indexOf('id="ask-button"'));
    expect(html.indexOf('id="start-words"')).toBeLessThan(html.indexOf('id="ask-button"'));
  });

  it("begins with the box when nothing waits", () => {
    const html = renderFirstPage(view([record("a", "idle" as never, "finished work")]));
    expect(html.indexOf('id="start-words"')).toBeLessThan(html.indexOf("finished work"));
    expect(html).not.toContain("Waits for you</h2>");
  });
});

describe("a step that waits", () => {
  const draw = (tool: string, input: Record<string, unknown>): string => {
    const item = { kind: "step", key: "step-t", last: 1, id: "t", tool, input, what: "x" } as unknown as StepItem;
    const held = { id: "t", tool, input, at: "2026-03-01T10:00:00.000Z" } as unknown as HeldStep;
    return drawItem(item, { hidden: [], held: new Map([["t", held]]) }, "s");
  };
  const outsideTheRequest = (html: string): string => html.replace(/<details class="request">[\s\S]*?<\/details>/, "");

  it("says what it wants with its two buttons, the raw request closed and there in full", () => {
    const html = draw("Write", { file_path: "notes/shopping.md", content: "the whole of the new file" });
    expect(outsideTheRequest(html)).toContain("Wants to write a file");
    expect(outsideTheRequest(html)).toContain("notes/shopping.md");
    expect(outsideTheRequest(html)).not.toContain("the whole of the new file");
    expect(outsideTheRequest(html)).toContain('data-decision="allow"');
    expect(html).toMatch(/<details class="request"><summary>[^<]+<\/summary>[\s\S]*the whole of the new file/);
  });

  it("shows a long command whole beside the buttons, never cut", () => {
    const command = `echo ${"a".repeat(400)} && remove-the-last-part`;
    expect(outsideTheRequest(draw("Bash", { command }))).toContain("remove-the-last-part");
  });

  it("shows no single field of another tool as if it were all of it", () => {
    expect(outsideTheRequest(draw("mcp__files__move", { path: "notes.md", to: "somewhere-else" }))).toContain("somewhere-else");
  });

  it("says so when a command asks for more than to be run", () => {
    expect(outsideTheRequest(draw("Bash", { command: "ls", dangerouslyDisableSandbox: true }))).toContain("asks for more");
    expect(outsideTheRequest(draw("Bash", { command: "ls", description: "List" }))).not.toContain("asks for more");
  });

  it("shows what another tool is given whole too, however long", () => {
    expect(outsideTheRequest(draw("WebThing", { words: "b".repeat(400), then: "the part that matters" }))).toContain("the part that matters");
  });
});

describe("the buttons of a step beside the box", () => {
  // Heights as measured on a phone's page: a view of 664 pixels, of which the box leaves 570.
  it.each([
    ["a step that fits is shown from its start", 120, { top: 560, bottom: 604 }, 570, 120],
    ["a step whose buttons the box would cut moves on until they are whole", 120, { top: 680, bottom: 724 }, 570, 162],
    ["a step much longer than the view is read from its start", 120, { top: 1400, bottom: 1444 }, 570, 120],
    ["buttons that end where the box begins are whole", 0, { top: 526, bottom: 570 }, 570, 0],
  ])("%s", (_case, stepTop, buttons, free, moved) => {
    expect(answerScroll(stepTop, buttons, free)).toBe(moved);
  });

  it("takes no tap for a moment on a step that came while the page was open, since a finger may have been on its way to what stood there", () => {
    expect(isJustShown(10_000, 10_000)).toBe(true);
    expect(isJustShown(10_000, 11_100)).toBe(true);
    expect(isJustShown(10_000, 11_200)).toBe(false);
    // What the page was opened with came long ago.
    expect(isJustShown(0, Date.now())).toBe(false);
  });

  it("tells on a phone, while something waits, that the box is not the answer to it", () => {
    const phone = SESSION_STYLE.slice(SESSION_STYLE.indexOf("@media (max-width: 640px)"));
    const wide = SESSION_STYLE.slice(0, SESSION_STYLE.indexOf("@media (max-width: 640px)"));
    expect(wide).toContain(".not-the-answer { display: none; }");
    expect(phone).toContain(".wrap:has(form.answer) .message .not-the-answer { display: inline; }");
  });

  it("makes the box small on a phone while something waits, whether it is written in or not", () => {
    const phone = SESSION_STYLE.slice(SESSION_STYLE.indexOf("@media (max-width: 640px)"));
    expect(phone).toContain(".wrap:has(form.answer) .message textarea { height: auto; min-height: 44px;");
    expect(phone).not.toMatch(/form\.answer\)[^{]*:focus/);
  });
});

/** The session's script run over a page of stand-ins, to see what it does when the page was away. */
interface Stands {
  /** What the page asked for answers with. */
  part?: unknown;
  /** Where the page is read, in a view of 600 pixels on a page of 2000. */
  scrollY?: number;
  /** Whether the line that says whose host it is stands on the page. */
  named?: boolean;
  /** The buttons of a step that the part brings. */
  buttons?: { disabled: boolean }[];
  /** What the conversation element says of itself, how wide the view is, and the answers that stand in it. */
  answered?: boolean;
  wide?: boolean;
  answers?: number;
}

function runPage(answers: { status: number }, stands: Stands = {}) {
  const scrolled: number[] = [];
  const opened: string[] = [];
  const agents = Array.from({ length: stands.answers ?? 0 }, (_, index) => ({ scrollIntoView: (how: { block: string }) => opened.push(`answer ${index + 1} at its ${how.block}`) }));
  const put: string[] = [];
  const windowListeners: Record<string, () => void> = {};
  const documentListeners: Record<string, () => void> = {};
  const streams: { address: string; closed: boolean; readyState: number; on: Record<string, () => void> }[] = [];
  const fetched: string[] = [];
  const gone: string[] = [];
  const intervals: { run: () => void; ms: number }[] = [];
  let clock = 1_000_000;
  let steady = 5_000;
  const later: (() => void)[] = [];
  const element = (attributes: Record<string, string> = {}): Record<string, unknown> => ({
    getAttribute: (name: string) => attributes[name] ?? null,
    setAttribute: () => {},
    replaceWith: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    hidden: false,
    innerHTML: "",
  });
  const elements: Record<string, unknown> = { conversation: element({ "data-session": "abc", "data-last": "7", ...(stands.answered === true ? { "data-answered": "" } : {}) }), "needs-script": element(), "work-sign": element(), "work-news": element(), "session-news": element() };
  const box = (top: number): { getBoundingClientRect: () => { top: number; bottom: number } } => ({ getBoundingClientRect: () => ({ top, bottom: top + 44 }) });
  const buttons = (stands.buttons ?? []).map((button) =>
    Object.assign(button, { hasAttribute: (name: string) => name === "data-decision", closest: () => ({ getAttribute: () => "step-1" }) }),
  );
  const disabled = (selector: string): unknown[] => (selector === "button[disabled]" ? buttons.filter((button) => button.disabled) : selector === ".item.agent" ? agents : []);
  const step = { ...box(300), closest: () => null, querySelector: () => box(400) };
  const holding = (where: string) => ({ prepend: (made: unknown) => put.push(`${where}: ${String(made)}`), after: (made: unknown) => put.push(`${where}: ${String(made)}`) });
  const document = {
    hidden: false,
    title: "Session",
    getElementById: (id: string) => elements[id] ?? null,
    querySelector: (selector: string) =>
      selector === "form.answer" ? (stands.part === undefined ? null : step) : selector === ".host-person" ? (stands.named === true ? holding("under the name") : null) : selector === ".wrap" ? holding("first on the page") : null,
    querySelectorAll: disabled,
    addEventListener: (kind: string, listener: () => void) => void (documentListeners[kind] = listener),
    createElement: () => {
      const holder = { content: "", set innerHTML(html: string) { holder.content = html; } };
      return holder;
    },
    body: { scrollHeight: 2000 },
  };
  class EventSource {
    closed = false;
    readyState = 0;
    on: Record<string, () => void> = {};
    constructor(public address: string) {
      streams.push(this);
    }
    addEventListener(kind: string, listener: () => void): void {
      this.on[kind] = listener;
    }
    close(): void {
      this.closed = true;
      this.readyState = 2;
    }
  }
  (elements.conversation as { querySelectorAll: typeof disabled }).querySelectorAll = disabled;
  runInNewContext(SESSION_SCRIPT, {
    document,
    window: {
      addEventListener: (kind: string, listener: () => void) => void (windowListeners[kind] = listener),
      location: { replace: (to: string) => gone.push(to) },
      localStorage: { getItem: () => null },
      innerHeight: 600,
      scrollY: stands.scrollY ?? 0,
      scrollBy: (move: { top: number }) => scrolled.push(move.top),
      getComputedStyle: () => ({ position: "static" }),
      matchMedia: (query: string) => ({ matches: query === "(max-width: 640px)" && stands.wide !== true }),
    },
    EventSource,
    Date: class extends Date {
      static now(): number {
        return clock;
      }
    },
    performance: { now: () => steady },
    fetch: async (address: string) => {
      fetched.push(address);
      return { status: answers.status, ok: answers.status === 200, json: async () => stands.part ?? null };
    },
    setInterval: (run: () => void, ms: number) => intervals.push({ run, ms }),
    setTimeout: (run: () => void) => later.push(run),
  });
  return {
    streams,
    scrolled,
    opened,
    put,
    fetched,
    gone,
    document,
    wake: () => documentListeners.visibilitychange(),
    online: () => windowListeners.online(),
    /** The device's clock is set, while the steady one goes on. */
    setClock: (by: number) => void (clock += by),
    /** Time goes by on both clocks, and what waited for a moment is run. */
    wait: (ms: number) => {
      clock += ms;
      steady += ms;
      for (const run of later.splice(0)) run();
    },
    pass: (ms: number) => {
      clock += ms;
      steady += ms;
      for (const timer of intervals) timer.run();
    },
  };
}
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const WAITS = { last: 8, state: "waiting-for-person", items: [], "session-top": "", "work-sign": "", "held-apart": "", controls: "", mark: "<p>A session waits.</p>" };

describe("what the host's answer does to the page followed", () => {
  /** The page asks for its part, and the answer is put in. */
  async function answered(stands: Stands): Promise<ReturnType<typeof runPage>> {
    const page = runPage({ status: 200 }, stands);
    page.streams[0].on.open();
    await settled();
    await settled();
    return page;
  }

  it("moves to a step that comes to wait for a person who reads at the end, and not for one who reads higher up", async () => {
    expect((await answered({ part: WAITS, scrollY: 1400 })).scrolled).toEqual([300]);
    expect((await answered({ part: WAITS, scrollY: 200 })).scrolled).toEqual([]);
  });

  it("puts the mark of a session that waits under the line that says whose host it is, and first where there is none", async () => {
    expect((await answered({ part: WAITS, named: true, scrollY: 200 })).put).toEqual(["under the name: <p>A session waits.</p>"]);
    expect((await answered({ part: WAITS, scrollY: 200 })).put).toEqual(["first on the page: <p>A session waits.</p>"]);
  });
});

describe("the buttons of a step that came to the open page", () => {
  it("are on after their moment, though the device's clock was set back meanwhile", async () => {
    const buttons = [{ disabled: false }];
    const page = runPage({ status: 200 }, { part: WAITS, buttons, scrollY: 200 });
    // As the part brings them: off.
    buttons[0].disabled = true;
    page.streams[0].on.open();
    await settled();
    await settled();
    expect(buttons[0].disabled).toBe(true);
    page.setClock(-600_000);
    page.wait(2_000);
    expect(buttons[0].disabled).toBe(false);
  });

  it("are on at once where the page was opened with them, however lately", () => {
    const buttons = [{ disabled: true }];
    runPage({ status: 200 }, { buttons });
    expect(buttons[0].disabled).toBe(false);
  });
});

describe("where a page opens", () => {
  it("is at the start of the last answer for a question that is answered, on a phone", () => {
    expect(runPage({ status: 200 }, { answered: true, answers: 2 }).opened).toEqual(["answer 2 at its start"]);
  });

  it.each([
    ["on a wide view", { answered: true, wide: true, answers: 1 }],
    ["for a page that does not say it is answered, as a session's and a running question's", { answers: 1 }],
    ["where no answer stands", { answered: true }],
  ])("is left as it is %s", (_case, stands) => {
    expect(runPage({ status: 200 }, stands).opened).toEqual([]);
  });
});

describe("a page that was away", () => {
  it.each(["wake", "online"] as const)("takes up from its place on %s, with one stream only", (event) => {
    const page = runPage({ status: 200 });
    page[event]();
    expect(page.streams.map((stream) => [stream.address, stream.closed])).toEqual([
      ["/host/sessions/abc/stream?after=7", true],
      ["/host/sessions/abc/stream?after=7", false],
    ]);
    page.streams[1].on.open();
    expect(page.fetched).toEqual(["/sessions/abc/items?after=7"]);
  });

  it("does so too when the stream was cut without a word, and not while the host still speaks", () => {
    const page = runPage({ status: 200 });
    page.pass(20_000);
    page.streams[0].on.ping();
    page.pass(30_000);
    expect(page.streams).toHaveLength(1);
    page.pass(20_000);
    expect(page.streams).toHaveLength(2);
  });

  it("goes to the page for a code when its device was taken off, and does not try for ever", async () => {
    const page = runPage({ status: 401 });
    page.streams[0].readyState = 2;
    page.streams[0].on.error();
    await settled();
    expect(page.gone).toEqual(["/"]);
    page.pass(60_000);
    expect(page.streams).toHaveLength(1);
  });
});

describe("the stream", () => {
  it("speaks now and then while nothing happens, so silence means it was cut", async () => {
    TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-phone-"));
    const project = join(TEST_ROOT, "domains", "it", "projects", "alpha");
    mkdirSync(join(project, "state"), { recursive: true });
    writeFileSync(join(project, "project.md"), "# alpha\n");
    const session = createSession(TEST_ROOT, { project: "alpha", firstWords: "words" }).id;
    const handle = await startServer(0, { pingMs: 50 });
    try {
      const heard = await new Promise<string>((resolve) => {
        let text = "";
        const sent = get(`http://127.0.0.1:${handle.port}/host/sessions/${session}/stream?after=0`, (response) => {
          response.on("data", (chunk: Buffer) => (text += chunk.toString()));
          setTimeout(() => {
            sent.destroy();
            resolve(text);
          }, 250);
        });
      });
      expect(heard.match(/event: ping\ndata: \{\}\n\n/g)?.length).toBeGreaterThanOrEqual(2);
    } finally {
      await handle.close();
      await rm(TEST_ROOT, { recursive: true, force: true });
    }
  });
});

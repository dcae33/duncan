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

import { SESSION_SCRIPT } from "../dashboard/session-script";
import { drawItem } from "../dashboard/session-view";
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

/** The session's script run over a page of stand-ins, to see what it does when the page was away. */
function runPage(answers: { status: number }) {
  const windowListeners: Record<string, () => void> = {};
  const documentListeners: Record<string, () => void> = {};
  const streams: { address: string; closed: boolean; readyState: number; on: Record<string, () => void> }[] = [];
  const fetched: string[] = [];
  const gone: string[] = [];
  const intervals: { run: () => void; ms: number }[] = [];
  let clock = 1_000_000;
  const element = (attributes: Record<string, string> = {}): Record<string, unknown> => ({
    getAttribute: (name: string) => attributes[name] ?? null,
    setAttribute: () => {},
    querySelectorAll: () => [],
    querySelector: () => null,
    hidden: false,
    innerHTML: "",
  });
  const elements: Record<string, unknown> = { conversation: element({ "data-session": "abc", "data-last": "7" }), "needs-script": element(), "work-sign": element() };
  const document = {
    hidden: false,
    title: "Session",
    getElementById: (id: string) => elements[id] ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (kind: string, listener: () => void) => void (documentListeners[kind] = listener),
    createElement: () => ({ content: {} }),
    body: { scrollHeight: 0 },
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
  runInNewContext(SESSION_SCRIPT, {
    document,
    window: {
      addEventListener: (kind: string, listener: () => void) => void (windowListeners[kind] = listener),
      location: { replace: (to: string) => gone.push(to) },
      localStorage: { getItem: () => null },
    },
    EventSource,
    Date: class extends Date {
      static now(): number {
        return clock;
      }
    },
    fetch: async (address: string) => {
      fetched.push(address);
      return { status: answers.status, ok: answers.status === 200, json: async () => null };
    },
    setInterval: (run: () => void, ms: number) => intervals.push({ run, ms }),
    setTimeout: () => 0,
  });
  return {
    streams,
    fetched,
    gone,
    document,
    wake: () => documentListeners.visibilitychange(),
    online: () => windowListeners.online(),
    pass: (ms: number) => {
      clock += ms;
      for (const timer of intervals) timer.run();
    },
  };
}
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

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

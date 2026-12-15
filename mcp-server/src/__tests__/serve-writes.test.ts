import { existsSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return {
      rootDir: TEST_ROOT,
      domain: "it",
      projectsDir: join(TEST_ROOT, "domains", "it", "projects"),
      codebasesDir: join(TEST_ROOT, "codebases"),
    };
  },
}));

import { request } from "node:http";
import { startServer, type ServeHandle } from "../dashboard/server";
import { LINK_OPENED_ALREADY, NOT_THE_PERSONS_BROWSER, PASS_HEADER, PASS_SCRIPT, PASS_SCRIPT_PATH, makeHostPass, type HostPass } from "../host/pass";
import { openLink, type PassHeaders } from "./helpers/open-link";

function projDir(slug: string): string {
  return join(TEST_ROOT, "domains", "it", "projects", slug);
}

async function seedProject(): Promise<void> {
  const dir = projDir("demo");
  await mkdir(join(dir, "state", "milestones"), { recursive: true });
  await mkdir(join(dir, "plans"), { recursive: true });
  await writeFile(join(dir, "project.md"), "# demo\n\nA project.\n", "utf-8");
  await writeFile(
    join(dir, "plans", "20260101-m1.md"),
    "# m1\n\n## Spec\nspecs/x.md\n\n- task: P1.1\n  name: a\n  files: [x]\n  owner: lead\n  parallel: false\n  blockedBy: []\n  implements: [FR-001]\n  action: do\n  verify: npm test\n  done: ok\n",
    "utf-8",
  );
  await writeFile(join(dir, "state", "meta.yaml"), "version: 2\nlastUpdated: x\nactiveMilestones: []\n", "utf-8");
}

let handle: ServeHandle;
/** The browser the person opened the link in: every write asks for its pass. */
let pass: HostPass;
let browser: PassHeaders;
const post = (command: string, body: unknown) =>
  fetch(`http://127.0.0.1:${handle.port}/api/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...browser },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-writes-"));
  await seedProject();
  handle = await startServer(0, { pass: (pass = makeHostPass()) });
  browser = await openLink(pass.link(`http://127.0.0.1:${handle.port}`));
});
afterEach(async () => {
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

describe("validated-write endpoints", () => {
  it("claims a task through the same core as the CLI and writes state", async () => {
    const res = await post("claim-task", { project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ taskId: "P1.1", status: "in_progress" });

    const state = await readFile(join(projDir("demo"), "state", "milestones", "m1.yaml"), "utf-8");
    expect(state).toContain("in_progress");
  });

  it("updates status through the endpoint", async () => {
    await post("claim-task", { project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" });
    const res = await post("update-status", { project: "demo", milestone: "m1", taskId: "P1.1", status: "done" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ taskId: "P1.1", status: "done" });
  });

  it("returns the command-layer error (400) on invalid input", async () => {
    const res = await post("update-status", { project: "demo", milestone: "m1", taskId: "P1.1", status: "wat", plan: "20260101-m1.md" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Invalid status/);
  });

  it("400s a missing-fields claim with the command error", async () => {
    const res = await post("claim-task", { project: "demo" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Missing required/);
  });

  it("404s an unknown write command", async () => {
    const res = await post("delete-everything", {});
    expect(res.status).toBe(404);
  });

  it("405s a GET on a write endpoint", async () => {
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/claim-task`);
    expect(res.status).toBe(405);
  });
});

describe("every write asks for the pass", () => {
  let guarded: ServeHandle;
  let pass: HostPass;
  let browser: PassHeaders;

  beforeEach(async () => {
    pass = makeHostPass();
    guarded = await startServer(0, { pass });
    browser = await openLink(pass.link(`http://127.0.0.1:${guarded.port}`));
  });
  afterEach(async () => {
    await guarded.close();
  });

  /** A POST with the headers given, through node:http, which lets a test name another host as a page could. */
  function send(path: string, headers: Record<string, string>, body = "{}"): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const sent = request({ host: "127.0.0.1", port: guarded.port, path, method: "POST", headers }, (response) => {
        let text = "";
        response.on("data", (chunk: Buffer) => (text += chunk.toString()));
        response.on("end", () => resolve({ status: response.statusCode ?? 0, text }));
      });
      sent.on("error", reject);
      sent.end(body);
    });
  }
  const own = (): Record<string, string> => ({ host: `127.0.0.1:${guarded.port}`, "content-type": "application/json" });
  const errorOf = (text: string): string => (JSON.parse(text) as { error: string }).error;

  const WRITES: [string, unknown][] = [
    ["claim-task", { project: "demo", milestone: "m1", taskId: "P1.1", plan: "20260101-m1.md" }],
    ["update-status", { project: "demo", milestone: "m1", taskId: "P1.1", status: "in_progress", plan: "20260101-m1.md" }],
    ["complete", { project: "demo", milestone: "no-such-milestone" }],
    ["answer-card", { project: "demo", milestone: "m1", cardId: "C9", answer: "x" }],
  ];

  it.each(WRITES)("%s with the pass reaches the command", async (command, body) => {
    const answered = await send(`/api/${command}`, { ...own(), ...browser }, JSON.stringify(body));
    expect(answered.status).not.toBe(403);
    if (answered.status !== 200) expect(errorOf(answered.text)).not.toBe(NOT_THE_PERSONS_BROWSER);
  });

  it.each(WRITES)("%s without the pass is refused with the pass's sentence, and changes nothing", async (command, body) => {
    const refused = await send(`/api/${command}`, own(), JSON.stringify(body));
    expect(refused.status).toBe(403);
    expect(errorOf(refused.text)).toBe(NOT_THE_PERSONS_BROWSER);
    expect(existsSync(join(projDir("demo"), "state", "milestones", "m1.yaml"))).toBe(false);
  });

  it.each(WRITES)("%s with the cookie alone, as another server of the machine is sent it, or with the header alone, is refused with the pass's sentence, and changes nothing", async (command, body) => {
    const alone: Record<string, string>[] = [{ cookie: browser.cookie }, { [PASS_HEADER]: browser[PASS_HEADER] }];
    for (const held of alone) {
      const refused = await send(`/api/${command}`, { ...own(), ...held }, JSON.stringify(body));
      expect(refused.status).toBe(403);
      expect(errorOf(refused.text)).toBe(NOT_THE_PERSONS_BROWSER);
    }
    expect(existsSync(join(projDir("demo"), "state", "milestones", "m1.yaml"))).toBe(false);
  });

  it.each(WRITES)("%s from another site's page is refused for that first, with or without the pass", async (command, body) => {
    for (const headers of [{ ...own(), origin: "https://evil.example.com" }, { ...own(), origin: "https://evil.example.com", ...browser }, { ...own(), "sec-fetch-site": "cross-site" }]) {
      const refused = await send(`/api/${command}`, headers, JSON.stringify(body));
      expect(refused.status).toBe(403);
      expect(errorOf(refused.text)).toBe("a page of another site may not change anything here");
    }
  });

  it.each(WRITES)("%s under another host's name is refused for that first", async (command, body) => {
    for (const headers of [{ ...own(), host: "evil.example.com" }, { ...own(), host: "evil.example.com", ...browser }]) {
      const refused = await send(`/api/${command}`, headers, JSON.stringify(body));
      expect(refused).toEqual({ status: 403, text: "This server answers only to this machine's own name" });
    }
  });

  it.each(WRITES)("%s as a plain form is refused for that first", async (command) => {
    for (const headers of [{ ...own(), "content-type": "application/x-www-form-urlencoded" }, { ...own(), "content-type": "text/plain", ...browser }]) {
      const refused = await send(`/api/${command}`, headers, "project=demo");
      expect(refused.status).toBe(403);
      expect(errorOf(refused.text)).toBe("send JSON, as application/json");
    }
  });

  it("answers a read without the pass as before", async () => {
    for (const path of ["/", "/demo.html"]) expect((await fetch(`http://127.0.0.1:${guarded.port}${path}`)).status).toBe(200);
  });

  it("serves the pass's link, which sets the cookie and hands the second value the writes ask for, once", async () => {
    expect(browser.cookie).toMatch(/^duncan-host-pass=[A-Za-z0-9_-]{43}$/);
    expect(browser[PASS_HEADER]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const refused = await fetch(`http://127.0.0.1:${guarded.port}/open?secret=wrong`, { redirect: "manual" });
    expect([refused.status, await refused.text()]).toEqual([403, NOT_THE_PERSONS_BROWSER]);
    const again = await fetch(pass.link(`http://127.0.0.1:${guarded.port}`), { redirect: "manual" });
    expect([again.status, await again.text(), again.headers.get("set-cookie")]).toEqual([403, LINK_OPENED_ALREADY, null]);
  });

  it("serves the link's script, which the link's page runs, without the pass", async () => {
    const script = await fetch(`http://127.0.0.1:${guarded.port}${PASS_SCRIPT_PATH}`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await script.text()).toBe(PASS_SCRIPT);
  });
});

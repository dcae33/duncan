import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let TEST_ROOT: string;
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: TEST_ROOT, domain: "it", projectsDir: join(TEST_ROOT, "domains", "it", "projects"), codebasesDir: join(TEST_ROOT, "codebases") };
  },
}));

import { startServer, type ServeHandle } from "../dashboard/server";
import { renderSessionPage } from "../dashboard/session-view";
import { makeHostPass } from "../host/pass";
import { createHostRuns, type HostRuns } from "../host/runs";
import { appendEvent, createSession, readSession, updateSession, type HostSessionRecord } from "../host/sessions";
import { reportedModelOf } from "../host/work-sign";
import { makeFakeClaude } from "./helpers/fake-claude";
import { OUTSIDE_SANDBOX } from "./helpers/open-sessions";

/** The top of a session's page: the class the session was started with, and the model the command line reported. */

let handle: ServeHandle;
let runs: HostRuns | undefined;

beforeEach(async () => {
  TEST_ROOT = await mkdtemp(join(tmpdir(), "serve-session-model-"));
  mkdirSync(join(TEST_ROOT, "domains", "it", "projects"), { recursive: true });
  runs = undefined;
  handle = await startServer(0, { vendorFolder: join(TEST_ROOT, "vendor") });
});

afterEach(async () => {
  await runs?.idle();
  await handle.close();
  await rm(TEST_ROOT, { recursive: true, force: true });
});

const get = async (path: string): Promise<string> => (await fetch(`http://127.0.0.1:${handle.port}${path}`)).text();

/** A session of the class given, with no class for a session from before, at the run and in the state given. */
function session(modelClass: HostSessionRecord["modelClass"], change: Partial<HostSessionRecord> = {}): string {
  const { id } = createSession(TEST_ROOT, { project: null, firstWords: "Find the port.", ...(modelClass === undefined ? {} : { modelClass }) });
  updateSession(TEST_ROOT, id, (record) => ({ ...record, state: "done", runs: 1, ...change }));
  return id;
}

const ready = (id: string, run: number, model: string): void => appendEvent(TEST_ROOT, id, { run, at: new Date().toISOString(), line: JSON.stringify({ type: "system", subtype: "init", model, session_id: "c1" }) });
const hook = (id: string, run: number): void => appendEvent(TEST_ROOT, id, { run, at: new Date().toISOString(), line: JSON.stringify({ type: "system", subtype: "hook_started" }) });

const topOf = (page: string): string => page.slice(page.indexOf('<div class="card session-top"'), page.indexOf("</div>", page.indexOf('<div class="card session-top"')));
const partTop = async (id: string): Promise<string> => (JSON.parse(await get(`/sessions/${id}/items?after=0`)) as { "session-top": string })["session-top"];

describe("the top of a session's page", () => {
  it("says the class and the model the run reported, beside the project, in the drawing and in the part the page asks for", async () => {
    const id = session("standard");
    ready(id, 1, "claude-sonnet-4-5");
    const top = topOf(await get(`/sessions/${id}`));
    expect(top).toContain('<p class="line-head"><span class="pill done">Done</span><span class="project"><span class="muted">No project</span></span><span class="muted">Class: standard. Model reported: <span class="text-line">claude-sonnet-4-5</span>.</span></p>');
    expect(await partTop(id)).toContain("Class: standard. Model reported: <span class=\"text-line\">claude-sonnet-4-5</span>.");
  });

  it("says that no model is reported yet while the first run has not said it is ready", async () => {
    const id = session("frontier", { state: "running" });
    hook(id, 1);
    expect(topOf(await get(`/sessions/${id}`))).toContain('<span class="muted">Class: frontier. No model reported yet.</span>');
  });

  it("says that no class was chosen for a session from before, with the model reported", async () => {
    const id = session(undefined);
    ready(id, 1, "opus");
    expect(topOf(await get(`/sessions/${id}`))).toContain('<span class="muted">No class was chosen. Model reported: <span class="text-line">opus</span>.</span>');
    const none = session(undefined);
    expect(topOf(await get(`/sessions/${none}`))).toContain('<span class="muted">No class was chosen. No model reported yet.</span>');
  });

  it("keeps the model of the earlier run while a later run starts and has not reported, and takes the later one's once it has", async () => {
    const id = session("light", { state: "running", runs: 2 });
    ready(id, 1, "haiku-earlier");
    hook(id, 2);
    expect(await partTop(id)).toContain("Model reported: <span class=\"text-line\">haiku-earlier</span>.");
    ready(id, 2, "haiku-later");
    expect(await partTop(id)).toContain("Model reported: <span class=\"text-line\">haiku-later</span>.");
  });

  const BROKEN_SHAPES: [string, Record<string, unknown>][] = [
    ["an address of null", { address: null }],
    ["a name header that is none", { nameHeader: "a header" }],
  ];

  it.each(BROKEN_SHAPES)("hides the credential of a setting broken in its shape: %s", async (_name, broken) => {
    const folder = await mkdtemp(join(tmpdir(), "serve-session-credential-"));
    const credentialFile = join(folder, "credential");
    writeFileSync(credentialFile, "invented-value-of-no-known-form\n", { mode: 0o600 });
    writeFileSync(join(TEST_ROOT, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile, ...broken } }));
    const id = session("standard");
    appendEvent(TEST_ROOT, id, { run: 1, at: new Date().toISOString(), line: JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Say invented-value-of-no-known-form." }] } }) });
    const page = await get(`/sessions/${id}`);
    await rm(folder, { recursive: true, force: true });
    expect(page).toContain("Say ");
    expect(page).not.toContain("invented-value-of-no-known-form");
  });

  it("hides a credential in the name, as every text of a session", () => {
    const { id } = createSession(TEST_ROOT, { project: null, firstWords: "x", modelClass: "standard" });
    const record = readSession(TEST_ROOT, id) as HostSessionRecord;
    const page = renderSessionPage({ record, reading: { items: [], last: 0 }, model: "model-sk-secret-1234", hidden: ["sk-secret-1234"], now: new Date() });
    expect(page).not.toContain("sk-secret-1234");
    expect(topOf(page)).toContain("Class: standard. Model reported: ");
  });
});

describe("the model reported, read from the events", () => {
  it("is the model of the latest ready line that names one, and none before any", () => {
    const placed = (run: number, value: unknown, place: number) => ({ place, event: { run, at: "x", line: JSON.stringify(value) } });
    expect(reportedModelOf([])).toBeUndefined();
    expect(reportedModelOf([placed(1, { type: "system", subtype: "init" }, 1)])).toBeUndefined();
    expect(reportedModelOf([placed(1, { type: "system", subtype: "init", model: "a" }, 1), placed(2, { type: "system", subtype: "init", model: "b" }, 2), placed(2, { type: "assistant" }, 3)])).toBe("b");
    expect(reportedModelOf([placed(1, { type: "system", subtype: "init", model: "a" }, 1), { place: 2, event: { run: 2, at: "x", line: "not json" } }])).toBe("a");
  });
});

describe("a session the host runs with the stand-in program", () => {
  it("shows at its top the class it was started with and the model its run reported", async () => {
    await handle.close();
    const fake = makeFakeClaude(TEST_ROOT);
    runs = createHostRuns({ install: { rootDir: TEST_ROOT, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX }, program: [fake.program] });
    handle = await startServer(0, { pass: makeHostPass(), runs });
    const answer = runs.start({ project: null, words: "Hello.", modelClass: "light" });
    if (!("session" in answer)) throw new Error(answer.refused);
    await runs.idle();
    expect(topOf(await get(`/sessions/${answer.session.id}`))).toContain('<span class="muted">Class: light. Model reported: <span class="text-line">haiku</span>.</span>');
  });
});

import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { delimiter, join } from "node:path";
import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";
import { openLink, type PassHeaders } from "./helpers/open-link";

let ROOT = "";
jest.mock("../config.js", () => ({
  get config() {
    return { rootDir: ROOT, domain: "it", projectsDir: join(ROOT, "workspaces", "main", "projects"), codebasesDir: join(ROOT, "codebases") };
  },
}));

import { endHost, startHost, type HostStart } from "../host/instance";
import { writeOf } from "../dashboard/session-script";

/**
 * The pages of the host's sessions on the installed CLI: a host started as serve starts it, in an install
 * made for the test, and everything done through the console's own pages and addresses as a browser
 * would, with the pass taken by opening the link the host prints. Every run goes through the one place
 * sessions start, inside the sandbox, against the stand-in for the model service, with the approval tool
 * of Duncan's own MCP server. It runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set, and
 * calls no model. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen is written there as
 * host-pages-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-pages-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
let apartFolder: string;
let credentialFile: string;
let host: Extract<HostStart, { started: true }> | undefined;
let browser: PassHeaders = { cookie: "" };
let vendorBefore: string | undefined;
const seen: Record<string, unknown> = {};

jest.mock("../models/key-keeper", () => {
  const actual = jest.requireActual<typeof keyKeeper>("../models/key-keeper");
  const startKeyKeeper = jest.fn((service: keyKeeper.KeptService, place?: keyKeeper.KeeperPlace) => {
    if (service.address !== standIn.address) throw new Error("the vendor's address was not replaced by the stand-in's");
    return actual.startKeyKeeper(service, place);
  });
  return { ...actual, startKeyKeeper };
});

function installedCli(): string {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    try {
      return realpathSync(join(folder, CLAUDE_PROGRAM));
    } catch {
      // Not in this folder.
    }
  }
  throw new Error("the Claude CLI is not installed");
}

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI, as the approvals' check writes it. */
function writeGuard(): void {
  const guard = join(binDir, CLAUDE_PROGRAM);
  const demand = (condition: string, what: string): string => `${condition} || { echo "not started: ${what}" >&2; exit ${GUARD_FAILED}; }`;
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      "settings=",
      `for argument in "$@"; do case "$argument" in */duncan-session-*/settings.json) settings="$argument" ;; esac; done`,
      demand(`[ -f "$settings" ]`, "the session has no settings of its own"),
      demand(`printf %s "$ANTHROPIC_BASE_URL" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$'`, "the address is not this machine's"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      demand(`[ ! -e "${configDir}/.credentials.json" ]`, "there is a sign-in in the CLI's folder"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      demand(`! env | grep -qF '${SECRET}' && ! grep -qF '${SECRET}' "$settings"`, "the credential is within reach"),
      demand(`[ -n "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "the session has no pass, or something beside it"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

function environment(): NodeJS.ProcessEnv {
  const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|MCP_|(https?|all)_proxy$)/i.test(name));
  return {
    ...Object.fromEntries(inherited.map((name) => [name, undefined])),
    PATH: process.env.PATH,
    HOME: homeDir,
    CLAUDE_CONFIG_DIR: configDir,
    AI_HEAVY_JOBS_DIR: heavyDir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
    HTTPS_PROXY: NO_PROXY_THERE,
    https_proxy: NO_PROXY_THERE,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };
}

/** The packages the built command needs, copied in place of the link to the checkout's folder, which the sandbox does not show. */
function copyRuntimePackages(engineFolder: string): void {
  const source = join(mcpRoot, "node_modules");
  const target = join(engineFolder, "mcp-server", "node_modules");
  rmSync(target, { force: true });
  mkdirSync(target, { recursive: true });
  const queue = Object.keys((JSON.parse(readFileSync(join(mcpRoot, "package.json"), "utf-8")) as { dependencies: Record<string, string> }).dependencies);
  const copied = new Set<string>();
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (copied.has(name) || !existsSync(join(source, name))) continue;
    copied.add(name);
    cpSync(join(source, name), join(target, name), { recursive: true });
    const { dependencies = {} } = JSON.parse(readFileSync(join(source, name, "package.json"), "utf-8")) as { dependencies?: Record<string, string> };
    queue.push(...Object.keys(dependencies));
  }
}

const DONE: StandInReply = { text: "## Done\n\n| File | State |\n|---|---|\n| allowed.txt | made |\n\n```\ntruncate -s 5\n```", tokens: TOKENS };

/** How many results of tools the conversation of a request holds. */
const resultsIn = (body: Record<string, unknown>): number =>
  ((body.messages ?? []) as { content?: unknown }[]).flatMap((message) => (Array.isArray(message.content) ? (message.content as { type?: string }[]) : [])).filter((block) => block.type === "tool_result").length;

const bash = (command: string): StandInReply => ({ tool: "Bash", input: { command, description: "A step" }, tokens: TOKENS });
const scratch = (name: string): string => join(fixture.root, ".ai", "scratch", name);

/** A host of the install, started as serve starts it, with the CLI behind the guard and the stand-in for the service. */
async function startTheHost(): Promise<Extract<HostStart, { started: true }>> {
  const started = await startHost(fixture.root, 0, {
    runs: {
      program: [join(binDir, CLAUDE_PROGRAM)],
      environment: environment(),
      approvalProgram: [process.execPath, join(fixture.engineDir, "mcp-server", "dist", "index.js")],
      install: { workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }], checkSpending: () => undefined, vendorAddress: standIn.address },
    },
  });
  if (!started.started) throw new Error(started.sentence);
  return started;
}

const base = (): string => String(host?.record.address);

async function page(path: string): Promise<{ status: number; body: string }> {
  const answer = await fetch(`${base()}${path}`);
  return { status: answer.status, body: await answer.text() };
}

/** A write as the page's script sends it from the console's own page, with the pass the link gave this browser. */
function write(address: string, body: unknown): Promise<{ status: number; answer: Record<string, unknown> }> {
  const { host: name, port } = new URL(base());
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, path: address, method: "POST", headers: { host: name, "content-type": "application/json", ...browser } }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, answer: JSON.parse(text) as Record<string, unknown> }));
    });
    sent.on("error", reject);
    sent.end(JSON.stringify(body));
  });
}

async function until<T>(read: () => Promise<T>, condition: (value: T) => boolean, timeoutMs: number, what: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (condition(value)) return value;
    if (Date.now() > deadline) throw new Error(`waited ${timeoutMs} ms for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

interface SessionRecord {
  state: string;
  held?: { id: string; tool: string; input: Record<string, unknown>; questions?: { question: string }[] }[];
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number };
  costUsd: number;
}

const recordOf = async (id: string): Promise<SessionRecord> => JSON.parse((await page(`/host/sessions/${id}`)).body) as SessionRecord;
const conversationOf = (body: string): string => body.slice(body.indexOf('<div class="conversation"'), body.indexOf('<div id="controls">'));
const withRoot = (text: string): string => text.replaceAll(fixture.root, "<root>").replaceAll(SECRET, "<the credential>");

(isAsked && machineCheck.available ? describe : describe.skip)(`the pages of the host's sessions on the installed CLI${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("host-pages-real-cli-");
    ROOT = fixture.root;
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    fixture.run("gen-init-files");
    apartFolder = mkdtempSync("/var/tmp/duncan-host-pages-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((name) => join(fixture.base, name));
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, heavyDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    mkdirSync(join(fixture.root, ".ai", "scratch"), { recursive: true });
    // The desk sessions are looked for in an empty folder of the test's own, never in this machine's home.
    vendorBefore = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = join(fixture.base, "desk-vendor");
  });

  afterEach(async () => {
    if (host !== undefined) await endHost(fixture.root, host);
    host = undefined;
    if (vendorBefore === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = vendorBefore;
    await standIn?.close();
    await fixture.cleanup();
    rmSync(apartFolder, { recursive: true, force: true });
  });

  afterAll(() => {
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "host-pages-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it("starts a session from the first page's form, shows a step in full and a question with their buttons, takes the answers the buttons send, and shows the whole session once after the end and after the host started again", async () => {
    const mark = scratch("allowed.txt");
    const questions = [
      { question: "Which format should the notes have?", header: "Format", options: [{ label: "Summary", description: "A short overview" }, { label: "Detailed", description: "The whole of it" }], multiSelect: false },
      { question: "Which sections should they hold?", header: "Sections", options: [{ label: "Introduction", description: "Why" }, { label: "Conclusion", description: "What came of it" }], multiSelect: true },
    ];
    standIn = await startModelStandIn({
      credential: SECRET,
      // By how far the conversation has come, so a request the CLI makes on the side takes no turn of it.
      replies: [(_first, body) => [bash(`truncate -s 5 ${mark}`), { tool: "AskUserQuestion", input: { questions }, tokens: TOKENS }, DONE][Math.min(2, resultsIn(body))]],
    });
    writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
    writeGuard();
    host = await startTheHost();

    // The pass, as a browser takes it: the link the host printed, opened once.
    browser = await openLink(host.link);

    const first = await page("/");
    expect(first.body).toContain('<form id="start-form"');
    const started = await write("/api/session-start", { project: null, words: "Take the steps." });
    expect(started.status).toBe(200);
    const id = String((started.answer.session as { id: string }).id);
    expect((await page("/")).body).toContain(`href="/sessions/${id}"`);

    // The step waits: its page shows it in full with its buttons.
    const waiting = await until(() => recordOf(id), (record) => record.held?.length === 1, 90_000, "the step to be held");
    const step = String(waiting.held?.[0].id);
    const asked = await until(() => page(`/sessions/${id}`), (answer) => answer.body.includes(`data-step="${step}"`), 10_000, "the page to show the step");
    expect(asked.body).toContain(`<pre class="text-box">truncate -s 5 ${mark}</pre>`);
    expect(asked.body).toContain(`id="step-${step}" data-key="step-${step}"`);
    expect(asked.body).toMatch(new RegExp(`id="step-${step}"[^>]* open>`));
    expect(asked.body).toContain('data-decision="allow"');
    expect(asked.body).toContain("Waits for you");
    const drawnAt = Number(/id="conversation" data-session="[0-9a-f]+" data-last="(\d+)"/.exec(asked.body)?.[1]);

    const allow = writeOf("step", id, { step, decision: "allow" });
    expect((await write(String(allow?.address), allow?.body)).status).toBe(200);
    const taken = await until(() => page(`/sessions/${id}`), (answer) => answer.body.includes("The person allowed Bash"), 30_000, "the step to be taken");
    expect(taken.body).not.toMatch(new RegExp(`data-step="${step}"`));
    await until(async () => existsSync(mark), (made) => made, 30_000, "the allowed step to make its file");

    // The question waits: each choice a button, answered together.
    const questioned = await until(() => recordOf(id), (record) => record.held?.length === 1 && record.held[0].questions !== undefined, 90_000, "the question to be held").catch(async (error: unknown) => {
      seen.failed = { record: withRoot(JSON.stringify(await recordOf(id))), events: withRoot(JSON.stringify(JSON.parse((await page(`/host/sessions/${id}/events?after=0`)).body))).slice(0, 20000), requests: standIn.received.map((received) => `${received.path} ${received.model ?? ""}`) };
      throw error;
    });
    const question = String(questioned.held?.[0].id);
    const questionPage = await page(`/sessions/${id}`);
    expect(questionPage.body).toContain(`data-answer="question" data-session="${id}" data-step="${question}"`);
    expect(questionPage.body).toContain('<input type="checkbox" name="q1-');
    const answer = writeOf("question", id, { step: question, decision: "answer", picked: [{ question: questions[0].question, choices: ["Summary"], words: "" }, { question: questions[1].question, choices: ["Introduction", "Conclusion"], words: "" }] });
    expect((await write(String(answer?.address), answer?.body)).status).toBe(200);

    const done = await until(() => recordOf(id), (record) => record.state === "done", 90_000, "the run to end");

    // The drawing from a place on gives what came since, and nothing before.
    const since = JSON.parse((await page(`/sessions/${id}/items?after=${drawnAt}`)).body) as { last: number; items: { key: string; html: string }[] };
    expect(since.last).toBeGreaterThan(drawnAt);
    expect(since.items.map((item) => item.key)).toContain(`step-${step}`);
    expect(since.items.map((item) => item.key)).toContain(`step-${question}`);
    expect(since.items.every((item) => Number(/data-last="(\d+)"/.exec(item.html)?.[1]) > drawnAt)).toBe(true);

    // After the end, the whole session once, with its figures.
    const whole = (await page(`/sessions/${id}`)).body;
    const conversation = conversationOf(whole);
    for (const key of [`step-${step}`, `step-${question}`]) expect(conversation.split(`id="${key}"`).length).toBe(2);
    expect(conversation.split('class="item sent"').length).toBe(2);
    expect(conversation).toContain("Take the steps.");
    expect(conversation).toContain("<h4>Done</h4>");
    expect(conversation).toContain('<div class="scroll"><table>');
    expect(conversation).toContain('<pre class="code"><code>truncate -s 5</code></pre>');
    expect(conversation).toContain("The person answered:");
    const tokens = done.tokens.input + done.tokens.output + done.tokens.cacheRead + done.tokens.cacheCreation;
    expect(whole).toContain(`${tokens.toLocaleString("en-US")} tokens, $${done.costUsd >= 0.01 || done.costUsd === 0 ? done.costUsd.toFixed(2) : done.costUsd.toFixed(4)} counted`);
    expect(whole).not.toContain(SECRET);

    // A host ended and started again shows the same.
    await endHost(fixture.root, host);
    host = await startTheHost();
    const again = (await page(`/sessions/${id}`)).body;
    expect(conversationOf(again)).toBe(conversation);

    seen["a session through the pages"] = {
      record: JSON.parse(withRoot(JSON.stringify(done))) as unknown,
      drawnAt,
      since: { last: since.last, keys: since.items.map((item) => item.key) },
      conversation: withRoot(conversation).slice(0, 6000),
    };
  });
});

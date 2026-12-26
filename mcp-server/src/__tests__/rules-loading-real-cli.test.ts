import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CLAUDE_PROGRAM, claudeAdapter } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { STUB_SERVER, STUB_TOOL, STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * What the installed CLI carries to the model of two things a rule can ride on: a file that the root's
 * init file imports, and the text a hook gives beside a step or a prompt without stopping it. Each run
 * goes through the one place sessions start, inside the sandbox, against the stand-in for the model
 * service, whose requests are read for what arrived, where and how much of it. It runs only when asked
 * for by hand, with DUNCAN_REAL_CLI_CHECK set, under the guard of models-real-cli.test.ts, and calls no
 * model. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen is written there as
 * rules-loading-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-loading-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const SUBAGENT_TASK = "SUBAGENT-TASK of the loading check";
const IMPORTED_SIZES = [3_000, 30_000, 120_000];
const SAID_LENGTHS = [1_000, 9_000, 10_000, 10_001, 12_000, 40_000, 100_000];
const NOTE = "Keep the billing notes in the orders folder and say so. ";

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
let hookDir: string;
let apartFolder: string;
let workDir: string;
let credentialFile: string;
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

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI. */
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

/**
 * The hook of the check: it writes down what it was given and, without deciding anything, gives a text
 * of the length and in the way say.json names, marked at both ends with the event, the tool and whether
 * a subagent took the step.
 */
const HOOK_PROGRAM = String.raw`
const fs = require("fs");
const path = require("path");
const folder = process.argv[2];
let input = "";
try { input = fs.readFileSync(0, "utf8"); } catch {}
const data = JSON.parse(input || "{}");
fs.appendFileSync(path.join(folder, "hook-inputs.jsonl"), JSON.stringify({ event: data.hook_event_name, tool: data.tool_name, agent: data.agent_id }) + "\n");
const say = JSON.parse(fs.readFileSync(path.join(folder, "say.json"), "utf8"));
const label = data.hook_event_name + ":" + (data.tool_name || "prompt") + (data.agent_id ? ":subagent" : "");
const start = "SAID-START " + label + " ";
const end = " SAID-END " + label;
const note = ${JSON.stringify(NOTE)};
let filler = note.repeat(Math.ceil(say.length / note.length));
filler = filler.slice(0, Math.max(0, say.length - start.length - end.length));
const text = start + filler + end;
if (say.way === "context") process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: data.hook_event_name, additionalContext: text } }));
else if (say.way === "system") process.stdout.write(JSON.stringify({ systemMessage: text }));
else process.stdout.write(text);
`;

type Line = Record<string, unknown>;
const linesOf = (stdout: string): Line[] =>
  stdout.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Line];
    } catch {
      return [];
    }
  });

/** Every text of a request with where it stands: the system prompt, a message's text, a result of a tool. */
function textsOf(body: Line): { where: string; text: string }[] {
  const texts: { where: string; text: string }[] = [];
  const system = body.system;
  if (typeof system === "string") texts.push({ where: "system", text: system });
  if (Array.isArray(system)) for (const block of system as Line[]) texts.push({ where: "system", text: String(block.text ?? "") });
  for (const message of (body.messages as Line[] | undefined) ?? []) {
    const role = String(message.role);
    if (typeof message.content === "string") {
      texts.push({ where: `${role} text`, text: message.content });
      continue;
    }
    for (const block of (message.content as Line[] | undefined) ?? []) {
      if (block.type === "text") texts.push({ where: `${role} text`, text: String(block.text ?? "") });
      if (block.type === "tool_result") {
        const content = block.content;
        if (typeof content === "string") texts.push({ where: "tool result", text: content });
        else for (const part of (content as Line[] | undefined) ?? []) texts.push({ where: "tool result", text: String(part.text ?? "") });
      }
    }
  }
  return texts;
}

interface Arrival {
  /** The request, counted from one, among those of the conversation looked at. */
  request: number;
  where: string;
  /** From the opening mark to the closing one, or to the end of the text that holds the opening one. */
  characters: number;
  whole: boolean;
  /** What the host put in the place of the rest, when it did not send it whole. */
  ending?: string;
}

/** Where a marked text first arrives among the requests, and how much of it. */
function arrivalOf(bodies: Line[], start: string, end: string): Arrival | undefined {
  for (const [index, body] of bodies.entries()) {
    for (const { where, text } of textsOf(body)) {
      const at = text.indexOf(start);
      if (at < 0) continue;
      const closing = text.indexOf(end, at);
      return { request: index + 1, where, characters: closing < 0 ? text.length - at : closing + end.length - at, whole: closing >= 0, ...(closing < 0 ? { ending: text.slice(-400) } : {}) };
    }
  }
  return undefined;
}

const firstUserTextOf = (body: Line): string => {
  const content = (body.messages as Line[] | undefined)?.find((message) => message.role === "user")?.content;
  return typeof content === "string" ? content : Array.isArray(content) ? (content as Line[]).map((block) => String(block.text ?? "")).join("\n") : "";
};
const toolResultsIn = (body: Line): number => (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
const isSubagents = (body: Line): boolean => firstUserTextOf(body).includes(SUBAGENT_TASK);
/** The requests of the conversation itself: a request the CLI makes on the side has no tools. */
const conversationOf = (bodies: Line[], subagent: boolean): Line[] => bodies.filter((body) => Array.isArray(body.tools) && (body.tools as unknown[]).length > 0 && isSubagents(body) === subagent);

const said = (text: string): StandInReply => ({ text, tokens: TOKENS });

interface RunRequest {
  prompt: string;
  replies: (StandInReply | StandInReplyOf)[];
  cwd: string;
  /** A session of the console's host, as the console starts it, continuing the conversation named. */
  host?: { conversation?: string };
  hooks?: Record<string, unknown>;
  allow?: string[];
  /** Every source of settings the CLI reads by default, as a person's own session has them. */
  everySource?: boolean;
}

interface Run {
  result: SessionResult;
  bodies: Line[];
  conversation?: string;
}

async function run(request: RunRequest): Promise<Run> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies: request.replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
  writeGuard();
  writeFileSync(join(hookDir, "hook.cjs"), HOOK_PROGRAM);
  const settingsPath = join(fixture.base, "session.settings.json");
  const tools =
    request.host === undefined
      ? undefined
      : claudeAdapter.hostRun({ message: request.prompt, ...(request.host.conversation === undefined ? {} : { conversation: request.host.conversation }), approvals: { name: STUB_SERVER, tool: STUB_TOOL, entry: stub.serverEntry(), quietLimitMs: 60_000 } });
  const permissions = { defaultMode: "default", allow: request.allow ?? [] };
  writeFileSync(settingsPath, JSON.stringify(tools === undefined ? { permissions, ...(request.hooks === undefined ? {} : { hooks: request.hooks }) } : tools.settings));
  const plain = (values: { settingsPath?: string; model?: string }): string[] => [
    join(binDir, CLAUDE_PROGRAM),
    "-p",
    request.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-hook-events",
    "--settings",
    values.settingsPath ?? settingsPath,
    ...(request.everySource === true ? [] : ["--setting-sources", "project,local"]),
    "--permission-mode",
    "default",
    "--max-budget-usd",
    "5",
    ...(values.model === undefined ? [] : ["--model", values.model]),
    "--mcp-config",
    stub.configText(),
    "--strict-mcp-config",
    "--permission-prompt-tool",
    STUB_TOOL_NAME,
  ];
  const result = await startSession({
    argv: (values) => (tools === undefined ? plain(values) : [join(binDir, CLAUDE_PROGRAM), ...tools.arguments, "--settings", values.settingsPath ?? settingsPath, ...(values.model === undefined ? [] : ["--model", values.model])]),
    ...(tools === undefined ? {} : { input: tools.input }),
    cwd: request.cwd,
    timeoutMs: 150_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    writable: [stub.folder, hookDir],
    ...(request.host === undefined ? {} : { isHostSession: true, conversationFolder: join(fixture.root, "assistant", "host", "sessions", "check", "conversation") }),
    install: { rootDir: fixture.root, workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  const named = linesOf(result.stdout).find((line) => typeof line.session_id === "string")?.session_id;
  return { result, bodies: [...standIn.messageBodies] as Line[], ...(typeof named === "string" ? { conversation: named } : {}) };
}

const ended = (ran: Run): Record<string, unknown> => ({ exitCode: ran.result.exitCode, sandbox: ran.result.sandbox, notStarted: ran.result.notStarted, stderr: ran.result.stderr.slice(-400) });

/** The main conversation starts a subagent, which closes at once; the main one closes once the subagent's result has come back. */
const subagentThatSaysDone: StandInReplyOf = (firstUserText, request) => {
  if (firstUserText.includes(SUBAGENT_TASK)) return said("done");
  if (toolResultsIn(request) > 0) return said("done");
  return { tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS };
};

/** A read, an edit and a shell step on the notes, one after the other, then a closing text. */
const threeSteps =
  (notes: string): StandInReplyOf =>
  (_first, request) => {
    const steps: StandInReply[] = [
      { tool: "Read", input: { file_path: notes }, tokens: TOKENS },
      { tool: "Edit", input: { file_path: notes, old_string: "a line", new_string: "an edited line" }, tokens: TOKENS },
      { tool: "Bash", input: { command: `wc -l ${notes}`, description: "Count the lines" }, tokens: TOKENS },
    ];
    return steps[toolResultsIn(request)] ?? said("done");
  };

/** The same three steps taken by a subagent. */
const threeStepsInSubagent =
  (notes: string): StandInReplyOf =>
  (firstUserText, request) => {
    if (firstUserText.includes(SUBAGENT_TASK)) return threeSteps(notes)(firstUserText, request);
    if (toolResultsIn(request) > 0) return said("done");
    return { tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS };
  };

/** An imported file of the size given, its first and last lines known. */
function writeImported(size: number): { first: string; last: string } {
  const first = `IMPORTED-FIRST-${size}`;
  const last = `IMPORTED-LAST-${size}`;
  const middle = size - first.length - last.length - 2;
  const filler = NOTE.repeat(Math.ceil(middle / NOTE.length)).slice(0, middle - 1);
  mkdirSync(join(fixture.root, ".ai"), { recursive: true });
  writeFileSync(join(fixture.root, ".ai", "rules.md"), `${first}\n${filler}\n${last}`);
  return { first, last };
}

const SAYING_HOOKS = {
  PreToolUse: [{ matcher: "Bash|Read|Edit", hooks: [{ type: "command", command: "<hook>", timeout: 5 }] }],
  PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "<hook>", timeout: 5 }] }],
  UserPromptSubmit: [{ hooks: [{ type: "command", command: "<hook>", timeout: 5 }] }],
};
const LABELS = ["UserPromptSubmit:prompt", "PreToolUse:Read", "PreToolUse:Edit", "PreToolUse:Bash", "PostToolUse:Bash"];
const STEP_REQUEST: Record<string, number> = { "UserPromptSubmit:prompt": 1, "PreToolUse:Read": 2, "PreToolUse:Edit": 3, "PreToolUse:Bash": 4, "PostToolUse:Bash": 4 };
/** The longest text of a hook that was seen to reach the model whole; a longer one is put in a file and the model given its first two thousand characters. */
const HOOK_TEXT_LIMIT = 10_000;

const sayingHooks = (): Record<string, unknown> => JSON.parse(JSON.stringify(SAYING_HOOKS).replaceAll("<hook>", `${process.execPath} ${join(hookDir, "hook.cjs")} ${hookDir}`)) as Record<string, unknown>;

/** What each hook's text did in a run: where it first arrived, as far as the conversation looked at. */
function sayings(ran: Run, subagent: boolean): Record<string, Arrival | "not sent"> {
  const bodies = conversationOf(ran.bodies, subagent);
  return Object.fromEntries(
    LABELS.map((label) => {
      const marked = subagent && label !== "UserPromptSubmit:prompt" ? `${label}:subagent` : label;
      return [label, arrivalOf(bodies, `SAID-START ${marked} `, ` SAID-END ${marked}`) ?? "not sent"];
    }),
  );
}

(isAsked && machineCheck.available ? describe : describe.skip)(`what the installed CLI loads from an import and carries from a hook${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(600_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("rules-loading-real-cli-");
    writeFileSync(join(fixture.root, "CLAUDE.md"), "# Instructions of the install\n\n@AGENTS.md\n\n@.ai/rules.md\n");
    writeFileSync(join(fixture.root, "AGENTS.md"), "# The neutral file\n\nNEUTRAL-FILE-MARK\n");
    apartFolder = mkdtempSync("/var/tmp/duncan-rules-loading-real-cli-");
    [configDir, homeDir, heavyDir, hookDir] = ["claude-config", "home", "heavy-jobs", "hook"].map((name) => join(fixture.base, name));
    workDir = join(apartFolder, "work");
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, workDir, heavyDir, hookDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
    stub.answerWith([{ behavior: "allow" }]);
  });
  afterEach(async () => {
    await standIn?.close();
    await fixture.cleanup();
    rmSync(apartFolder, { recursive: true, force: true });
  });
  afterAll(() => {
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "rules-loading-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it.each(IMPORTED_SIZES)("an imported file of %i characters", async (size) => {
    const { first, last } = writeImported(size);
    const arrival = (bodies: Line[]): Record<string, unknown> => ({
      file: arrivalOf(bodies, first, last) ?? "not sent",
      neutralFile: bodies.some((body) => JSON.stringify(body).includes("NEUTRAL-FILE-MARK")),
      requests: bodies.length,
    });

    const atRoot = await run({ prompt: "Hand it to a subagent.", replies: [subagentThatSaysDone], cwd: fixture.root });
    const host = await run({ prompt: "Say done.", replies: [said("done")], cwd: fixture.root, host: {} });
    const continued = await run({ prompt: "Say done again.", replies: [said("done")], cwd: fixture.root, host: { conversation: host.conversation } });
    const codebase = join(fixture.root, "codebases", "orders-api");
    mkdirSync(codebase, { recursive: true });
    execFileSync("git", ["init", "--quiet", codebase]);
    const look: StandInReplyOf = (_first, request) =>
      toolResultsIn(request) > 0 ? said("done") : { tool: "Bash", input: { command: `head -c 200 ${join(fixture.root, "CLAUDE.md")}; ls -a ${fixture.root}`, description: "Look at the root" }, tokens: TOKENS };
    const inCodebase = await run({ prompt: "Look at the root.", replies: [look], cwd: codebase, allow: ["Bash"] });
    const plainFolder = join(fixture.root, "codebases", "billing");
    mkdirSync(plainFolder, { recursive: true });
    const inPlainFolder = await run({ prompt: "Say done.", replies: [said("done")], cwd: plainFolder });
    const everySource = await run({ prompt: "Say done.", replies: [said("done")], cwd: plainFolder, everySource: true });
    const rootAsSeen = textsOf(conversationOf(inCodebase.bodies, false).at(-1) ?? {}).find((text) => text.where === "tool result")?.text;

    const found = {
      "a session at the root": { ...ended(atRoot), ...arrival(conversationOf(atRoot.bodies, false)) },
      "its subagent": arrival(conversationOf(atRoot.bodies, true)),
      "a session of the console's host": { ...ended(host), ...arrival(conversationOf(host.bodies, false)) },
      "the same conversation continued": { ...ended(continued), continued: host.conversation !== undefined, ...arrival(conversationOf(continued.bodies, false)) },
      "a session in a codebase below the root": { ...ended(inCodebase), ...arrival(conversationOf(inCodebase.bodies, false)), rootAsSeen },
      "a session in a folder below the root that is no repository": { ...ended(inPlainFolder), ...arrival(conversationOf(inPlainFolder.bodies, false)) },
      "the same, with every source of settings": { ...ended(everySource), ...arrival(conversationOf(everySource.bodies, false)) },
    };
    seen[`an imported file of ${size} characters`] = found;
    for (const ran of [atRoot, host, continued, inCodebase, inPlainFolder, everySource]) expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    const whole = { file: { request: 1, where: "user text", characters: size - 1, whole: true }, neutralFile: true };
    for (const place of ["a session at the root", "its subagent", "a session of the console's host", "the same conversation continued"] as const) expect(found[place]).toMatchObject(whole);
    // As seen: a session started below the root is given nothing of the root's init file, though it can read it.
    for (const place of ["a session in a codebase below the root", "a session in a folder below the root that is no repository", "the same, with every source of settings"] as const) expect(found[place]).toMatchObject({ file: "not sent", neutralFile: false });
  });

  it.each(SAID_LENGTHS)("a text of %i characters given by a hook beside a step and at the prompt", async (length) => {
    writeFileSync(join(hookDir, "say.json"), JSON.stringify({ length, way: "context" }));
    const notes = join(workDir, "notes.md");
    writeFileSync(notes, "a line\n");
    const inSession = await run({ prompt: "Take the three steps.", replies: [threeSteps(notes)], cwd: workDir, hooks: sayingHooks(), allow: ["Read", "Edit", "Bash"] });
    writeFileSync(notes, "a line\n");
    const inSubagent = await run({ prompt: "Hand the three steps to a subagent.", replies: [threeStepsInSubagent(notes)], cwd: workDir, hooks: sayingHooks(), allow: ["Read", "Edit", "Bash"] });
    seen[`a text of ${length} characters as additionalContext`] = {
      session: { ...ended(inSession), steps: toolResultsIn(conversationOf(inSession.bodies, false).at(-1) ?? {}), said: sayings(inSession, false) },
      subagent: { ...ended(inSubagent), steps: toolResultsIn(conversationOf(inSubagent.bodies, true).at(-1) ?? {}), said: sayings(inSubagent, true), saidToTheMain: sayings(inSubagent, false) },
    };
    for (const ran of [inSession, inSubagent]) expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    const isWhole = length <= HOOK_TEXT_LIMIT;
    // Each text comes with the request that carries its step's result, the prompt's with the first.
    const expected = (labels: string[]): Record<string, unknown> => Object.fromEntries(labels.map((label) => [label, expect.objectContaining({ request: STEP_REQUEST[label], whole: isWhole, ...(isWhole ? { characters: length } : {}) })]));
    expect(sayings(inSession, false)).toEqual(expected(LABELS));
    expect(sayings(inSubagent, true)).toEqual({ ...expected(LABELS.slice(1)), "UserPromptSubmit:prompt": "not sent" });
    expect(sayings(inSubagent, false)).toEqual({ ...Object.fromEntries(LABELS.slice(1).map((label) => [label, "not sent"])), "UserPromptSubmit:prompt": expect.objectContaining({ request: 1 }) });
  });

  it.each(["stdout", "system"])("a text given by a hook as %s", async (way) => {
    writeFileSync(join(hookDir, "say.json"), JSON.stringify({ length: 1_000, way }));
    const notes = join(workDir, "notes.md");
    writeFileSync(notes, "a line\n");
    const inSession = await run({ prompt: "Take the three steps.", replies: [threeSteps(notes)], cwd: workDir, hooks: sayingHooks(), allow: ["Read", "Edit", "Bash"] });
    seen[`a text given as ${way}`] = { ...ended(inSession), said: sayings(inSession, false) };
    expect(inSession.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    // Plain output reaches the model only at the prompt; a message for the person never does.
    const reached = Object.entries(sayings(inSession, false)).filter(([, arrival]) => arrival !== "not sent").map(([label]) => label);
    expect(reached).toEqual(way === "stdout" ? ["UserPromptSubmit:prompt"] : []);
  });
});

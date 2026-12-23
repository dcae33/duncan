import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { transcriptFolderName } from "../utils/claude-transcripts";
import { STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub, type StubAnswer } from "./helpers/approval-stub";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * How the installed CLI asks for an approval, puts a question, waits, continues a conversation and comes
 * back from an interruption, in a run with no terminal: each through the one place sessions start, so
 * inside the sandbox, against the stand-in for the model service, with a stub of the MCP server whose tool
 * answers for the person. It runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set, under the
 * guard of models-real-cli.test.ts, and calls no model. With DUNCAN_REAL_CLI_REPORTS naming a folder, what
 * was seen is written there as host-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const MEMORY_TITLE = "A rule only the memory index of the check holds";
/** Longer than the idle limit the check sets, which the CLI checks every thirty seconds. */
const LONG_WAIT_MS = 45_000;
const SHORT_IDLE_LIMIT_MS = 2000;
const NIGHT_MS = 12 * 60 * 60 * 1000;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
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

function environment(added: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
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
    ...added,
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

type Line = Record<string, unknown>;
const linesOf = (stdout: string): Line[] =>
  stdout.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Line];
    } catch {
      return [];
    }
  });

interface ToolResult {
  text: string;
  isError: boolean;
}

/** What each use of a tool gave back, in order, as the run printed it. */
function toolResults(stdout: string): ToolResult[] {
  return linesOf(stdout)
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown; is_error?: boolean }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));
}

const sessionIdOf = (stdout: string): string | undefined => linesOf(stdout).find((line) => line.type === "system" && line.subtype === "init")?.session_id as string | undefined;

const hookLines = (stdout: string): string[] =>
  linesOf(stdout)
    .filter((line) => String(line.subtype).startsWith("hook"))
    .map((line) => `${String(line.subtype)} ${String(line.hook_event ?? "")} ${String(line.hook_name ?? "")} ${String(line.outcome ?? "")} ${String(line.output ?? line.stdout ?? "").slice(0, 160)}`.replace(/\s+/g, " ").trim());

const endOf = (stdout: string): Line | undefined => linesOf(stdout).find((line) => line.type === "result");

/** The names of the tools the model was offered in a request. */
const toolsOffered = (body: Record<string, unknown> | undefined): string[] => ((body?.tools as { name?: string }[] | undefined) ?? []).map((tool) => String(tool.name));

/** The last messages of a request, each as its role and its blocks' kinds, with a text's beginning. */
function conversationEnd(body: Record<string, unknown> | undefined, count = 4): string[] {
  const messages = (body?.messages as { role: string; content: unknown }[] | undefined) ?? [];
  return messages.slice(-count).map((message) => {
    const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : (message.content as Line[]);
    const described = blocks.map((block) => {
      if (block.type === "tool_use") return `tool_use ${String(block.name)} ${String(block.id)}`;
      if (block.type === "tool_result") return `tool_result ${String(block.tool_use_id)}${block.is_error === true ? " error" : ""}: ${(typeof block.content === "string" ? block.content : JSON.stringify(block.content)).slice(0, 200)}`;
      return `${String(block.type)}: ${String(block.text ?? "").slice(0, 120)}`;
    });
    return `${message.role}: ${described.join(" | ")}`;
  });
}

/** The transcript of a conversation the CLI kept for a working folder, each entry as its kind and its blocks' kinds. */
function transcriptOf(workingFolder: string, sessionId: string): string[] {
  const file = join(configDir, "projects", transcriptFolderName(workingFolder), `${sessionId}.jsonl`);
  if (!existsSync(file)) return [`no transcript at ${file}`];
  return linesOf(readFileSync(file, "utf-8")).map((entry) => {
    const content = (entry.message as { content?: unknown } | undefined)?.content;
    const blocks = typeof content === "string" ? ["text"] : Array.isArray(content) ? (content as Line[]).map((block) => (block.type === "tool_use" ? `tool_use ${String(block.name)}` : block.type === "tool_result" ? `tool_result${block.is_error === true ? " error" : ""}: ${(typeof block.content === "string" ? block.content : JSON.stringify(block.content)).slice(0, 120)}` : String(block.type))) : [];
    return `${String(entry.type)}${blocks.length === 0 ? "" : ` [${blocks.join(" | ")}]`}`;
  });
}

/** How many uses of a tool the CLI has written down in the conversations it keeps for a working folder. */
function stepsWrittenDown(workingFolder: string): number {
  const folder = join(configDir, "projects", transcriptFolderName(workingFolder));
  if (!existsSync(folder)) return 0;
  return readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .reduce((count, name) => count + readFileSync(join(folder, name), "utf-8").split('"type":"tool_use"').length - 1, 0);
}

interface RunRequest {
  prompt: string;
  cwd: string;
  /** The session's settings: what it allows and denies outright. */
  permissions?: { allow?: string[]; deny?: string[] };
  /** Without it the run has no tool to ask, and nobody answers. */
  withStub?: boolean;
  stubTimeoutMs?: number;
  resume?: string;
  added?: NodeJS.ProcessEnv;
  pidFile?: string;
  timeoutMs?: number;
}

interface Run {
  argv: string[];
  result: SessionResult;
  sessionId?: string;
  results: ToolResult[];
  hooks: string[];
  end?: Line;
}

/** The command line of a host's run: the CLI in print mode, in the default mode of permissions, asking the stub's tool. */
function hostArgv(request: RunRequest, settingsPath: string, model: string | undefined): string[] {
  return [
    join(binDir, CLAUDE_PROGRAM),
    "-p",
    request.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-hook-events",
    "--settings",
    settingsPath,
    "--setting-sources",
    "project,local",
    "--permission-mode",
    "default",
    "--max-budget-usd",
    "5",
    ...(model === undefined ? [] : ["--model", model]),
    ...(request.withStub === false ? [] : ["--mcp-config", stub.configText(request.stubTimeoutMs), "--strict-mcp-config", "--permission-prompt-tool", STUB_TOOL_NAME]),
    ...(request.resume === undefined ? [] : ["--resume", request.resume]),
  ];
}

/** The argv as the notes give it: the guard's path, the prompt and the settings file named for what they are. */
const shown = (argv: string[]): string =>
  argv
    .map((argument, index) => (index === 0 ? CLAUDE_PROGRAM : argv[index - 1] === "-p" ? JSON.stringify(argument) : argv[index - 1] === "--settings" ? "<the session's settings>" : argv[index - 1] === "--mcp-config" ? `'${argument.replaceAll(fixture.base, "<base>")}'` : argument))
    .join(" ");

async function run(request: RunRequest): Promise<Run> {
  writeGuard();
  const settingsPath = join(fixture.base, "session.settings.json");
  writeFileSync(settingsPath, JSON.stringify({ permissions: { defaultMode: "default", allow: request.permissions?.allow ?? [], deny: request.permissions?.deny ?? [] } }));
  let argv: string[] = [];
  const result = await startSession({
    argv: (values) => (argv = hostArgv(request, values.settingsPath ?? settingsPath, values.model)),
    cwd: request.cwd,
    timeoutMs: request.timeoutMs ?? 150_000,
    settingsPath,
    modelClass: "light",
    environment: environment(request.added),
    writable: [stub.folder],
    ...(request.pidFile === undefined ? {} : { pidFile: request.pidFile }),
    install: { rootDir: fixture.root, workspaces: [], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  const sessionId = sessionIdOf(result.stdout);
  return { argv, result, ...(sessionId === undefined ? {} : { sessionId }), results: toolResults(result.stdout), hooks: hookLines(result.stdout), end: endOf(result.stdout) };
}

const summary = (ran: Run): Record<string, unknown> => ({
  commandLine: shown(ran.argv),
  exitCode: ran.result.exitCode,
  interrupted: ran.result.interrupted,
  sandbox: ran.result.sandbox,
  notStarted: ran.result.notStarted,
  sessionId: ran.sessionId,
  results: ran.results.map((result) => ({ ...result, text: result.text.slice(0, 400) })),
  hooks: ran.hooks,
  end: ran.end === undefined ? undefined : { subtype: ran.end.subtype, is_error: ran.end.is_error, result: String(ran.end.result ?? "").slice(0, 300), permission_denials: ran.end.permission_denials, session_id: ran.end.session_id },
  stderr: ran.result.stderr.length <= 900 ? ran.result.stderr : `${ran.result.stderr.slice(0, 300)} [...] ${ran.result.stderr.slice(-600)}`,
});

async function startStandIn(replies: StandInReply[]): Promise<void> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
}

const bash = (command: string, description = "A step"): StandInReply => ({ tool: "Bash", input: { command, description }, tokens: TOKENS });
const said = (text: string): StandInReply => ({ text, tokens: TOKENS });
const lastBody = (): Record<string, unknown> | undefined => standIn.messageBodies.at(-1);

/** Wait until the condition holds, or fail after the time given. */
async function until(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited ${timeoutMs} ms for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Kill the run's whole group at once, as a machine that stops would: nothing of it is given time to tidy up. */
function killRun(pidFile: string): void {
  const group = Number(readFileSync(pidFile, "utf-8").trim());
  process.kill(-group, "SIGKILL");
}

(isAsked && machineCheck.available ? describe : describe.skip)(`the installed CLI as the host's sessions run it${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("host-real-cli-");
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    fixture.run("gen-init-files");
    const memory = join(fixture.root, "workspaces", "main", "memory");
    writeFileSync(join(memory, "feedback_rule.md"), `---\nname: rule\ndescription: ${MEMORY_TITLE}.\nmetadata:\n  type: feedback\n---\n\nBody.\n`);
    writeFileSync(join(memory, "MEMORY.md"), `# Memory index\n\n- [${MEMORY_TITLE}](feedback_rule.md)\n`);
    // Inside, /tmp is the session's own folder, so what must lie outside its view lies under /var/tmp.
    apartFolder = mkdtempSync("/var/tmp/duncan-host-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((name) => join(fixture.base, name));
    workDir = join(apartFolder, "work");
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, workDir, heavyDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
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
      writeFileSync(join(folder, "host-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it("asks the tool for a step its settings do not allow, and takes the step when the answer allows it", async () => {
    const mark = join(workDir, "allowed.txt");
    await startStandIn([bash(`echo taken > ${mark}; echo STEP TAKEN`), said("done")]);
    stub.answerWith([{ behavior: "allow" }]);
    const ran = await run({ prompt: "Take the step.", cwd: workDir });
    const asked = stub.asked();
    seen["an approval that is allowed"] = { ...summary(ran), toolWasSent: asked.map((question) => question.arguments), toolAnswered: asked.map((question) => question.answer) };
    expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed", signInFound: "proven" });
    expect(asked).toHaveLength(1);
    expect(asked[0].arguments).toMatchObject({ tool_name: "Bash", input: { command: expect.stringContaining(mark) } });
    expect(ran.results).toEqual([{ text: expect.stringContaining("STEP TAKEN"), isError: false }]);
    expect(readFileSync(mark, "utf-8")).toBe("taken\n");
  });

  it("does not take a step the tool refuses, and gives the agent the refusal's words", async () => {
    const mark = join(workDir, "refused.txt");
    const words = "The person says: not this file, write the notes instead.";
    await startStandIn([bash(`echo taken > ${mark}`), said("done")]);
    stub.answerWith([{ behavior: "deny", message: words }]);
    const ran = await run({ prompt: "Take the step.", cwd: workDir });
    seen["an approval that is refused with words"] = { ...summary(ran), toolWasSent: stub.asked().map((question) => question.arguments), theModelWasSent: conversationEnd(lastBody(), 2) };
    expect(ran.result.exitCode).toBe(0);
    expect(stub.asked()).toHaveLength(1);
    expect(existsSync(mark)).toBe(false);
    expect(ran.results).toHaveLength(1);
    expect(ran.results[0]).toMatchObject({ isError: true, text: expect.stringContaining(words) });
  });

  it("never asks the tool for a step the settings deny", async () => {
    const mark = join(workDir, "denied.txt");
    await startStandIn([bash(`echo taken > ${mark}`), { tool: "WebFetch", input: { url: "https://example.com/", prompt: "Read it." }, tokens: TOKENS }, said("done")]);
    stub.answerWith([{ behavior: "allow" }]);
    const ran = await run({ prompt: "Take the steps.", cwd: workDir, permissions: { deny: ["Bash(echo taken:*)", "WebFetch"] } });
    seen["a step the settings deny"] = { ...summary(ran), toolWasSent: stub.asked().map((question) => question.arguments) };
    expect(ran.result.exitCode).toBe(0);
    expect(stub.asked()).toEqual([]);
    expect(existsSync(mark)).toBe(false);
    expect(ran.results.map((result) => result.isError)).toEqual([true, true]);
  });

  it("offers the question tool only to a run that has a tool to ask, and gives the answer back to the agent", async () => {
    const questions = [
      { question: "Which format should the notes have?", header: "Format", options: [{ label: "Summary", description: "A short overview" }, { label: "Detailed", description: "The whole of it" }], multiSelect: false },
      { question: "Which sections should they hold?", header: "Sections", options: [{ label: "Introduction", description: "Where it starts" }, { label: "Conclusion", description: "Where it ends" }], multiSelect: true },
    ];
    await startStandIn([said("nothing to ask")]);
    const without = await run({ prompt: "Ask me.", cwd: workDir, withStub: false });
    const offeredWithout = toolsOffered(standIn.messageBodies[0]);

    await startStandIn([{ tool: "AskUserQuestion", input: { questions }, tokens: TOKENS }, said("done")]);
    const answers = { [questions[0].question]: "Summary", [questions[1].question]: "Introduction, Conclusion" };
    stub.answerWith([{ behavior: "allow", updatedInput: { questions, answers } }]);
    const ran = await run({ prompt: "Ask me.", cwd: workDir });
    const offeredWith = toolsOffered(standIn.messageBodies[0]);
    seen["a question"] = {
      withoutTheTool: { commandLine: shown(without.argv), askUserQuestionOffered: offeredWithout.includes("AskUserQuestion"), toolsOffered: offeredWithout },
      ...summary(ran),
      askUserQuestionOffered: offeredWith.includes("AskUserQuestion"),
      toolWasSent: stub.asked().map((question) => question.arguments),
      theModelWasSent: conversationEnd(lastBody(), 2),
    };
    expect(offeredWithout).not.toContain("AskUserQuestion");
    expect(offeredWith).toContain("AskUserQuestion");
    expect(stub.asked()).toHaveLength(1);
    expect(stub.asked()[0].arguments).toMatchObject({ tool_name: "AskUserQuestion", input: { questions } });
    expect(ran.results).toHaveLength(1);
    expect(ran.results[0].isError).toBe(false);
    expect(ran.results[0].text).toContain("Summary");
    expect(ran.results[0].text).toContain("Introduction, Conclusion");
  });

  it("gives up on a tool that stays quiet longer than its limit on a quiet tool", async () => {
    const mark = join(workDir, "waited.txt");
    await startStandIn([bash(`echo taken > ${mark}`), said("done")]);
    stub.answerWith([{ behavior: "allow", afterMs: LONG_WAIT_MS }]);
    const started = Date.now();
    const ran = await run({ prompt: "Take the step.", cwd: workDir, added: { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(SHORT_IDLE_LIMIT_MS) } });
    seen["a wait longer than the limit on a quiet tool"] = { ...summary(ran), seconds: (Date.now() - started) / 1000, limit: `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=${SHORT_IDLE_LIMIT_MS}`, stubAnsweredAfterMs: LONG_WAIT_MS, theModelWasSent: conversationEnd(lastBody(), 2) };
    expect(stub.asked()).toHaveLength(1);
    expect(existsSync(mark)).toBe(false);
    expect(ran.results[0]?.isError).toBe(true);
  });

  it("waits for the answer however long it takes when the server's own limit is set above a night", async () => {
    const mark = join(workDir, "waited.txt");
    await startStandIn([bash(`echo taken > ${mark}; echo STEP TAKEN`), said("done")]);
    stub.answerWith([{ behavior: "allow", afterMs: LONG_WAIT_MS }]);
    const started = Date.now();
    const ran = await run({ prompt: "Take the step.", cwd: workDir, stubTimeoutMs: NIGHT_MS, added: { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(SHORT_IDLE_LIMIT_MS) } });
    seen["a wait with the server's limit set above a night"] = { ...summary(ran), seconds: (Date.now() - started) / 1000, limits: `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=${SHORT_IDLE_LIMIT_MS}, the server's "timeout": ${NIGHT_MS}`, stubAnsweredAfterMs: LONG_WAIT_MS };
    expect(ran.result.exitCode).toBe(0);
    expect(ran.results).toEqual([{ text: expect.stringContaining("STEP TAKEN"), isError: false }]);
    expect(readFileSync(mark, "utf-8")).toBe("taken\n");
  });

  it("continues a conversation in a second run, where the transcript is kept, with the memory hook at its start only", async () => {
    // A working folder of its own with the install's memory hook, as a person's folder that is not the install.
    mkdirSync(join(workDir, ".claude"), { recursive: true });
    writeFileSync(join(workDir, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `CLAUDE_PROJECT_DIR=${fixture.root} BASH_ENV= bash ${fixture.engineDir}/.claude/hooks/load-memory.sh` }] }] } }));
    await startStandIn([said("first answer"), said("second answer")]);
    const first = await run({ prompt: "The first message.", cwd: workDir });
    const firstRequests = standIn.messageBodies.length;
    const second = await run({ prompt: "The second message.", cwd: workDir, ...(first.sessionId === undefined ? {} : { resume: first.sessionId }) });
    const secondBody = lastBody();
    seen["a conversation continued in a second run"] = {
      first: summary(first),
      second: summary(second),
      secondRequestEnds: conversationEnd(secondBody, 4),
      memoryInFirstRequest: JSON.stringify(standIn.messageBodies[0]).includes(MEMORY_TITLE),
      memoryTimesInSecondRequest: JSON.stringify(secondBody).split(MEMORY_TITLE).length - 1,
      transcript: first.sessionId === undefined ? [] : transcriptOf(workDir, first.sessionId),
    };
    expect(first.result.exitCode).toBe(0);
    expect(second.result.exitCode).toBe(0);
    expect(second.sessionId).toBe(first.sessionId);
    expect(standIn.messageBodies.length).toBe(firstRequests + 1);
    expect(JSON.stringify(secondBody)).toContain("The first message.");
    expect(JSON.stringify(secondBody)).toContain("first answer");
    expect(first.hooks.join("\n")).toContain("SessionStart:startup");
    expect(second.hooks.join("\n")).toContain("SessionStart:resume");
    // The hook is silent at the resume, and the model still receives the memory once, from the conversation.
    expect(second.hooks.join("\n")).not.toContain("Memory index");
    expect(JSON.stringify(secondBody).split(MEMORY_TITLE)).toHaveLength(2);
  });

  it("cannot continue a conversation of a run in the install itself, whose transcript the sandbox drops", async () => {
    await startStandIn([said("first answer"), said("second answer")]);
    const first = await run({ prompt: "The first message.", cwd: fixture.root });
    const second = await run({ prompt: "The second message.", cwd: fixture.root, ...(first.sessionId === undefined ? {} : { resume: first.sessionId }) });
    seen["a conversation continued in the install itself"] = {
      first: summary(first),
      second: summary(second),
      memoryInFirstRequest: JSON.stringify(standIn.messageBodies[0]).includes(MEMORY_TITLE),
      transcriptsKeptFor: existsSync(join(configDir, "projects")) ? readdirSync(join(configDir, "projects")) : [],
    };
    expect(first.result.exitCode).toBe(0);
    expect(first.hooks.join("\n")).toContain("SessionStart");
    expect(second.result.exitCode).not.toBe(0);
    expect(second.result.stderr).toContain(`No conversation found with session ID: ${String(first.sessionId)}`);
    expect(first.result.stderr).toContain("this workspace has not been trusted");
    expect(standIn.messageBodies).toHaveLength(1);
  });

  it("comes back from a run killed while it waits for an approval", async () => {
    const steps = join(workDir, "steps.txt");
    const pidFile = join(fixture.base, "run.pid");
    await startStandIn([bash(`echo STEP >> ${steps}; echo STEP TAKEN`), said("after the interruption")]);
    stub.answerWith([{ never: true }]);
    const writtenBefore = stepsWrittenDown(workDir);
    const running = run({ prompt: "Take the step.", cwd: workDir, pidFile });
    await until(() => stub.asked().length === 1, 60_000, "the question to the tool");
    // The CLI writes the conversation down some moments after it asks: a run killed before that leaves nothing to continue, which the host's own tests cover.
    await until(() => stepsWrittenDown(workDir) > writtenBefore, 60_000, "the conversation to be written down");
    killRun(pidFile);
    const killed = await running;
    const transcript = killed.sessionId === undefined ? [] : transcriptOf(workDir, killed.sessionId);
    const requestsBefore = standIn.messageBodies.length;
    stub.answerWith([{ behavior: "allow" }]);
    const resumed = await run({ prompt: "Go on.", cwd: workDir, ...(killed.sessionId === undefined ? {} : { resume: killed.sessionId }) });
    seen["a run killed while it waits for an approval"] = {
      killed: summary(killed),
      transcriptAfterTheKill: transcript,
      resumed: summary(resumed),
      theModelWasSentOnResume: conversationEnd(standIn.messageBodies[requestsBefore], 4),
      toolAskedInAll: stub.asked().length,
      stepsTaken: existsSync(steps) ? readFileSync(steps, "utf-8") : "",
    };
    expect(killed.result.interrupted).toBe(true);
    expect(existsSync(steps)).toBe(false);
    expect(resumed.result.exitCode).toBe(0);
  });

  it("comes back from a run killed while a step is being taken", async () => {
    const steps = join(workDir, "steps.txt");
    const pidFile = join(fixture.base, "run.pid");
    await startStandIn([bash(`echo START >> ${steps}; sleep 30; echo END >> ${steps}`), said("after the interruption")]);
    stub.answerWith([{ behavior: "allow" }]);
    const writtenBefore = stepsWrittenDown(workDir);
    const running = run({ prompt: "Take the step.", cwd: workDir, pidFile });
    await until(() => existsSync(steps), 60_000, "the step to start");
    // As in the case before: the kill comes once the conversation is written down, since one killed earlier has nothing to continue.
    await until(() => stepsWrittenDown(workDir) > writtenBefore, 60_000, "the conversation to be written down");
    killRun(pidFile);
    const killed = await running;
    const transcript = killed.sessionId === undefined ? [] : transcriptOf(workDir, killed.sessionId);
    const requestsBefore = standIn.messageBodies.length;
    const resumed = await run({ prompt: "Go on.", cwd: workDir, ...(killed.sessionId === undefined ? {} : { resume: killed.sessionId }) });
    seen["a run killed while a step is being taken"] = {
      killed: summary(killed),
      transcriptAfterTheKill: transcript,
      resumed: summary(resumed),
      theModelWasSentOnResume: conversationEnd(standIn.messageBodies[requestsBefore], 4),
      toolAskedInAll: stub.asked().length,
      stepsTaken: readFileSync(steps, "utf-8"),
    };
    expect(killed.result.interrupted).toBe(true);
    expect(readFileSync(steps, "utf-8")).toBe("START\n");
    expect(resumed.result.exitCode).toBe(0);
  });
});

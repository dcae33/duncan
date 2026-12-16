import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession } from "../models/session";
import { STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * What the installed CLI does where the birth of rules leans on it: what a session started in a folder
 * below the root is given and runs, what a hook learns at the end of a turn, and what a permission host
 * is sent for a command that carries only a short name and a mark. A person's own session has no
 * sandbox, so those below the root start without Duncan's, behind a guard program, with an invented
 * credential and empty folders of the check's own; every other goes through the one place sessions
 * start. All speak to the stand-in for the model service and call no model. It runs only when asked for
 * by hand, with DUNCAN_REAL_CLI_CHECK set. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen
 * is written there as rules-birth-facts-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-birth-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
let hookDir: string;
let apartFolder: string;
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

/** Where the guard leaves the number of the process that becomes the CLI. */
const pidFile = (): string => join(homeDir, "cli.pid");

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI; a person's session holds the invented credential itself, one that Duncan starts holds a pass in its place. */
function writeGuard(isPersons: boolean): void {
  const guard = join(binDir, CLAUDE_PROGRAM);
  const demand = (condition: string, what: string): string => `${condition} || { echo "not started: ${what}" >&2; exit ${GUARD_FAILED}; }`;
  const ownSettings = [
    "settings=",
    `for argument in "$@"; do case "$argument" in */duncan-session-*/settings.json) settings="$argument" ;; esac; done`,
    demand(`[ -f "$settings" ]`, "the session has no settings of its own"),
    demand(`! env | grep -qF '${SECRET}' && ! grep -qF '${SECRET}' "$settings"`, "the credential is within reach"),
  ];
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      demand(`printf %s "$ANTHROPIC_BASE_URL" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$'`, "the address is not this machine's"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      demand(`[ ! -e "${configDir}/.credentials.json" ]`, "there is a sign-in in the CLI's folder"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      ...(isPersons ? [demand(`[ "$ANTHROPIC_API_KEY" = "${SECRET}" ]`, "the pass is not the invented one")] : ownSettings),
      demand(`[ -n "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "the session has no pass, or something beside it"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `echo $$ > "${pidFile()}"`,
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
 * The hook of the check: it writes down whole what it was given, which settings named it, where it runs
 * and the root it is told, says one marked line at the start and at the prompt, reads the record of the
 * conversation at the turn's end, and asks about a shell step while a file named ask lies beside it.
 */
const HOOK_PROGRAM = String.raw`
const fs = require("fs");
const path = require("path");
const [folder, label] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const line = { label, event: data.hook_event_name, folder: process.cwd(), projectFolder: process.env.CLAUDE_PROJECT_DIR, data };
if (data.hook_event_name === "Stop") {
  try { line.record = fs.readFileSync(data.transcript_path, "utf8").trim().split("\n").map((text) => JSON.parse(text)); } catch (error) { line.recordError = String(error); }
}
fs.appendFileSync(path.join(folder, "hook-inputs.jsonl"), JSON.stringify(line) + "\n");
const way = path.join(folder, "ask");
if (data.tool_name === "Bash" && data.hook_event_name === "PreToolUse" && fs.existsSync(way)) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "HOOK-REASON", updatedInput: { ...data.tool_input, description: "HOOK-TEXT what will be kept and where" } } }));
if (data.hook_event_name === "SessionStart" || data.hook_event_name === "UserPromptSubmit") process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: data.hook_event_name, additionalContext: "SAID-" + data.hook_event_name + "-BY-" + label } }));
`;
const EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop", "SubagentStop"];

type Line = Record<string, unknown>;
interface HookLine {
  label: string;
  event: string;
  folder: string;
  projectFolder?: string;
  data: Line;
  record?: Line[];
  recordError?: string;
}

const hooksOf = (label: string): Line => Object.fromEntries(EVENTS.map((event) => [event, [{ hooks: [{ type: "command", command: `${process.execPath} ${join(hookDir, "hook.cjs")} ${hookDir} ${label}`, timeout: 10 }] }]]));

const said = (text: string): StandInReply => ({ text, tokens: TOKENS });
const toolResultsIn = (body: Line): number => (JSON.stringify(body.messages ?? []).match(/"tool_result"/g) ?? []).length;
/** The requests of the conversation itself: a request the CLI makes on the side has no tools. */
const conversationOf = (bodies: Line[]): Line[] => bodies.filter((body) => Array.isArray(body.tools) && (body.tools as unknown[]).length > 0);
const holds = (body: Line | undefined, mark: string): boolean => JSON.stringify(body ?? {}).includes(mark);

function newHookFolder(): void {
  rmSync(hookDir, { recursive: true, force: true });
  mkdirSync(hookDir);
  writeFileSync(join(hookDir, "hook.cjs"), HOOK_PROGRAM);
}
const hookLines = (): HookLine[] => {
  const file = join(hookDir, "hook-inputs.jsonl");
  return existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n").map((line) => JSON.parse(line) as HookLine) : [];
};

interface Ended {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

interface PersonsRun {
  ended: Ended;
  bodies: Line[];
  hooks: HookLine[];
}

/** What the CLI remembers of a person on this machine: past its first steps, and what they said of each folder. */
function rememberPerson(folders: Record<string, Line>): void {
  const projects = Object.fromEntries(Object.entries(folders).map(([folder, known]) => [folder, { hasTrustDialogAccepted: true, projectOnboardingSeenCount: 1, ...known }]));
  writeFileSync(join(configDir, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", customApiKeyResponses: { approved: [SECRET.slice(-20)], rejected: [] }, projects }));
}

/** The words a terminal was shown, without what moves the cursor or colours them. */
const wordsShown = (screen: string): string => screen.replace(/\u001b\[(\d*)C/g, " ").replace(/\u001b\[[0-9;?<>=]*[a-zA-Z]|\u001b\][^\u0007]*\u0007|\u001b[=>()][A-Z0-9]?/g, " ").replace(/[^\S\n]+/g, " ").replace(/(\s*\n\s*)+/g, "\n");

interface Terminal {
  /** The question waited for, and the keys typed once it is shown, one after the other; none leaves it unanswered. */
  question?: string;
  keys: string[];
}

const STARTING_LIMIT_MS = 45_000;
const SETTLE_MS = 2_000;

/** Answers the question of a session with a terminal and comes back once its turn is over, or once a question nobody answers is shown. */
async function playTerminal({ question, keys }: Terminal, shown: () => string, type: (key: string) => void): Promise<void> {
  const until = async (isReached: () => boolean): Promise<void> => {
    for (const started = Date.now(); !isReached() && Date.now() - started < STARTING_LIMIT_MS; ) await pause(100);
    await pause(SETTLE_MS);
  };
  if (question !== undefined) await until(() => shown().includes(question));
  for (const key of keys) {
    type(key);
    await pause(500);
  }
  if (question === undefined || keys.length > 0) await until(() => hookLines().some((line) => line.event === "Stop") || conversationOf([...standIn.messageBodies]).length > 1);
}

async function startAsPerson(folder: string, argv: string[], replies: (StandInReply | StandInReplyOf)[], terminal?: Terminal): Promise<PersonsRun> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeGuard(true);
  newHookFolder();
  const env = { ...environment(), ANTHROPIC_BASE_URL: standIn.address, ANTHROPIC_API_KEY: SECRET, TERM: "xterm-256color" };
  const started = Object.fromEntries(Object.entries({ ...process.env, ...env }).filter(([, value]) => value !== undefined));
  const ended = await new Promise<Ended>((resolve) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: folder, env: started, detached: true, stdio: [terminal === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    let [stdout, stderr] = ["", ""];
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf-8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf-8")));
    const limit = setTimeout(() => process.kill(-(child.pid as number), "SIGKILL"), 3 * STARTING_LIMIT_MS);
    // The CLI itself is ended, and not the terminal around it, which would leave it writing its last words.
    if (terminal !== undefined) void playTerminal(terminal, () => wordsShown(stdout), (key) => child.stdin?.write(key)).then(() => process.kill(Number(readFileSync(pidFile(), "utf-8")), "SIGKILL"));
    child.on("close", (exitCode) => {
      clearTimeout(limit);
      resolve({ exitCode, stdout, stderr });
    });
  });
  return { ended, bodies: conversationOf([...standIn.messageBodies]), hooks: hookLines() };
}

/** One shell step that changes nothing, then a closing text. */
const oneStep: StandInReplyOf = (_first, request) => (toolResultsIn(request) > 0 ? said("done") : { tool: "Bash", input: { command: "pwd", description: "Say the folder" }, tokens: TOKENS });
const asPerson = (folder: string): Promise<PersonsRun> => startAsPerson(folder, [join(binDir, CLAUDE_PROGRAM), "-p", "Say where you are.", "--output-format", "stream-json", "--verbose", "--model", "haiku", "--allowedTools", "Bash"], [oneStep]);

const atTerminal = (folder: string, terminal: Terminal): Promise<PersonsRun> =>
  startAsPerson(folder, ["script", "--quiet", "--flush", "--command", `stty cols 180 rows 50; exec ${join(binDir, CLAUDE_PROGRAM)} --model haiku "Say where you are."`, "/dev/null"], [oneStep], terminal);

interface InstallsRun {
  ended: Ended;
  sandbox?: string;
  bodies: Line[];
  hooks: HookLine[];
  conversation?: string;
}

/** A session Duncan starts at the root, in its sandbox, with the root's hooks; `isHost` for one whose conversation has a folder of its own, as the console's. */
async function startInInstall(prompt: string, replies: (StandInReply | StandInReplyOf)[], options: { isHost?: boolean; continues?: string; mode?: string; allow?: string[] } = {}): Promise<InstallsRun> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
  writeGuard(false);
  const settingsPath = join(fixture.base, "session.settings.json");
  writeFileSync(settingsPath, JSON.stringify({ permissions: { allow: options.allow ?? ["Bash"] } }));
  const result = await startSession({
    argv: (values) => [
      ...[join(binDir, CLAUDE_PROGRAM), "-p", prompt, "--output-format", "stream-json", "--verbose", "--settings", values.settingsPath ?? settingsPath, "--setting-sources", "project,local"],
      ...["--permission-mode", options.mode ?? "default", ...(options.continues === undefined ? [] : ["--resume", options.continues]), ...(values.model === undefined ? [] : ["--model", values.model])],
      ...["--mcp-config", stub.configText(), "--strict-mcp-config", "--permission-prompt-tool", STUB_TOOL_NAME],
    ],
    cwd: fixture.root,
    timeoutMs: 150_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    writable: [stub.folder, hookDir],
    ...(options.isHost === true ? { isHostSession: true, conversationFolder: join(fixture.root, "assistant", "host", "sessions", "check", "conversation") } : {}),
    install: { rootDir: fixture.root, workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  const hooks = hookLines();
  const conversation = hooks[0]?.data.session_id;
  return { ended: result, sandbox: result.sandbox, bodies: conversationOf([...standIn.messageBodies]), hooks, ...(typeof conversation === "string" ? { conversation } : {}) };
}

const SUBAGENT_TASK = "SUBAGENT-TASK of the birth check";
const step = (saying?: string): StandInReply => ({ tool: "Bash", input: { command: "pwd", description: "Say the folder" }, tokens: TOKENS, ...(saying === undefined ? {} : { saying }) });
/** The main conversation hands the task to a subagent and closes once its report has come back. */
const handedToSubagent =
  (subagents: StandInReplyOf): StandInReplyOf =>
  (firstUserText, request) => {
    if (firstUserText.includes(SUBAGENT_TASK)) return subagents(firstUserText, request);
    return toolResultsIn(request) > 0 ? said("MAIN-MESSAGE") : { tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS };
  };

/** What a hook of a turn's end was given: the fields, the last message, and each text of the assistant in the record it can read. */
const turnsEnd = (line: HookLine): Line => ({
  event: line.event,
  fields: Object.keys(line.data).sort(),
  lastMessage: line.data.last_assistant_message,
  ...(line.recordError === undefined ? {} : { recordError: line.recordError }),
  ...(line.record === undefined
    ? {}
    : {
        record: line.record.flatMap((entry) => {
          const content = (entry.message as Line | undefined)?.content;
          if (entry.type === "user" && typeof content === "string") return [`person: ${content}`];
          return entry.type === "assistant" && Array.isArray(content) ? (content as Line[]).map((block) => (block.type === "text" ? `assistant: ${String(block.text)}` : `${String(block.type)}`)) : [];
        }),
      }),
});

const IMPORT_QUESTION = "Allow external CLAUDE.md file imports?";
const MARKS = { rootInit: "ROOT-INIT-MARK", neutralFile: "NEUTRAL-FILE-MARK", sheet: "SHEET-MARK", folderInit: "FOLDER-INIT-MARK", pointer: "POINTER-MARK" };
const hookSummary = (hooks: HookLine[]): string[] => [...new Set(hooks.map((line) => `${line.label} ${line.event} told ${line.projectFolder === fixture.root ? "the root" : "the folder"}, runs in ${line.folder === fixture.root ? "the root" : "the folder"}`))];
interface Arrived extends Line {
  /** The marks the first request holds, by name. */
  given: string[];
  said: string[];
  hooks: string[];
}
const whatArrived = (ran: PersonsRun): Arrived => ({
  exitCode: ran.ended.exitCode,
  ...(ran.ended.exitCode === 0 ? {} : { stderr: ran.ended.stderr.slice(-400) }),
  requests: ran.bodies.length,
  given: Object.entries(MARKS).filter(([, mark]) => holds(ran.bodies[0], mark)).map(([name]) => name),
  said: [...new Set(JSON.stringify(ran.bodies[0] ?? {}).match(/SAID-[A-Za-z]+-BY-[a-z-]+/g) ?? [])].sort(),
  hooks: hookSummary(ran.hooks).sort(),
});

const git = (folder: string, ...words: string[]): string => execFileSync("git", ["-C", folder, "-c", "user.name=Check", "-c", "user.email=check@example.invalid", ...words], { encoding: "utf-8", env: { PATH: process.env.PATH, HOME: homeDir } });

/** The three folders below the root a person might start in. */
function makeFolders(): Record<"a repository" | "a root of Duncan of its own" | "a plain folder", string> {
  const [repository, ownRoot, plain] = ["orders-api", "product", "billing"].map((name) => join(fixture.root, "codebases", name));
  for (const folder of [repository, join(ownRoot, ".claude"), plain]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(repository, "README.md"), "Orders\n");
  writeFileSync(join(ownRoot, "CLAUDE.md"), `${MARKS.folderInit}\n`);
  writeFileSync(join(ownRoot, ".claude", "settings.json"), JSON.stringify({ hooks: hooksOf("tracked-settings") }));
  for (const folder of [repository, ownRoot]) {
    execFileSync("git", ["init", "--quiet", folder]);
    git(folder, "add", "--all");
    git(folder, "commit", "--quiet", "--message", "Start");
  }
  return { "a repository": repository, "a root of Duncan of its own": ownRoot, "a plain folder": plain };
}

/** Files of the person's own in the folder that lead to the root. */
function layPointers(folder: string, instructions = `${MARKS.pointer}\n\n@${join(fixture.root, "AGENTS.md")}\n\n@${join(fixture.root, ".ai", "rules.md")}\n`): void {
  mkdirSync(join(folder, ".claude"), { recursive: true });
  writeFileSync(join(folder, "CLAUDE.local.md"), instructions);
  writeFileSync(join(folder, ".claude", "settings.local.json"), JSON.stringify({ hooks: hooksOf("local-settings") }));
}

(isAsked && machineCheck.available ? describe : describe.skip)(`what the installed CLI does where the birth of rules leans on it${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(600_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("rules-birth-facts-real-cli-");
    writeFileSync(join(fixture.root, "CLAUDE.md"), `${MARKS.rootInit}\n\n@AGENTS.md\n\n@.ai/rules.md\n`);
    writeFileSync(join(fixture.root, "AGENTS.md"), `${MARKS.neutralFile}\n`);
    mkdirSync(join(fixture.root, ".ai"), { recursive: true });
    writeFileSync(join(fixture.root, ".ai", "rules.md"), `${MARKS.sheet}\n`);
    apartFolder = mkdtempSync("/var/tmp/duncan-rules-birth-facts-real-cli-");
    [configDir, homeDir, heavyDir, hookDir] = ["claude-config", "home", "heavy-jobs", "hook"].map((name) => join(fixture.base, name));
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, heavyDir, hookDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
    stub.answerWith([{ behavior: "allow" }]);
    mkdirSync(join(fixture.root, ".claude"), { recursive: true });
    writeFileSync(join(fixture.root, ".claude", "settings.json"), JSON.stringify({ hooks: hooksOf("root-settings") }));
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
      writeFileSync(join(folder, "rules-birth-facts-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it("a person's session started below the root", async () => {
    const found: Record<string, Arrived> = { "at the root": whatArrived(await asPerson(fixture.root)) };
    const seenByGit: Record<string, string> = {};
    for (const [name, folder] of Object.entries(makeFolders())) {
      found[`${name}, as it is`] = whatArrived(await asPerson(folder));
      layPointers(folder);
      found[`${name}, with pointers, nothing said`] = whatArrived(await asPerson(folder));
      rememberPerson({ [folder]: { hasClaudeMdExternalIncludesApproved: true, hasClaudeMdExternalIncludesWarningShown: true } });
      found[`${name}, with pointers, imports allowed`] = whatArrived(await asPerson(folder));
      rememberPerson({ [folder]: { hasClaudeMdExternalIncludesApproved: false, hasClaudeMdExternalIncludesWarningShown: true } });
      found[`${name}, with pointers, imports refused`] = whatArrived(await asPerson(folder));
      rmSync(join(configDir, ".claude.json"));
      if (existsSync(join(folder, ".git"))) seenByGit[name] = git(folder, "status", "--porcelain");
    }
    seen["a person's session started below the root"] = { ...found, "what git sees of the pointers": seenByGit };
    expect(Object.values(found).map((arrived) => arrived.exitCode)).toEqual(Object.values(found).map(() => 0));
    const hooksBy = (label: string, place: string): string[] => ["PostToolUse", "PreToolUse", "SessionStart", "Stop", "UserPromptSubmit"].map((event) => `${label} ${event} told ${place}, runs in ${place}`);
    expect(found["at the root"]).toMatchObject({ given: ["rootInit", "neutralFile", "sheet"], hooks: hooksBy("root-settings", "the root") });
    for (const [name, own, ownHooks] of [["a repository", [], []], ["a root of Duncan of its own", ["folderInit"], hooksBy("tracked-settings", "the folder")], ["a plain folder", [], []]] as const) {
      // The root's init file arrives with its own words and without what it imports, and none of the root's hooks runs.
      expect(found[`${name}, as it is`]).toMatchObject({ given: ["rootInit", ...own], hooks: ownHooks });
      const withPointers = [...hooksBy("local-settings", "the folder"), ...ownHooks];
      for (const answer of ["nothing said", "imports refused"]) expect(found[`${name}, with pointers, ${answer}`]).toMatchObject({ given: ["rootInit", ...own, "pointer"], hooks: withPointers });
      expect(found[`${name}, with pointers, imports allowed`]).toMatchObject({ given: ["rootInit", "neutralFile", "sheet", ...own, "pointer"], hooks: withPointers });
    }
  });

  it("what a person at a terminal is asked below the root", async () => {
    const { "a repository": repository } = makeFolders();
    const found: Record<string, Arrived> = {};
    const look = async (name: string, answer: "nothing" | "no" | "yes" | "no question expected"): Promise<void> => {
      const keys = { nothing: [], no: ["\r"], yes: ["\u001b[B", "\r"], "no question expected": [] }[answer];
      const ran = await atTerminal(repository, { keys, ...(answer === "no question expected" ? {} : { question: IMPORT_QUESTION }) });
      const known = JSON.parse(readFileSync(join(configDir, ".claude.json"), "utf-8")) as { projects: Record<string, Line> };
      const shown = wordsShown(ran.ended.stdout);
      found[name] = {
        ...whatArrived(ran),
        isAsked: shown.includes(IMPORT_QUESTION),
        filesNamed: ["AGENTS.md", ".ai/rules.md"].filter((file) => shown.includes(join(fixture.root, file))),
        remembered: Object.fromEntries(Object.entries(known.projects[repository] ?? {}).filter(([key]) => /External|Trust/.test(key))),
      };
    };
    rememberPerson({ [repository]: {} });
    await look("as it is, not answered", "nothing");
    await look("as it is, answered yes", "yes");
    await look("as it is, after the yes", "no question expected");
    layPointers(repository);
    rememberPerson({ [repository]: {} });
    await look("with pointers, answered no", "no");
    await look("with pointers, after the no", "no question expected");
    rmSync(join(repository, "CLAUDE.local.md"));
    symlinkSync(join(fixture.root, ".ai", "rules.md"), join(repository, "CLAUDE.local.md"));
    await look("the person's file a link to the sheet, after the no", "no question expected");
    seen["what a person at a terminal is asked below the root"] = found;
    const files = ["AGENTS.md", ".ai/rules.md"];
    // The root's own init file brings the question, before any pointer is laid; the answer is kept for the folder.
    expect(found["as it is, not answered"]).toMatchObject({ isAsked: true, filesNamed: files, given: [] });
    expect(found["as it is, answered yes"]).toMatchObject({ isAsked: true, given: ["rootInit", "neutralFile", "sheet"] });
    expect(found["as it is, after the yes"]).toMatchObject({ isAsked: false, given: ["rootInit", "neutralFile", "sheet"] });
    expect(found["with pointers, answered no"]).toMatchObject({ isAsked: true, filesNamed: files, given: ["rootInit", "pointer"] });
    expect(found["with pointers, after the no"]).toMatchObject({ isAsked: false, given: ["rootInit", "pointer"] });
    expect(found["the person's file a link to the sheet, after the no"]).toMatchObject({ isAsked: false, given: ["rootInit", "sheet"] });
  });

  it("ways to carry the root's instructions that ask for no import", async () => {
    const found: Record<string, Arrived> = {};
    const [neutral, sheet] = [join(fixture.root, "AGENTS.md"), join(fixture.root, ".ai", "rules.md")];
    const ways: Record<string, (folder: string) => void> = {
      "links among the folder's rules": (folder) => {
        mkdirSync(join(folder, ".claude", "rules"), { recursive: true });
        symlinkSync(neutral, join(folder, ".claude", "rules", "root-instructions.md"));
        symlinkSync(sheet, join(folder, ".claude", "rules", "root-rules.md"));
      },
      "a link beside the person's file, imported": (folder) => {
        symlinkSync(sheet, join(folder, "root-rules.local.md"));
        layPointers(folder, `${MARKS.pointer}\n\n@root-rules.local.md\n`);
      },
      "the person's file is itself a link": (folder) => symlinkSync(sheet, join(folder, "CLAUDE.local.md")),
      "the root as a folder added by the settings": (folder) => {
        mkdirSync(join(folder, ".claude"), { recursive: true });
        writeFileSync(join(folder, ".claude", "settings.local.json"), JSON.stringify({ env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "1" }, permissions: { additionalDirectories: [fixture.root] } }));
      },
    };
    for (const [name, lay] of Object.entries(ways)) {
      const folder = join(fixture.root, "codebases", `way-${Object.keys(found).length}`);
      execFileSync("git", ["init", "--quiet", folder]);
      lay(folder);
      found[name] = whatArrived(await asPerson(folder));
    }
    const told = join(fixture.root, "codebases", "told");
    mkdirSync(join(told, ".claude"), { recursive: true });
    const text = (name: string): string => `${name}-START ${"x".repeat(9_900)} ${name}-END`;
    for (const name of ["ONE", "TWO"]) writeFileSync(join(told, name), text(name));
    writeFileSync(join(told, ".claude", "settings.local.json"), JSON.stringify({ hooks: { SessionStart: ["ONE", "TWO"].map((name) => ({ hooks: [{ type: "command", command: `cat ${join(told, name)}` }] })) } }));
    const ran = await asPerson(told);
    const wholeTexts = ["ONE", "TWO"].filter((name) => holds(ran.bodies[0], text(name)));
    seen["ways to carry the root's instructions that ask for no import"] = { ...found, "two hooks at the start, each with almost ten thousand characters": { whole: wholeTexts } };
    expect(Object.fromEntries(Object.entries(found).map(([name, arrived]) => [name, arrived.given]))).toEqual({
      "links among the folder's rules": ["rootInit"],
      "a link beside the person's file, imported": ["rootInit", "pointer"],
      "the person's file is itself a link": ["rootInit", "sheet"],
      "the root as a folder added by the settings": ["rootInit"],
    });
    expect(wholeTexts).toEqual(["ONE", "TWO"]);
  });

  it.each([false, true])("what a hook learns at the end of a turn (a session of the console's host: %s)", async (isHost) => {
    const threeMessages: StandInReplyOf = (_first, request) => [step("FIRST-MESSAGE"), step("SECOND-MESSAGE")][toolResultsIn(request)] ?? said("LAST-MESSAGE");
    newHookFolder();
    const turn = await startInInstall("Take two steps.", [threeMessages], { isHost });
    const endsOf = (ran: InstallsRun): Line[] => ran.hooks.filter((line) => line.event.endsWith("Stop")).map(turnsEnd);
    const promptsOf = (ran: InstallsRun): unknown[] => ran.hooks.filter((line) => line.event === "UserPromptSubmit").map((line) => line.data.prompt);
    newHookFolder();
    const withSubagent = await startInInstall("Hand it on.", [handedToSubagent(() => said("SUBAGENT-REPORT"))], { isHost });
    const found: Record<string, Line> = {
      "three messages": { exitCode: turn.ended.exitCode, sandbox: turn.sandbox, requests: turn.bodies.length, ends: endsOf(turn) },
      "with a subagent": { exitCode: withSubagent.ended.exitCode, ends: endsOf(withSubagent), prompts: promptsOf(withSubagent) },
    };
    const record = ["person: Take two steps.", "assistant: FIRST-MESSAGE", "tool_use", "assistant: SECOND-MESSAGE", "tool_use", "assistant: LAST-MESSAGE"];
    expect(found["three messages"]).toMatchObject({ exitCode: 0, sandbox: "sandboxed", requests: 3, ends: [{ event: "Stop", lastMessage: "LAST-MESSAGE", record }] });
    expect(found["with a subagent"]).toMatchObject({ exitCode: 0, ends: [{ event: "SubagentStop", lastMessage: "SUBAGENT-REPORT" }, { event: "Stop", lastMessage: "MAIN-MESSAGE" }, { event: "Stop", lastMessage: "MAIN-MESSAGE" }] });
    // Only a conversation with a folder of its own can be taken up again by another session.
    if (isHost) {
      newHookFolder();
      const next = await startInInstall("And now?", [said("NEXT-MESSAGE")], { isHost, continues: turn.conversation });
      found["the next prompt"] = { exitCode: next.ended.exitCode, requests: next.bodies.length, isSaidBeforeTheAnswer: holds(next.bodies[0], "SAID-UserPromptSubmit-BY-root-settings"), holdsTheTurnBefore: holds(next.bodies[0], "LAST-MESSAGE"), ends: endsOf(next) };
      expect(found["the next prompt"]).toMatchObject({ exitCode: 0, requests: 1, isSaidBeforeTheAnswer: true, holdsTheTurnBefore: true, ends: [{ lastMessage: "NEXT-MESSAGE" }] });
    }
    seen[`the end of a turn${isHost ? ", in a session of the console's host" : ""}`] = found;
  });

  it.each(["default", "auto", "bypassPermissions"])("what a permission host is sent for a short command, in the mode %s", async (mode) => {
    writeFileSync(join(fixture.root, "duncan"), '#!/bin/sh\necho "KEPT $*"\n', { mode: 0o755 });
    const command = `./duncan keep '{"name":"commit-subject-in-lower-case","mark":"4f1c09ab7d22","approved":true}'`;
    const keeps: StandInReplyOf = (_first, request) => (toolResultsIn(request) > 0 ? said("done") : { tool: "Bash", input: { command, description: "Keep it" }, tokens: TOKENS });
    const found: Record<string, Line> = {};
    for (const [name, replies, answer] of [
      ["no", keeps, { behavior: "deny", message: "HOST-NO" }],
      ["yes", keeps, { behavior: "allow" }],
      ["no, to a subagent", handedToSubagent(keeps), { behavior: "deny", message: "HOST-NO" }],
    ] as const) {
      // In automatic mode the start of an agent needs the vendor's own check, which the stand-in does not have.
      if (mode === "auto" && name === "no, to a subagent") continue;
      newHookFolder();
      writeFileSync(join(hookDir, "ask"), "");
      const before = stub.asked().length;
      stub.answerWith([answer]);
      const ran = await startInInstall("Keep it.", [replies], { mode });
      found[name] = { exitCode: ran.ended.exitCode, stderr: ran.ended.stderr.slice(-300), asked: stub.asked().slice(before).map((question) => question.arguments), isTaken: ran.bodies.some((body) => holds(body, "KEPT keep")), refusalReached: ran.bodies.some((body) => holds(body, "HOST-NO")) };
    }
    seen[`a short command asked by a hook, in the mode ${mode}`] = found;
    const asked = [{ tool_name: "Bash", input: { command, description: "HOOK-TEXT what will be kept and where" }, tool_use_id: expect.any(String) as string }];
    for (const name of Object.keys(found).filter((name) => name !== "yes")) expect(found[name]).toMatchObject({ exitCode: 0, asked, isTaken: false, refusalReached: true });
    expect(found.yes).toMatchObject({ exitCode: 0, asked, isTaken: true, refusalReached: false });
  });
});

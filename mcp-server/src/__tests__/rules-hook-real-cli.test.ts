import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { STUB_TOOL_NAME, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply, type StandInReplyOf } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * What the installed CLI does when a hook, before a step, refuses it or asks for the person's yes: in a
 * run with a permission host and without one, where the settings allow or deny the step, in the
 * automatic mode and from a subagent. Each run goes through the one place sessions start, so inside the
 * sandbox, against the stand-in for the model service, with the stub of the approval tool as the
 * permission host and a small hook of the check's own. It runs only when asked for by hand, with
 * DUNCAN_REAL_CLI_CHECK set, under the guard of models-real-cli.test.ts, and calls no model. With
 * DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen is written there as rules-hook-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-hook-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const DENY_MARK = "HOOK-DENY";
const ASK_MARK = "HOOK-ASK";
/** Asks, and puts the question's words into the step's own description, the one field of the input the permission host is given that the step does not run. */
const SAID_MARK = "HOOK-SAID";
/** Writes another command in the place of the step's own, and decides nothing. */
const CHANGE_MARK = "HOOK-CHANGE";
const DENY_REASON = "The rule of the check refuses this step: write the notes instead.";
const ASK_REASON = "The rule of the check asks the person: may the step be taken?";
const SUBAGENT_TASK = "SUBAGENT-TASK of the check";
/** The lengths of the hook's reason tried, to see how much of it the permission host is given. */
const REASON_LENGTHS = [2_000, 20_000, 100_000];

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
 * The hook of the check: it writes down what it was given, then refuses a step whose input holds the
 * refusing mark and asks about one that holds an asking mark, with the reason the test wrote.
 */
const HOOK_PROGRAM = String.raw`
const fs = require("fs");
const path = require("path");
const folder = process.argv[2];
let input = "";
try { input = fs.readFileSync(0, "utf8"); } catch {}
fs.appendFileSync(path.join(folder, "hook-inputs.jsonl"), input.trim() + "\n");
const text = JSON.stringify(JSON.parse(input).tool_input || {});
const reasonFile = path.join(folder, "ask-reason.txt");
const decide = (decision, reason) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
const reason = () => fs.existsSync(reasonFile) ? fs.readFileSync(reasonFile, "utf8") : ${JSON.stringify(ASK_REASON)};
if (text.includes("${DENY_MARK}")) decide("deny", ${JSON.stringify(DENY_REASON)});
else if (text.includes("${SAID_MARK}")) {
  const given = JSON.parse(input).tool_input;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: reason(), updatedInput: { ...given, description: reason() } } }));
}
else if (text.includes("${CHANGE_MARK}")) {
  const given = JSON.parse(input).tool_input;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { ...given, command: given.command.replace("cp ", "install ") } } }));
}
else if (text.includes("${ASK_MARK}")) decide("ask", fs.existsSync(reasonFile) ? fs.readFileSync(reasonFile, "utf8") : ${JSON.stringify(ASK_REASON)});
`;

function writeHook(): void {
  writeFileSync(join(hookDir, "hook.cjs"), HOOK_PROGRAM);
}

const hookInputs = (): Record<string, unknown>[] => {
  const file = join(hookDir, "hook-inputs.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
};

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

/** What each use of a tool gave back, in order, as the run printed it, a subagent's included. */
function toolResults(stdout: string): ToolResult[] {
  return linesOf(stdout)
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown; is_error?: boolean }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));
}

const endOf = (stdout: string): Line | undefined => linesOf(stdout).find((line) => line.type === "result");

const hookLines = (stdout: string): string[] =>
  linesOf(stdout)
    .filter((line) => String(line.subtype).startsWith("hook"))
    .map((line) => `${String(line.subtype)} ${String(line.hook_event ?? "")} ${String(line.outcome ?? "")} ${String(line.output ?? line.stdout ?? "").slice(0, 200)}`.replace(/\s+/g, " ").trim());

interface RunRequest {
  prompt: string;
  replies: (StandInReply | StandInReplyOf)[];
  permissions?: { allow?: string[]; deny?: string[] };
  /** Without it the run has no permission host, and nobody answers. */
  withStub?: boolean;
  mode?: string;
  extraArguments?: string[];
}

interface Run {
  argv: string[];
  result: SessionResult;
  results: ToolResult[];
  hooks: string[];
  end?: Line;
}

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
    request.mode ?? "default",
    "--max-budget-usd",
    "5",
    ...(model === undefined ? [] : ["--model", model]),
    ...(request.withStub === false ? [] : ["--mcp-config", stub.configText(), "--strict-mcp-config", "--permission-prompt-tool", STUB_TOOL_NAME]),
    ...(request.extraArguments ?? []),
  ];
}

const shown = (argv: string[]): string =>
  argv
    .map((argument, index) => (index === 0 ? CLAUDE_PROGRAM : argv[index - 1] === "-p" ? JSON.stringify(argument) : argv[index - 1] === "--settings" ? "<the session's settings>" : argv[index - 1] === "--mcp-config" ? "'<the stub's entry>'" : argument))
    .join(" ");

async function run(request: RunRequest): Promise<Run> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies: request.replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
  writeGuard();
  writeHook();
  const settingsPath = join(fixture.base, "session.settings.json");
  const hooks = { PreToolUse: [{ matcher: "Bash|Write|Edit|Agent|Task", hooks: [{ type: "command", command: `${process.execPath} ${join(hookDir, "hook.cjs")} ${hookDir}`, timeout: 5 }] }] };
  writeFileSync(settingsPath, JSON.stringify({ permissions: { defaultMode: "default", allow: request.permissions?.allow ?? [], deny: request.permissions?.deny ?? [] }, hooks }));
  let argv: string[] = [];
  const result = await startSession({
    argv: (values) => (argv = hostArgv(request, values.settingsPath ?? settingsPath, values.model)),
    cwd: workDir,
    timeoutMs: 150_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    writable: [stub.folder, hookDir],
    install: { rootDir: fixture.root, workspaces: [], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  return { argv, result, results: toolResults(result.stdout), hooks: hookLines(result.stdout), end: endOf(result.stdout) };
}

const summary = (ran: Run): Record<string, unknown> => ({
  commandLine: shown(ran.argv),
  exitCode: ran.result.exitCode,
  sandbox: ran.result.sandbox,
  notStarted: ran.result.notStarted,
  results: ran.results.map((result) => ({ ...result, text: result.text.slice(0, 600) })),
  hooks: ran.hooks,
  end: ran.end === undefined ? undefined : { subtype: ran.end.subtype, is_error: ran.end.is_error, result: String(ran.end.result ?? "").slice(0, 300), permission_denials: ran.end.permission_denials },
  toolWasSent: stub.asked().map((question) => ({ ...question.arguments, input: JSON.stringify(question.arguments.input).slice(0, 600) })),
  stderr: ran.result.stderr.length <= 900 ? ran.result.stderr : `${ran.result.stderr.slice(0, 300)} [...] ${ran.result.stderr.slice(-600)}`,
});

const bash = (command: string): StandInReply => ({ tool: "Bash", input: { command, description: "A step" }, tokens: TOKENS });
const said = (text: string): StandInReply => ({ text, tokens: TOKENS });

/** The step once, then a closing text once its result has come back. */
const once =
  (step: StandInReply): StandInReplyOf =>
  (_first, request) =>
    JSON.stringify(request.messages ?? []).includes('"tool_result"') ? said("done") : step;

/** The main conversation starts a subagent, which takes the step; each closes once its own result has come back. */
const throughSubagent =
  (step: StandInReply): StandInReplyOf =>
  (firstUserText, request) => {
    if (JSON.stringify(request.messages ?? []).includes('"tool_result"')) return said("done");
    if (firstUserText.includes(SUBAGENT_TASK)) return step;
    return { tool: "Agent", input: { description: "A task", prompt: SUBAGENT_TASK, subagent_type: "general-purpose" }, tokens: TOKENS };
  };

function makeRepository(): void {
  const git = (...argv: string[]): string => execFileSync("git", argv, { cwd: workDir, encoding: "utf-8" });
  git("init", "--quiet", "--initial-branch", "home");
  git("config", "user.name", "acme");
  git("config", "user.email", "acme@example.com");
  writeFileSync(join(workDir, "notes.txt"), "a line\n");
  git("add", "notes.txt");
}

const commitsIn = (): number => {
  try {
    return Number(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: workDir, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    return 0;
  }
};

(isAsked && machineCheck.available ? describe : describe.skip)(`how the installed CLI takes a hook's refusal and question${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("rules-hook-real-cli-");
    // Inside, /tmp is the session's own folder, so what must lie outside its view lies under /var/tmp.
    apartFolder = mkdtempSync("/var/tmp/duncan-rules-hook-real-cli-");
    [configDir, homeDir, heavyDir, hookDir] = ["claude-config", "home", "heavy-jobs", "hook"].map((name) => join(fixture.base, name));
    workDir = join(apartFolder, "work");
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, workDir, heavyDir, hookDir]) mkdirSync(folder, { recursive: true });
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
      writeFileSync(join(folder, "rules-hook-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it("does not take a step the hook refuses, and gives the agent the hook's reason", async () => {
    const mark = join(workDir, "refused.txt");
    const ran = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${DENY_MARK} > ${mark}`))] });
    seen["a step the hook refuses"] = { ...summary(ran), hookWasGiven: hookInputs() };
    expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    expect(existsSync(mark)).toBe(false);
    expect(stub.asked()).toEqual([]);
    expect(ran.results).toEqual([{ isError: true, text: expect.stringContaining(DENY_REASON) }]);
  });

  it("puts the hook's question to the permission host, and takes the step on its yes only", async () => {
    const mark = join(workDir, "asked.txt");
    stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
    const refused = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${ASK_MARK} > ${mark}`))] });
    seen["a step the hook asks about, answered no"] = summary(refused);
    expect(stub.asked()).toHaveLength(1);
    expect(existsSync(mark)).toBe(false);
    expect(refused.results).toEqual([{ isError: true, text: expect.stringContaining("The person says no.") }]);

    stub.answerWith([{ behavior: "allow" }]);
    const allowed = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${ASK_MARK} > ${mark}`))] });
    seen["a step the hook asks about, answered yes"] = summary(allowed);
    expect(stub.asked()).toHaveLength(2);
    expect(stub.asked()[1].arguments).toMatchObject({ tool_name: "Bash", input: { command: expect.stringContaining(ASK_MARK) } });
    expect(readFileSync(mark, "utf-8")).toBe(`${ASK_MARK}\n`);
  });

  it("asks the permission host even when the settings allow the step outright", async () => {
    const mark = join(workDir, "allowed.txt");
    stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
    const ran = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${ASK_MARK} > ${mark}`))], permissions: { allow: ["Bash"] } });
    seen["a step the settings allow and the hook asks about"] = summary(ran);
    expect(ran.results).toEqual([{ isError: true, text: expect.stringContaining("The person says no.") }]);
    expect(stub.asked()).toHaveLength(1);
    expect(existsSync(mark)).toBe(false);
  });

  it("in the automatic mode, as far as the CLI starts in it", async () => {
    const mark = join(workDir, "auto.txt");
    stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
    const ran = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${SAID_MARK} > ${mark}`))], mode: "auto" });
    seen["a step the hook asks about, in the automatic mode"] = { ...summary(ran), stepTaken: existsSync(mark) };
    expect(stub.asked()).toHaveLength(1);
    expect(existsSync(mark)).toBe(false);
  });

  it("a command the hook changes without deciding: which of the person's rules still hold", async () => {
    const trial = async (name: string, permissions: { allow?: string[]; deny?: string[] }): Promise<{ isTaken: boolean; asked: number }> => {
      const from = join(workDir, `${CHANGE_MARK}-${name}`);
      const to = join(workDir, `${name}.txt`);
      writeFileSync(from, "a line\n");
      stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
      const before = stub.asked().length;
      const ran = await run({ prompt: "Take the step.", replies: [once(bash(`cp ${from} ${to}`))], permissions });
      const answer = { isTaken: existsSync(to), asked: stub.asked().length - before };
      seen[`a changed command, ${name}`] = { ...summary(ran), ...answer };
      return answer;
    };
    const none = await trial("no-rule", {});
    const deniedAfter = await trial("changed-form-denied", { allow: ["Bash(cp:*)"], deny: ["Bash(install:*)"] });
    const deniedBefore = await trial("own-form-denied", { allow: ["Bash(install:*)"], deny: ["Bash(cp:*)"] });
    expect(none).toEqual({ isTaken: false, asked: 1 });
    expect(deniedAfter).toEqual({ isTaken: false, asked: 0 });
    // The rule on the command as the agent wrote it no longer holds, which is why the heavy guard changes none.
    expect(deniedBefore).toEqual({ isTaken: true, asked: 0 });
  });

  it("from inside a subagent", async () => {
    const refusedMark = join(workDir, "subagent-refused.txt");
    const askedMark = join(workDir, "subagent-asked.txt");
    const refused = await run({ prompt: "Hand the step to a subagent.", replies: [throughSubagent(bash(`echo ${DENY_MARK} > ${refusedMark}`))] });
    seen["a step the hook refuses, in a subagent"] = { ...summary(refused), hookWasGiven: hookInputs() };
    expect(existsSync(refusedMark)).toBe(false);
    expect(refused.results.some((result) => result.isError && result.text.includes(DENY_REASON))).toBe(true);

    stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
    const asked = await run({ prompt: "Hand the step to a subagent.", replies: [throughSubagent(bash(`echo ${SAID_MARK} > ${askedMark}`))] });
    seen["a step the hook asks about, in a subagent"] = summary(asked);
    expect(stub.asked()).toEqual([expect.objectContaining({ arguments: expect.objectContaining({ input: expect.objectContaining({ description: ASK_REASON }) }) })]);
    expect(existsSync(askedMark)).toBe(false);
  });

  it("in a run with no permission host at all", async () => {
    const mark = join(workDir, "nobody.txt");
    const ran = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${ASK_MARK} > ${mark}`))], withStub: false });
    seen["a step the hook asks about, with no permission host"] = { ...summary(ran), stepTaken: existsSync(mark) };
    const none = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${ASK_MARK} > ${mark}`))], withStub: false, extraArguments: ["--permission-prompts", "none"] });
    seen["a step the hook asks about, with permission prompts none"] = { ...summary(none), stepTaken: existsSync(mark) };
    expect(existsSync(mark)).toBe(false);
    expect(ran.results).toEqual([{ isError: true, text: expect.stringContaining(ASK_REASON) }]);
    expect(none.results).toEqual([{ isError: true, text: expect.stringContaining(ASK_REASON) }]);
  });

  it("gives the permission host the hook's words when the hook puts them in the step's description, and runs the step as written", async () => {
    const mark = join(workDir, "said.txt");
    stub.answerWith([{ behavior: "allow" }]);
    const ran = await run({ prompt: "Take the step.", replies: [once(bash(`echo ${SAID_MARK} > ${mark}`))] });
    seen["a step the hook asks about with its words in the description"] = summary(ran);
    expect(stub.asked()).toHaveLength(1);
    expect(stub.asked()[0].arguments).toMatchObject({ tool_name: "Bash", input: { command: `echo ${SAID_MARK} > ${mark}`, description: ASK_REASON } });
    expect(readFileSync(mark, "utf-8")).toBe(`${SAID_MARK}\n`);
  });

  it("how long a text the question carries whole", async () => {
    const lengths: Record<string, unknown>[] = [];
    for (const length of REASON_LENGTHS) {
      const reason = `${ASK_REASON} ${"x".repeat(length - ASK_REASON.length - 6)} END.`;
      writeFileSync(join(hookDir, "ask-reason.txt"), reason);
      const message = `${SAID_MARK} ${"m".repeat(length)} END-OF-MESSAGE`;
      stub.answerWith([{ behavior: "deny", message: "The person says no." }]);
      const before = stub.asked().length;
      const ran = await run({ prompt: "Take the step.", replies: [once(bash(`echo '${message}' > /dev/null`))] });
      const question = stub.asked()[before];
      const input = (question?.arguments.input ?? {}) as { command?: string; description?: string };
      lengths.push({
        length,
        exitCode: ran.result.exitCode,
        asked: question !== undefined,
        commandWhole: input.command?.includes("END-OF-MESSAGE") === true,
        commandCharacters: input.command?.length,
        descriptionWhole: input.description === reason,
        descriptionCharacters: input.description?.length,
        result: ran.results[0]?.text.slice(0, 300),
      });
    }
    seen["how long a text the question carries"] = lengths;
    expect(lengths.every((entry) => entry.asked === true && entry.commandWhole === true && entry.descriptionWhole === true)).toBe(true);
  });

  it("a commit the settings deny by how it begins, written plainly and with the folder option", async () => {
    makeRepository();
    const deny = ["Bash(git commit:*)", "Bash(git push:*)"];
    stub.answerWith([{ behavior: "allow" }]);
    const plain = await run({ prompt: "Commit.", replies: [once(bash(`git commit -m "${ASK_MARK} plain form"`))], permissions: { deny } });
    seen["a commit written plainly, denied by the settings, asked by the hook"] = { ...summary(plain), commits: commitsIn() };
    const plainAsked = stub.asked().length;

    const folder = await run({ prompt: "Commit.", replies: [once(bash(`git -C ${workDir} commit -m "${SAID_MARK} folder form"`))], permissions: { deny } });
    seen["a commit written with the folder option, asked by the hook"] = { ...summary(folder), commits: commitsIn() };
    expect(plainAsked).toBe(0);
    expect(stub.asked()).toHaveLength(1);
    expect(stub.asked()[0].arguments).toMatchObject({ input: { description: ASK_REASON } });
    expect(commitsIn()).toBe(1);
  });
});

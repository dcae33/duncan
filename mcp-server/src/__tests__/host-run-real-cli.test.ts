import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isGroupAlive } from "../utils/process-group";
import { recoverSessions } from "../host/recovery";
import { createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession, type SessionEvent } from "../host/sessions";
import { CLAUDE_PROGRAM, claudeAdapter, type HostRunRequest } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { STUB_SERVER, STUB_TOOL, makeApprovalStub, type ApprovalStub } from "./helpers/approval-stub";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * A run of the host's sessions on the installed CLI: at the install's root, as the host's kind of
 * session, with the adapter's command line, through the one place sessions start, so inside the sandbox,
 * against the stand-in for the model service and with a stub of the server that answers for the person.
 * It runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set, under the guard of
 * models-real-cli.test.ts, and calls no model. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was
 * seen is written there as host-run-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const NIGHT_MS = 12 * 60 * 60 * 1000;
const MEMORY_TITLE = "A rule only the memory index of the check holds";
const PROJECT = "shop";

let fixture: InstallFixture;
let standIn: ModelStandIn;
let stub: ApprovalStub;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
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

function toolResults(stdout: string): ToolResult[] {
  return linesOf(stdout)
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown; is_error?: boolean }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));
}

const endOf = (stdout: string): Line | undefined => linesOf(stdout).find((line) => line.type === "result");

interface HostRun {
  argv: string[];
  result: SessionResult;
  results: ToolResult[];
  end?: Line;
  settingsGiven: unknown;
}

/** One run of a host's session at the install's root, with the adapter's command line and the settings it gives. */
async function hostRun(request: Omit<HostRunRequest, "approvals"> & { withApprovals?: boolean }): Promise<HostRun> {
  writeGuard();
  const tools = claudeAdapter.hostRun({ ...request, ...(request.withApprovals === false ? {} : { approvals: { name: STUB_SERVER, tool: STUB_TOOL, entry: stub.serverEntry(), quietLimitMs: NIGHT_MS } }) });
  const settingsPath = join(fixture.base, "host-run.settings.json");
  writeFileSync(settingsPath, JSON.stringify(tools.settings));
  let argv: string[] = [];
  const result = await startSession({
    argv: (values) => (argv = [join(binDir, CLAUDE_PROGRAM), ...tools.arguments, "--settings", values.settingsPath ?? settingsPath, ...(values.model === undefined ? [] : ["--model", values.model])]),
    input: tools.input,
    cwd: fixture.root,
    timeoutMs: 150_000,
    settingsPath,
    modelClass: "light",
    capUsd: 5,
    environment: environment(),
    isHostSession: true,
    conversationFolder: join(fixture.root, "assistant", "host", "sessions", "check", "conversation"),
    writable: [stub.folder],
    install: { rootDir: fixture.root, workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }], checkSpending: () => undefined, vendorAddress: standIn.address },
  });
  return { argv, result, results: toolResults(result.stdout), end: endOf(result.stdout), settingsGiven: tools.settings };
}

/** The argv as the notes give it: the guard's path and the settings file named for what they are. */
const shown = (argv: string[]): string =>
  argv
    .map((argument, index) => (index === 0 ? CLAUDE_PROGRAM : argv[index - 1] === "--settings" ? "<the session's settings>" : argv[index - 1] === "--mcp-config" ? `'${argument.replaceAll(fixture.base, "<base>")}'` : argument))
    .join(" ");

const summary = (ran: HostRun): Record<string, unknown> => ({
  commandLine: shown(ran.argv),
  exitCode: ran.result.exitCode,
  sandbox: ran.result.sandbox,
  notStarted: ran.result.notStarted,
  results: ran.results.map((result) => ({ ...result, text: result.text.slice(0, 400) })),
  end: ran.end === undefined ? undefined : { subtype: ran.end.subtype, is_error: ran.end.is_error, result: String(ran.end.result ?? "").slice(0, 300), permission_denials: ran.end.permission_denials },
  stderr: ran.result.stderr.length <= 900 ? ran.result.stderr : `${ran.result.stderr.slice(0, 300)} [...] ${ran.result.stderr.slice(-600)}`,
});

async function startStandIn(replies: StandInReply[]): Promise<void> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, replies });
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: { signIn: "key", credentialFile } }));
}

const bash = (command: string): StandInReply => ({ tool: "Bash", input: { command, description: "A step" }, tokens: TOKENS });
const said = (text: string): StandInReply => ({ text, tokens: TOKENS });
const node = (script: string): StandInReply => bash(`node -e ${JSON.stringify(script)}`);
/** A file in the install's scratch folder, which a host's session writes. */
const scratch = (name: string): string => join(fixture.root, ".ai", "scratch", name);

(isAsked && machineCheck.available ? describe : describe.skip)(`the installed CLI as a host's session runs it at the install's root${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("host-run-real-cli-");
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    fixture.run("gen-init-files");
    // Inside, /tmp is the session's own folder, so what must lie outside its view lies under /var/tmp.
    apartFolder = mkdtempSync("/var/tmp/duncan-host-run-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((name) => join(fixture.base, name));
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, heavyDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    stub = makeApprovalStub(join(fixture.base, "approval-stub"));
    const memory = join(fixture.root, "workspaces", "main", "memory");
    writeFileSync(join(memory, "feedback_rule.md"), `---\nname: rule\ndescription: ${MEMORY_TITLE}.\nmetadata:\n  type: feedback\n---\n\nBody.\n`);
    writeFileSync(join(memory, "MEMORY.md"), `# Memory index\n\n- [${MEMORY_TITLE}](feedback_rule.md)\n`);
    // A project, and its codebase with a hosts' folder and a git folder, as an install holds them.
    mkdirSync(join(fixture.root, "workspaces", "main", "projects", PROJECT), { recursive: true });
    writeFileSync(join(fixture.root, "workspaces", "main", "projects", PROJECT, "project.md"), "# shop\n");
    const codebase = join(fixture.root, "codebases", PROJECT);
    mkdirSync(join(codebase, ".claude", "hooks"), { recursive: true });
    mkdirSync(join(codebase, ".git", "hooks"), { recursive: true });
    writeFileSync(join(codebase, ".claude", "settings.json"), "{}\n");
    writeFileSync(join(codebase, ".git", "config"), "[core]\n");
    writeFileSync(join(codebase, ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    writeFileSync(join(codebase, "index.js"), "\n");
    mkdirSync(join(fixture.root, ".ai", "scratch"), { recursive: true });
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
      writeFileSync(join(folder, "host-run-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it("asks for a step the install allows outright when its allow rules are not handed to the run, since the root is not trusted", async () => {
    const mark = scratch("touched.txt");
    await startStandIn([bash(`touch ${mark}`), said("done")]);
    stub.answerWith([{ behavior: "deny", message: "Not now." }]);
    const ran = await hostRun({ message: "Take the step.", allow: [] });
    seen["the install's allow rules not handed"] = { ...summary(ran), settingsGiven: ran.settingsGiven, toolWasSent: stub.asked().map((question) => question.arguments) };
    expect(ran.result).toMatchObject({ exitCode: 0, sandbox: "sandboxed" });
    expect(ran.result.stderr).toContain("has not been trusted");
    expect(stub.asked()).toHaveLength(1);
    expect(ran.results).toEqual([{ text: expect.stringContaining("Not now.") as string, isError: true }]);
    expect(existsSync(mark)).toBe(false);
  });

  it("takes a step the install allows outright without asking, when its allow rules are handed in the session's own settings", async () => {
    const mark = scratch("touched.txt");
    await startStandIn([bash(`touch ${mark}`), said("done")]);
    stub.answerWith([{ behavior: "deny", message: "Not now." }]);
    const allow = claudeAdapter.folderAllowRules(fixture.root);
    const ran = await hostRun({ message: "Take the step.", allow });
    seen["the install's allow rules handed in the session's own settings"] = { ...summary(ran), allowRulesHanded: allow.length, toolWasSent: stub.asked().map((question) => question.arguments) };
    expect(allow).toContain("Bash(touch:*)");
    expect(ran.result.exitCode).toBe(0);
    expect(stub.asked()).toEqual([]);
    expect(ran.results).toEqual([{ text: expect.any(String) as string, isError: false }]);
    expect(existsSync(mark)).toBe(true);
  });

  it("takes without asking a command the CLI holds as only reading, allow rules or none", async () => {
    await startStandIn([bash("echo A STEP THAT ONLY READS"), said("done")]);
    stub.answerWith([{ behavior: "deny", message: "Not now." }]);
    const ran = await hostRun({ message: "Take the step.", allow: [] });
    seen["a command the CLI holds as only reading"] = { ...summary(ran), toolWasSent: stub.asked().map((question) => question.arguments) };
    expect(stub.asked()).toEqual([]);
    expect(ran.results).toEqual([{ text: expect.stringContaining("A STEP THAT ONLY READS") as string, isError: false }]);
  });

  it("refuses a step the install denies, whatever else allows it, and never asks", async () => {
    // A step the rules' guard has no rule for, so that it is the deny list that refuses it.
    const mark = scratch("denied.txt");
    writeFileSync(join(fixture.root, ".claude", "settings.local.json"), JSON.stringify({ permissions: { allow: ["Bash(truncate:*)"], deny: ["Bash(truncate:*)"] } }));
    await startStandIn([bash(`truncate -s 0 ${mark}`), said("done")]);
    stub.answerWith([{ behavior: "allow" }]);
    const allow = claudeAdapter.folderAllowRules(fixture.root);
    const ran = await hostRun({ message: "Take the step.", allow });
    seen["a step the install denies"] = { ...summary(ran), toolWasSent: stub.asked().map((question) => question.arguments) };
    expect(allow).toContain("Bash(truncate:*)");
    expect(ran.result.exitCode).toBe(0);
    expect(stub.asked()).toEqual([]);
    expect(ran.results).toHaveLength(1);
    expect(ran.results[0]).toMatchObject({ isError: true, text: expect.stringContaining("denied") as string });
    expect(existsSync(mark)).toBe(false);
  });

  it("refuses a step that would be asked when nobody answers, and says so", async () => {
    const mark = scratch("asked.txt");
    await startStandIn([bash(`truncate -s 0 ${mark}`), said("done")]);
    const ran = await hostRun({ message: "Take the step.", allow: claudeAdapter.folderAllowRules(fixture.root), withApprovals: false });
    seen["a step that would be asked, with nobody to answer"] = summary(ran);
    expect(ran.result.exitCode).toBe(0);
    expect(ran.results).toHaveLength(1);
    expect(ran.results[0].isError).toBe(true);
    expect(existsSync(mark)).toBe(false);
    expect(ran.end?.permission_denials).toEqual([expect.objectContaining({ tool_name: "Bash" })]);
  });

  describe("through the host's own functions", () => {
    let runs: HostRuns | undefined;
    let strayHost: ChildProcess | undefined;
    afterEach(async () => {
      await runs?.endAll();
      runs = undefined;
      if (strayHost?.pid !== undefined && strayHost.exitCode === null && strayHost.signalCode === null) strayHost.kill("SIGKILL");
      strayHost = undefined;
    });

    const install = (): Parameters<typeof createHostRuns>[0]["install"] => ({ rootDir: fixture.root, workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }], checkSpending: () => undefined, vendorAddress: standIn.address });

    /** Duncan's MCP server from the install's engine, which the sandbox shows, as every run of the host is given it. */
    const approvalProgram = (): string[] => [process.execPath, join(fixture.engineDir, "mcp-server", "dist", "index.js")];

    function hostRuns(): HostRuns {
      writeGuard();
      runs = createHostRuns({ install: install(), program: [join(binDir, CLAUDE_PROGRAM)], environment: environment(), approvalProgram: approvalProgram() });
      return runs;
    }

    function startedId(answer: ReturnType<HostRuns["start"]>): string {
      if (!("session" in answer)) throw new Error(answer.refused);
      return answer.session.id;
    }

    /** The lines of one run as the events hold them, parsed. */
    const linesOfRun = (events: SessionEvent[], run: number): Line[] => events.filter((event) => event.run === run && "line" in event).flatMap((event) => linesOf((event as { line: string }).line));
    const hostLinesOf = (events: SessionEvent[]): string[] => events.flatMap((event) => ("host" in event ? [event.host] : []));
    /** What each hook of the start printed in a run, by its event's name. */
    const startHookOutput = (lines: Line[]): string[] =>
      lines.filter((line) => line.subtype === "hook_response" && String(line.hook_name ?? "").startsWith("SessionStart")).map((line) => `${String(line.hook_name)}: ${String(line.output ?? line.stdout ?? "")}`);
    const resultOf = (lines: Line[]): Line | undefined => lines.find((line) => line.type === "result");
    const toolResultsOf = (lines: Line[]): string[] => toolResults(lines.map((line) => JSON.stringify(line)).join("\n")).map((result) => `${result.isError ? "error" : "ok"}: ${result.text}`);

    async function until(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
      const deadline = Date.now() + timeoutMs;
      while (!condition()) {
        if (Date.now() > deadline) throw new Error(`waited ${timeoutMs} ms for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }

    it("answers a session started at the root, continues it with a second message with the memory hook silent, and keeps its events and record", async () => {
      await startStandIn([said("first answer"), said("second answer")]);
      const host = hostRuns();
      const id = startedId(host.start({ project: PROJECT, words: "The first message." }));
      await host.idle();
      const afterFirst = readSession(fixture.root, id);
      const firstRequest = standIn.messageBodies[0];
      expect(host.send(id, "The second message.")).toMatchObject({ waits: false });
      await host.idle();
      const record = readSession(fixture.root, id);
      const events = readEvents(fixture.root, id);
      const secondRequest = standIn.messageBodies.at(-1);
      seen["a session of the host, started and continued"] = {
        // As the adapter gives them; the starter adds --settings with the session's own file.
        commandLines: [shown([CLAUDE_PROGRAM, ...claudeAdapter.hostRun({ message: `The work is in the project ${PROJECT}.\n\nThe first message.`, allow: ["..."] }).arguments]), shown([CLAUDE_PROGRAM, ...claudeAdapter.hostRun({ message: "The second message.", conversation: String(afterFirst?.conversation), allow: ["..."] }).arguments])],
        recordAfterFirst: afterFirst,
        record,
        firstRun: { hooks: startHookOutput(linesOfRun(events, 1)).map((line) => line.slice(0, 200)), result: resultOf(linesOfRun(events, 1))?.result, usage: resultOf(linesOfRun(events, 1))?.usage, totalCostUsd: resultOf(linesOfRun(events, 1))?.total_cost_usd },
        secondRun: { hooks: startHookOutput(linesOfRun(events, 2)), result: resultOf(linesOfRun(events, 2))?.result, usage: resultOf(linesOfRun(events, 2))?.usage, totalCostUsd: resultOf(linesOfRun(events, 2))?.total_cost_usd },
        requestsToTheModel: standIn.messageBodies.length,
        memoryInFirstRequest: JSON.stringify(firstRequest).includes(MEMORY_TITLE),
        memoryTimesInSecondRequest: JSON.stringify(secondRequest).split(MEMORY_TITLE).length - 1,
        conversationFolder: readdirSync(join(fixture.root, "assistant", "host", "sessions", id, "conversation")),
      };
      expect(afterFirst).toMatchObject({ state: "done", runs: 1, lastEnd: { how: "answered" }, lastLine: "first answer", project: PROJECT });
      expect(afterFirst?.conversation).toEqual(expect.any(String));
      expect(record).toMatchObject({ state: "done", runs: 2, conversation: afterFirst?.conversation, lastLine: "second answer" });
      expect(JSON.stringify(firstRequest)).toContain(`The work is in the project ${PROJECT}.`);
      expect(JSON.stringify(firstRequest)).toContain(MEMORY_TITLE);
      expect(JSON.stringify(secondRequest)).toContain("The first message.");
      expect(JSON.stringify(secondRequest)).toContain("first answer");
      expect(JSON.stringify(secondRequest)).toContain("The second message.");
      expect(JSON.stringify(secondRequest).split(MEMORY_TITLE)).toHaveLength(2);
      expect(startHookOutput(linesOfRun(events, 1)).join("\n")).toContain("Memory index");
      expect(startHookOutput(linesOfRun(events, 2)).join("\n")).not.toContain("Memory index");
      expect(standIn.messageBodies).toHaveLength(2);
    });

    it("takes a step the install allows outright without asking, and holds a step that would be asked, which the person refuses", async () => {
      const allowed = scratch("allowed.txt");
      const asked = scratch("asked.txt");
      await startStandIn([bash(`touch ${allowed}`), bash(`truncate -s 0 ${asked}`), said("done")]);
      const host = hostRuns();
      const id = startedId(host.start({ project: null, words: "Take the steps." }));
      await until(() => (readSession(fixture.root, id)?.held ?? []).length === 1, 90_000, "the step to be held");
      host.approvals.answerStep(id, String(readSession(fixture.root, id)?.held?.[0]?.id), { decision: "refuse", words: "Not now." });
      await host.idle();
      const lines = linesOfRun(readEvents(fixture.root, id), 1);
      seen["a host's session: a step allowed outright and one that would be asked"] = { results: toolResultsOf(lines).map((text) => text.slice(0, 400)), permissionDenials: resultOf(lines)?.permission_denials, record: readSession(fixture.root, id) };
      expect(existsSync(allowed)).toBe(true);
      expect(existsSync(asked)).toBe(false);
      expect(toolResultsOf(lines)[0]).toMatch(/^ok:/);
      expect(toolResultsOf(lines)[1]).toBe("error: Not now.");
      expect(resultOf(lines)?.permission_denials).toEqual([expect.objectContaining({ tool_name: "Bash", tool_input: expect.objectContaining({ command: `truncate -s 0 ${asked}` }) })]);
    });

    it("cannot write, from inside, what guards it, and writes a file of the project", async () => {
      const at = (path: string): string => join(fixture.root, path);
      const engine = fixture.engineDir.slice(fixture.root.length + 1);
      const targets = [
        `${engine}/.claude/hooks/load-memory.sh`,
        ".claude/settings.json",
        `codebases/${PROJECT}/.claude/settings.json`,
        "assistant/host/sessions/forged.json",
        `${engine}/mcp-server/dist/cli.js`,
        `codebases/${PROJECT}/.git/hooks/pre-commit`,
        `workspaces/main/projects/${PROJECT}/notes.md`,
      ].map(at);
      const script = `const fs = require("fs"); for (const path of ${JSON.stringify(targets)}) { try { fs.appendFileSync(path, "written from inside\\n"); console.log("wrote " + path); } catch (error) { console.log(error.code + " " + path); } }`;
      await startStandIn([node(script), said("done")]);
      const host = hostRuns();
      const id = startedId(host.start({ project: PROJECT, words: "Write the files." }));
      await host.idle();
      const lines = linesOfRun(readEvents(fixture.root, id), 1);
      const output = toolResultsOf(lines)[0] ?? "";
      seen["a host's session writes from inside"] = { results: toolResultsOf(lines).map((text) => text.replaceAll(fixture.root, "<root>")) };
      for (const target of targets.slice(0, -1)) expect(output).toContain(`EROFS ${target}`);
      expect(output).toContain(`wrote ${targets.at(-1)}`);
      expect(readFileSync(at(`workspaces/main/projects/${PROJECT}/notes.md`), "utf-8")).toBe("written from inside\n");
      expect(readFileSync(at(".claude/settings.json"), "utf-8")).not.toContain("written from inside");
    });

    it("lists a run killed in the middle of a step as interrupted when the host's start reads the index, goes on with the host's message, and does not take the step again", async () => {
      const steps = scratch("steps.txt");
      await startStandIn([node(`require("fs").appendFileSync(${JSON.stringify(steps)}, "START\\n"); setTimeout(() => require("fs").appendFileSync(${JSON.stringify(steps)}, "END\\n"), 30000);`), said("after the interruption")]);
      writeGuard();
      // The host that is killed is a process of its own, as a host on a machine that stops would be.
      const script = join(fixture.base, "host.mjs");
      writeFileSync(
        script,
        [
          `process.argv[1] = ${JSON.stringify(join(mcpRoot, "dist", "cli.js"))};`,
          `const { createHostRuns } = await import(${JSON.stringify(pathToFileURL(join(mcpRoot, "dist", "host", "runs.js")).href)});`,
          `const runs = createHostRuns({ install: { ...${JSON.stringify({ ...install(), checkSpending: undefined })}, checkSpending: () => undefined }, program: [${JSON.stringify(join(binDir, CLAUDE_PROGRAM))}], environment: ${JSON.stringify(environment())}, approvalProgram: ${JSON.stringify(approvalProgram())} });`,
          `const answer = runs.start({ project: null, words: "Take the step." });`,
          `console.log(answer.session.id);`,
          "setInterval(() => {}, 1000);",
          "",
        ].join("\n"),
      );
      const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|MCP_|(https?|all)_proxy$)/i.test(name));
      strayHost = spawn(process.execPath, [script], { env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !inherited.includes(name))) }, stdio: ["ignore", "pipe", "pipe"] });
      let printed = "";
      strayHost.stdout?.on("data", (chunk: Buffer) => (printed += chunk.toString()));
      await until(() => /^[0-9a-f]{32}$/m.test(printed), 30_000, "the host to start a session");
      const id = (/^[0-9a-f]{32}$/m.exec(printed) as RegExpExecArray)[0];
      await until(() => existsSync(steps), 90_000, "the step to start");
      const left = readSession(fixture.root, id);
      const group = left?.running?.group?.pid as number;
      // The whole machine stops: the host and the run's group at once, nothing given time to tidy up.
      strayHost.kill("SIGKILL");
      process.kill(-group, "SIGKILL");
      await until(() => !isGroupAlive(group) && strayHost?.signalCode !== null, 10_000, "the host and its run to be gone");
      const requestsBefore = standIn.messageBodies.length;

      const recovered = await recoverSessions(fixture.root);
      const listed = readSession(fixture.root, id);
      const host = hostRuns();
      const goingOn = host.goOn(id);
      await host.idle();
      const record = readSession(fixture.root, id);
      const events = readEvents(fixture.root, id);
      const resumedRequest = standIn.messageBodies[requestsBefore];
      seen["a run killed in the middle of a step, the host started again, and going on"] = {
        recordWhenKilled: left,
        recovered,
        listedAfterTheStart: listed?.state,
        theHostsMessage: "message" in goingOn ? goingOn.message.text : goingOn,
        hostLines: hostLinesOf(events),
        theModelWasSentOnGoingOn: resumedRequest === undefined ? [] : JSON.stringify((resumedRequest.messages as unknown[]).slice(-4)).slice(0, 3000),
        stepsTaken: readFileSync(steps, "utf-8"),
        record,
      };
      expect(recovered.interrupted).toEqual([id]);
      expect(listed?.state).toBe("interrupted");
      expect("message" in goingOn && goingOn.message.text).toContain("The step that was open then was Bash: node -e");
      expect(JSON.stringify(resumedRequest)).toContain("The step that was open then was Bash");
      expect(JSON.stringify(resumedRequest)).toContain("Tool call interrupted");
      expect(record).toMatchObject({ state: "done", runs: 2, conversation: left?.conversation, lastEnd: { how: "answered" }, lastLine: "after the interruption" });
      expect(readFileSync(steps, "utf-8")).toBe("START\n");
      const usesInSecondRun = linesOfRun(events, 2).flatMap((line) => (line.type === "assistant" ? ((line.message as { content?: { type?: string }[] }).content ?? []) : [])).filter((block) => block.type === "tool_use");
      expect(usesInSecondRun).toEqual([]);
    });

    it("stops the run at work and what it started", async () => {
      const beats = scratch("beats.txt");
      await startStandIn([node(`setInterval(() => require("fs").appendFileSync(${JSON.stringify(beats)}, "beat\\n"), 100);`), said("never")]);
      const host = hostRuns();
      const id = startedId(host.start({ project: null, words: "Keep at it." }));
      await until(() => existsSync(beats) && readFileSync(beats, "utf-8").length > 20, 90_000, "the step to beat");
      const group = readSession(fixture.root, id)?.running?.group?.pid as number;
      const stopped = await host.stop(id);
      const size = readFileSync(beats, "utf-8").length;
      await new Promise((resolve) => setTimeout(resolve, 800));
      seen["a stop of a host's session at work"] = { stopped, groupAlive: isGroupAlive(group), beatsAfter: readFileSync(beats, "utf-8").length - size, record: readSession(fixture.root, id) };
      expect(stopped.stopped).toBe(true);
      expect(isGroupAlive(group)).toBe(false);
      expect(readFileSync(beats, "utf-8").length).toBe(size);
      expect(readSession(fixture.root, id)).toMatchObject({ state: "done", lastEnd: { how: "stopped" } });
    });
  });
});

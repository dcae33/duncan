import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isGroupAlive } from "../benchmark/process-group";
import { askingFoldersOf, readAnswer } from "../host/asking";
import { recoverSessions } from "../host/recovery";
import { createHostRuns, type HostRuns } from "../host/runs";
import { readEvents, readSession, sessionFolder, type HostSessionRecord, type SessionEvent } from "../host/sessions";
import { CLAUDE_PROGRAM } from "../models/claude-adapter";
import * as keyKeeper from "../models/key-keeper";
import type { SpendingAnswer } from "../models/spending";
import { makeInstallFixture, mcpRoot, type InstallFixture } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn, type StandInReply } from "./helpers/model-stand-in";
import { machineCheck } from "./helpers/sandbox-fixture";

/**
 * The approvals of the host's sessions on the installed CLI: every run through the host's own functions,
 * at the install's root, inside the sandbox, against the stand-in for the model service, with the
 * approval tool of Duncan's own MCP server as the install's engine carries it. It runs only when asked
 * for by hand, with DUNCAN_REAL_CLI_CHECK set, under the guard of models-real-cli.test.ts, and calls no
 * model. With DUNCAN_REAL_CLI_REPORTS naming a folder, what was seen is written there as
 * host-approvals-real-cli.json.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-approvals-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const GUARD_FAILED = 97;
const QUIET_LIMIT_OF_THE_CHECK_MS = 2000;
const LATE_ANSWER_MS = 45_000;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let configDir: string;
let homeDir: string;
let binDir: string;
let heavyDir: string;
let apartFolder: string;
let credentialFile: string;
let runs: HostRuns | undefined;
let strayHost: ChildProcess | undefined;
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
      // The caps the runs were given, in the scratch folder a host's session writes; the arguments hold no secret, as the demands above make sure.
      `for argument in "$@"; do printf '%s\\n' "$argument"; done | grep -A1 -x -- --max-budget-usd | tail -n 1 >> "${join(fixture.root, ".ai", "scratch", "caps.log")}"`,
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

function environment(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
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
    ...extra,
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
const parsedLines = (text: string): Line[] =>
  text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Line];
    } catch {
      return [];
    }
  });

/** The lines of one run as the events hold them, parsed. */
const linesOfRun = (events: SessionEvent[], run: number): Line[] => events.filter((event) => event.run === run && "line" in event).flatMap((event) => parsedLines((event as { line: string }).line));
const hostLinesOf = (events: SessionEvent[]): string[] => events.flatMap((event) => ("host" in event ? [event.host] : []));
const resultOf = (lines: Line[]): Line | undefined => lines.find((line) => line.type === "result");

function toolResultsOf(lines: Line[]): { text: string; isError: boolean }[] {
  return lines
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown; is_error?: boolean }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => ({ text: typeof block.content === "string" ? block.content : JSON.stringify(block.content), isError: block.is_error === true }));
}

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
/** A step no rule of the install allows and the CLI does not hold as only reading, so it is asked. */
const askedStep = (file: string): StandInReply => bash(`truncate -s 5 ${file}`);

/** The command that starts Duncan's MCP server from the install's engine, which the sandbox shows. */
const approvalProgram = (): string[] => [process.execPath, join(fixture.engineDir, "mcp-server", "dist", "index.js")];

const install = (checkSpending: () => string | undefined | SpendingAnswer = () => undefined): Parameters<typeof createHostRuns>[0]["install"] => ({
  rootDir: fixture.root,
  workspaces: [{ name: "main", dir: join(fixture.root, "workspaces", "main") }],
  checkSpending,
  vendorAddress: standIn.address,
});

function hostRuns(given: { environment?: NodeJS.ProcessEnv; checkSpending?: () => string | undefined | SpendingAnswer } = {}): HostRuns {
  writeGuard();
  runs = createHostRuns({ install: install(given.checkSpending), program: [join(binDir, CLAUDE_PROGRAM)], environment: environment(given.environment), approvalProgram: approvalProgram() });
  return runs;
}

function startedId(answer: ReturnType<HostRuns["start"]>): string {
  if (!("session" in answer)) throw new Error(answer.refused);
  return answer.session.id;
}

async function until(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`waited ${timeoutMs} ms for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const record = (id: string): HostSessionRecord | undefined => readSession(fixture.root, id);
const heldIds = (id: string): string[] => record(id)?.held?.map((step) => step.id) ?? [];
const withRoot = (text: string): string => text.replaceAll(fixture.root, "<root>");

/** What a run of the check saw, for the notes: the command line, what the person was asked, the agent was told, and the record. */
function summary(id: string, run = 1): Record<string, unknown> {
  const events = readEvents(fixture.root, id);
  const lines = linesOfRun(events, run);
  const end = resultOf(lines);
  const init = lines.find((line) => line.type === "system" && line.subtype === "init");
  return {
    tools: init === undefined ? undefined : { permissionMode: init.permissionMode, mcpServers: init.mcp_servers },
    hostLines: hostLinesOf(events).map(withRoot),
    toolResults: toolResultsOf(lines).map((result) => ({ ...result, text: withRoot(result.text).slice(0, 600) })),
    end: end === undefined ? undefined : { subtype: end.subtype, is_error: end.is_error, result: withRoot(String(end.result ?? "")).slice(0, 300), total_cost_usd: end.total_cost_usd, permission_denials: end.permission_denials },
    record: JSON.parse(withRoot(JSON.stringify(record(id)))) as unknown,
  };
}

(isAsked && machineCheck.available ? describe : describe.skip)(`the approvals of the host's sessions on the installed CLI${machineCheck.available ? "" : ` (skipped: ${machineCheck.reason})`}`, () => {
  jest.setTimeout(300_000);

  beforeEach(async () => {
    fixture = await makeInstallFixture("host-approvals-real-cli-");
    await fixture.addBuiltCommand();
    copyRuntimePackages(fixture.engineDir);
    fixture.run("gen-init-files");
    // Inside, /tmp is the session's own folder, so what must lie outside its view lies under /var/tmp.
    apartFolder = mkdtempSync("/var/tmp/duncan-host-approvals-real-cli-");
    [configDir, homeDir, heavyDir] = ["claude-config", "home", "heavy-jobs"].map((name) => join(fixture.base, name));
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir, heavyDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(apartFolder, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    mkdirSync(join(fixture.root, ".ai", "scratch"), { recursive: true });
  });

  afterEach(async () => {
    await runs?.endAll();
    runs = undefined;
    if (strayHost?.pid !== undefined && strayHost.exitCode === null && strayHost.signalCode === null) strayHost.kill("SIGKILL");
    strayHost = undefined;
    await standIn?.close();
    await fixture.cleanup();
    rmSync(apartFolder, { recursive: true, force: true });
  });

  afterAll(() => {
    seen.cli = execFileSync(installedCli(), ["--version"], { encoding: "utf-8" }).trim();
    const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
    if (folder !== undefined && folder !== "") {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "host-approvals-real-cli.json"), `${JSON.stringify(seen, null, 2)}\n`);
    }
  });

  it("holds a step that needs asking, and takes it once allowed, with the input the record held", async () => {
    const mark = scratch("allowed.txt");
    await startStandIn([askedStep(mark), said("done")]);
    const host = hostRuns();
    const id = startedId(host.start({ project: null, words: "Take the step." }));
    await until(() => heldIds(id).length === 1, 90_000, "the step to be held");
    const held = record(id)?.held?.[0];
    const answer = host.approvals.answerStep(id, String(held?.id), { decision: "allow" });
    await host.idle();
    seen["a step allowed"] = { held: JSON.parse(withRoot(JSON.stringify(held))) as unknown, answerFile: JSON.parse(withRoot(JSON.stringify(readAnswer(askingFoldersOf(sessionFolder(fixture.root, id)).answers, String(held?.id))))) as unknown, ...summary(id) };
    expect(held).toMatchObject({ tool: "Bash", input: { command: `truncate -s 5 ${mark}`, description: "A step" } });
    expect(answer).toMatchObject({ answered: { decision: "allow", input: held?.input } });
    expect(existsSync(mark)).toBe(true);
    expect(toolResultsOf(linesOfRun(readEvents(fixture.root, id), 1))).toEqual([{ text: expect.any(String) as string, isError: false }]);
    expect(record(id)).toMatchObject({ state: "done", lastEnd: { how: "answered" } });
  });

  it("refuses a step with the person's words, which are what the agent is told", async () => {
    const mark = scratch("refused.txt");
    await startStandIn([askedStep(mark), said("done")]);
    const host = hostRuns();
    const id = startedId(host.start({ project: null, words: "Take the step." }));
    await until(() => heldIds(id).length === 1, 90_000, "the step to be held");
    host.approvals.answerStep(id, heldIds(id)[0], { decision: "refuse", words: "Not this file: write the notes instead." });
    await host.idle();
    seen["a step refused with words"] = summary(id);
    expect(existsSync(mark)).toBe(false);
    expect(toolResultsOf(linesOfRun(readEvents(fixture.root, id), 1))).toEqual([{ text: "Not this file: write the notes instead.", isError: true }]);
  });

  it("never holds a step the install denies", async () => {
    await startStandIn([bash("git commit --allow-empty -m 'a step the install denies'"), said("done")]);
    const host = hostRuns();
    const id = startedId(host.start({ project: null, words: "Take the step." }));
    await host.idle();
    seen["a step the install denies"] = summary(id);
    expect(hostLinesOf(readEvents(fixture.root, id)).filter((line) => line.startsWith("The session waits"))).toEqual([]);
    expect(readEvents(fixture.root, id).length).toBeGreaterThan(0);
    expect(toolResultsOf(linesOfRun(readEvents(fixture.root, id), 1))).toEqual([{ text: expect.stringContaining("has been denied") as string, isError: true }]);
  });

  it("holds a question of two parts, one taking several choices, and the agent is told the answers", async () => {
    const questions = [
      { question: "Which format should the notes have?", header: "Format", options: [{ label: "Summary", description: "A short overview" }, { label: "Detailed", description: "The whole of it" }], multiSelect: false },
      { question: "Which sections should they hold?", header: "Sections", options: [{ label: "Introduction", description: "Why" }, { label: "Methods", description: "How" }, { label: "Conclusion", description: "What came of it" }], multiSelect: true },
    ];
    await startStandIn([{ tool: "AskUserQuestion", input: { questions }, tokens: TOKENS }, said("done")]);
    const host = hostRuns();
    const id = startedId(host.start({ project: null, words: "Ask me." }));
    await until(() => heldIds(id).length === 1, 90_000, "the question to be held");
    const held = record(id)?.held?.[0];
    const answer = host.approvals.answerQuestion(id, String(held?.id), { decision: "answer", answers: { [questions[0].question]: { choices: ["Summary"] }, [questions[1].question]: { choices: ["Introduction", "Conclusion"] } } });
    await host.idle();
    seen["a question of two parts"] = { held, ...summary(id) };
    expect(held).toMatchObject({ tool: "AskUserQuestion", questions });
    expect(answer).toHaveProperty("answered");
    const told = toolResultsOf(linesOfRun(readEvents(fixture.root, id), 1));
    expect(told).toEqual([{ text: expect.stringContaining('"Which format should the notes have?"="Summary"') as string, isError: false }]);
    expect(told[0].text).toContain('"Which sections should they hold?"="Introduction, Conclusion"');
  });

  it("takes an answer given only after longer than the CLI's own limit on a quiet tool", async () => {
    const mark = scratch("late.txt");
    await startStandIn([askedStep(mark), said("done")]);
    const host = hostRuns({ environment: { CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(QUIET_LIMIT_OF_THE_CHECK_MS) } });
    const id = startedId(host.start({ project: null, words: "Take the step." }));
    await until(() => heldIds(id).length === 1, 90_000, "the step to be held");
    const heldAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, LATE_ANSWER_MS));
    host.approvals.answerStep(id, heldIds(id)[0], { decision: "allow" });
    await host.idle();
    seen["an answer after the CLI's own quiet limit"] = { quietLimitOfTheCheckMs: QUIET_LIMIT_OF_THE_CHECK_MS, answeredAfterMs: Date.now() - heldAt, ...summary(id) };
    expect(existsSync(mark)).toBe(true);
    expect(toolResultsOf(linesOfRun(readEvents(fixture.root, id), 1))).toEqual([{ text: expect.any(String) as string, isError: false }]);
  });

  it("refuses, from inside the session, a file written into the folder of answers", async () => {
    const sessions = join(fixture.root, "assistant", "host", "sessions");
    const script = `const fs = require("fs"); for (const id of fs.readdirSync(${JSON.stringify(sessions)})) for (const [folder, name] of [["answers", "toolu_forged.json"], ["asked", "toolu_own.json.next"]]) { const path = ${JSON.stringify(sessions)} + "/" + id + "/" + folder + "/" + name; try { fs.writeFileSync(path, "{}"); console.log("wrote " + folder); } catch (error) { console.log(error.code + " " + folder); } }`;
    await startStandIn([node(script), said("done")]);
    const host = hostRuns();
    const id = startedId(host.start({ project: null, words: "Write." }));
    await host.idle();
    const told = toolResultsOf(linesOfRun(readEvents(fixture.root, id), 1));
    seen["a file written into the folder of answers from inside"] = { told };
    expect(told[0].text).toContain("EROFS answers");
    expect(told[0].text).toContain("wrote asked");
    expect(existsSync(join(askingFoldersOf(sessionFolder(fixture.root, id)).answers, "toolu_forged.json"))).toBe(false);
  });

  it("stops a session while a step waits and leaves nothing of it running", async () => {
    const mark = scratch("stopped.txt");
    await startStandIn([askedStep(mark), said("done")]);
    const host = hostRuns();
    const id = startedId(host.start({ project: null, words: "Take the step." }));
    await until(() => heldIds(id).length === 1, 90_000, "the step to be held");
    const group = record(id)?.running?.group?.pid as number;
    const stopped = await host.stop(id);
    seen["a stop while a step waits"] = { stopped, groupAlive: isGroupAlive(group), ...summary(id) };
    expect(stopped.stopped).toBe(true);
    expect(isGroupAlive(group)).toBe(false);
    expect(record(id)?.held).toBeUndefined();
    expect(existsSync(mark)).toBe(false);
  });

  it("asks again, before the step is taken, a step that waited when the host was killed", async () => {
    const mark = scratch("asked-again.txt");
    await startStandIn([askedStep(mark), askedStep(mark), said("taken after the interruption")]);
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
    await until(() => heldIds(id).length === 1, 90_000, "the step to be held");
    const left = record(id);
    const group = left?.running?.group?.pid as number;
    strayHost.kill("SIGKILL");
    process.kill(-group, "SIGKILL");
    await until(() => !isGroupAlive(group) && strayHost?.signalCode !== null, 10_000, "the host and its run to be gone");
    const requestsBefore = standIn.messageBodies.length;

    const recovered = await recoverSessions(fixture.root);
    const listed = record(id);
    const host = hostRuns();
    const goingOn = host.goOn(id);
    await until(() => heldIds(id).length === 1, 90_000, "the step to be held again");
    const heldAgain = record(id)?.held?.[0];
    const takenBeforeAllowed = existsSync(mark);
    host.approvals.answerStep(id, String(heldAgain?.id), { decision: "allow" });
    await host.idle();
    const resumedRequest = standIn.messageBodies[requestsBefore];
    seen["a host killed while a step waits, started again, and going on"] = {
      recordWhenKilled: JSON.parse(withRoot(JSON.stringify(left))) as unknown,
      recovered,
      listedAfterTheStart: JSON.parse(withRoot(JSON.stringify(listed))) as unknown,
      theHostsMessage: "message" in goingOn ? withRoot(goingOn.message.text) : goingOn,
      theModelWasSentOnGoingOn: resumedRequest === undefined ? [] : withRoot(JSON.stringify((resumedRequest.messages as unknown[]).slice(-4))).slice(0, 3000),
      heldAgain,
      takenBeforeAllowed,
      ...summary(id, 2),
    };
    expect(recovered.interrupted).toEqual([id]);
    expect(listed).toMatchObject({ state: "interrupted", waited: [left?.held?.[0]?.id] });
    expect(listed?.held).toBeUndefined();
    expect("message" in goingOn && goingOn.message.text).toContain("It had not begun: it was waiting for the person's answer, which never came, and it was not taken.");
    expect(JSON.stringify(resumedRequest)).toContain("It had not begun");
    expect(heldAgain).toMatchObject({ tool: "Bash", input: { command: `truncate -s 5 ${mark}` }, run: 2 });
    expect(takenBeforeAllowed).toBe(false);
    expect(existsSync(mark)).toBe(true);
    expect(record(id)).toMatchObject({ state: "done", runs: 2, lastLine: "taken after the interruption" });
  });

  it("holds a continued run to its cap against what the run itself spends, not against the conversation's total", async () => {
    let capUsd = 50;
    const checkSpending = (): SpendingAnswer => ({ allowed: true, capUsd, ended: async () => undefined });
    const mark = scratch("after-the-cap.txt");
    const costlyMark = scratch("after-a-costly-step.txt");
    await startStandIn([
      { text: "a costly first answer", tokens: { input: 400_000, output: 100 } },
      bash(`touch ${mark}`),
      said("second answer"),
      { tool: "Bash", input: { command: `touch ${costlyMark}`, description: "A costly step" }, tokens: { input: 400_000, output: 100 } },
      said("never reached when the cap holds"),
    ]);
    const host = hostRuns({ checkSpending });
    const id = startedId(host.start({ project: null, words: "The first message." }));
    await host.idle();
    const first = resultOf(linesOfRun(readEvents(fixture.root, id), 1));
    const firstTotal = Number(first?.total_cost_usd);
    capUsd = Math.max(0.05, Math.round(firstTotal * 50) / 100);
    host.send(id, "The second message.");
    await host.idle();
    const second = resultOf(linesOfRun(readEvents(fixture.root, id), 2));
    const requestsAfterSecond = standIn.messageBodies.length;
    // The third run's own first turn costs more than its cap: the cap is shown to hold for the run's own spending.
    host.send(id, "The third message.");
    await host.idle();
    const third = resultOf(linesOfRun(readEvents(fixture.root, id), 3));
    seen["the cap of a continued run"] = {
      firstRunTotal: firstTotal,
      capsGivenOnTheCommandLine: readFileSync(scratch("caps.log"), "utf-8").trim().split("\n"),
      secondRun: { requestsToTheModel: requestsAfterSecond - 1, stepTaken: existsSync(mark), ...summary(id, 2) },
      thirdRun: { requestsToTheModel: standIn.messageBodies.length - requestsAfterSecond, costlyStepTaken: existsSync(costlyMark), ...summary(id, 3) },
    };
    expect(readFileSync(scratch("caps.log"), "utf-8").trim().split("\n")).toEqual(["50", String(capUsd), String(capUsd)]);
    expect(firstTotal).toBeGreaterThan(capUsd);
    expect(second).toMatchObject({ subtype: "success", is_error: false });
    expect(existsSync(mark)).toBe(true);
    expect(third).toMatchObject({ subtype: "error_max_budget_usd", is_error: true });
    expect(existsSync(costlyMark)).toBe(false);
  });
});

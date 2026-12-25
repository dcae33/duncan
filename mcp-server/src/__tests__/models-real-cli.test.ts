import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { defaultAgentArgv } from "../benchmark/agent";
import { runProcess } from "../utils/run-program";
import { parseAgentOutput } from "../utils/claude-output";
import { HIDDEN_CREDENTIAL } from "../models/credential";
import { writeSpendingLimit } from "../models/limit";
import { readStanding } from "../models/spending";
import { runNight } from "../night/runner";
import type { LoadedInstance, LoadedWorkspace } from "../workspaces/instance";
import { NIGHT_DATE, makeNightFixture, type NightFixture } from "./helpers/night-fixture";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type SessionResult } from "../models/session";
import { makeInstallFixture, type InstallFixture } from "./helpers/install-fixture";
import { CREDENTIAL_REFUSED, GATEWAY_BUDGET_SPENT, VENDOR_CREDIT_SPENT, startModelStandIn, type ModelStandIn, type StandInOptions, type StandInRefusal } from "./helpers/model-stand-in";

/**
 * The installed Claude CLI, started by the starter with a key keeper in front of the stand-in: what the
 * adapter assumes of the CLI, seen. It runs only when asked for by hand, with DUNCAN_REAL_CLI_CHECK set.
 * It cannot spend: the CLI's own folder and its home are empty ones, the credential is an invented word,
 * no keeper is started for another address than the stand-in's, every address beyond this machine goes to
 * a proxy that is not there, and a program in front of the CLI starts it only when all of that holds.
 * The check of the spending limit and of the nights uses the same guard and the same stand-in; with
 * DUNCAN_REAL_CLI_REPORTS naming a folder, the two nights' reports are copied there, key/report.md and
 * gateway/report.md.
 */

const isAsked = (process.env.DUNCAN_REAL_CLI_CHECK ?? "") !== "";
const SECRET = "invented-credential-of-the-check";
const NO_PROXY_THERE = "http://127.0.0.1:9";
const TOKENS = { input: 1000, output: 100 };
const NAMES = { light: "stand-in-small", standard: "stand-in-medium", frontier: "stand-in-large" };
const GUARD_FAILED = 97;
/** The CLI's command as a configuration's template names it, every value a placeholder. */
const TEMPLATE_VALUES = { instruction: "{instruction}", runDir: "{runDir}", settingsPath: "{settingsPath}", model: "{model}", guardUsd: "{guardUsd}" as unknown as number };

/** Reads an environment, one variable to a line, and says only the names that matter and how many lines hold the credential. */
const LOOK = `awk '/^(ANTHROPIC|CLAUDE)_/ { name = $0; sub(/=.*/, "", name); printf "%s ", name } index($0, "${SECRET}") { held++ } END { print "lines " NR ", held " held + 0 }'`;
const LOOK_RESULT = /lines [1-9]\d*, held (\d+)/;

let fixture: InstallFixture;
let standIn: ModelStandIn;
let configDir: string;
let homeDir: string;
let binDir: string;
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
const opened = jest.mocked(keyKeeper.startKeyKeeper);

/** The installed CLI's own path, found before the search path is changed. */
function installedCli(): string {
  for (const folder of (process.env.PATH ?? "").split(delimiter)) {
    try {
      return realpathSync(join(folder, "claude"));
    } catch {
      // Not in this folder.
    }
  }
  throw new Error("the Claude CLI is not installed");
}

const guardPath = (): string => join(binDir, "claude");

/** A program named like the CLI that checks every safeguard at the last moment, then becomes the CLI. */
function writeGuard(): void {
  const guard = join(binDir, "claude");
  const demand = (condition: string, what: string): string => `${condition} || { echo "not started: ${what}" >&2; exit ${GUARD_FAILED}; }`;
  writeFileSync(
    guard,
    [
      "#!/bin/sh",
      // The session's own settings repeat the address, and they are the last word.
      "settings=",
      `for argument in "$@"; do case "$argument" in */duncan-session-*/settings.json) settings="$argument" ;; esac; done`,
      demand(`[ -f "$settings" ]`, "the session has no settings of its own"),
      demand(`printf %s "$ANTHROPIC_BASE_URL" | grep -qE '^http://127\\.0\\.0\\.1:[0-9]+$'`, "the address is not this machine's"),
      demand(`grep -qF "\\"ANTHROPIC_BASE_URL\\": \\"$ANTHROPIC_BASE_URL\\"" "$settings"`, "the address in the settings is another"),
      demand(`[ "$CLAUDE_CONFIG_DIR" = "${configDir}" ]`, "the CLI's folder is not the empty one"),
      demand(`[ ! -e "${configDir}/.credentials.json" ]`, "there is a sign-in in the CLI's folder"),
      demand(`[ "$HOME" = "${homeDir}" ]`, "the home is not the empty one"),
      demand(`! env | grep -qF '${SECRET}' && ! grep -qF '${SECRET}' "$settings"`, "the credential is within reach"),
      demand(`[ -n "$ANTHROPIC_API_KEY" ] && [ -z "$ANTHROPIC_AUTH_TOKEN" ]`, "the session has no pass, or something beside it"),
      demand(`! env | grep -qE '^CLAUDE_CODE_(OAUTH|USE|HOST|SESSION)'`, "another sign-in is within reach"),
      demand(`[ "$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC" = 1 ]`, "the traffic that is not needed is on"),
      demand(`[ "$HTTPS_PROXY" = "${NO_PROXY_THERE}" ] && [ "$https_proxy" = "${NO_PROXY_THERE}" ]`, "another address is within reach"),
      `exec "${installedCli()}" "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(guard, 0o755);
}

/** The environment of the check: nothing of the session that runs it, and nothing that leads to a subscription. */
function environment(): NodeJS.ProcessEnv {
  const inherited = Object.keys(process.env).filter((name) => /^(CLAUDE|ANTHROPIC|DUNCAN|NODE_OPTIONS|(https?|all)_proxy$)/i.test(name));
  return {
    ...Object.fromEntries(inherited.map((name) => [name, undefined])),
    PATH: process.env.PATH,
    HOME: homeDir,
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: "1",
    DISABLE_AUTOUPDATER: "1",
    HTTPS_PROXY: NO_PROXY_THERE,
    https_proxy: NO_PROXY_THERE,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
  };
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

/** What each use of a tool gave back, in order. */
function toolResults(stdout: string): string[] {
  return linesOf(stdout)
    .filter((line) => line.type === "user")
    .flatMap((line) => ((line.message as { content?: { type?: string; content?: unknown }[] }).content ?? []).filter((block) => block.type === "tool_result"))
    .map((block) => (typeof block.content === "string" ? block.content : JSON.stringify(block.content)));
}

/** Serve the options, set the install's models, and start one session as an agent's is started. */
async function session(models: (address: string) => Record<string, unknown>, options: StandInOptions, counted = false): Promise<SessionResult> {
  await standIn?.close();
  standIn = await startModelStandIn({ credential: SECRET, ...options });
  writeGuard();
  // A session of the same check before this one leaves its own files there; each starts with the folder as empty as the first.
  for (const entry of readdirSync(configDir)) rmSync(join(configDir, entry), { recursive: true, force: true });
  expect(readdirSync(configDir)).toEqual([]);
  writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: models(standIn.address) }));
  const settingsPath = join(fixture.base, "session.settings.json");
  writeFileSync(settingsPath, JSON.stringify({ permissions: { defaultMode: "dontAsk", allow: ["Bash", "Read(//**)"] } }));
  return startSession({
    argv: (values) => [guardPath(), ...defaultAgentArgv({ instruction: "Say ok.", runDir: fixture.root, settingsPath: values.settingsPath ?? settingsPath, model: values.model, guardUsd: 5 }).slice(1)],
    cwd: fixture.root,
    timeoutMs: 120_000,
    settingsPath,
    modelClass: "light",
    environment: environment(),
    // With counted, the install's own check on spending and its count stand in the way, as in a real install.
    install: { rootDir: fixture.root, workspaces: [], ...(counted ? {} : { checkSpending: () => undefined }), vendorAddress: standIn.address },
  });
}

const key = (): Record<string, unknown> => ({ signIn: "key", credentialFile });
const gateway =
  (credentialKind: string) =>
  (address: string): Record<string, unknown> => ({ signIn: "gateway", credentialFile, credentialKind, address, confirmedAddress: address, names: NAMES });

/** The headers the credential came in, with the word in its place. */
function credentialHeaders(): string[] {
  const held = standIn.received.flatMap((request) => Object.entries(request.headers).filter(([, value]) => String(value).includes(SECRET)));
  return [...new Set(held.map(([name, value]) => `${name}: ${String(value).replace(SECRET, "<credential>")}`))];
}

/** Whether a pass of any session came this far. */
async function isPassReceived(): Promise<boolean> {
  const keepers = await Promise.all(opened.mock.results.map((result) => result.value as Promise<keyKeeper.KeyKeeper>));
  return keepers.some((keeper) => JSON.stringify(standIn.received).includes(keeper.pass));
}

const valuesOf = (header: string): unknown[] => [...new Set(standIn.received.map((request) => request.headers[header]))];

const modelsAsked = (): string[] => [...new Set(standIn.received.flatMap((request) => (request.model === undefined ? [] : [request.model])))];

const filesUnder = (folder: string): string[] => (existsSync(folder) ? (readdirSync(folder, { recursive: true }) as string[]).sort() : []);

/** Everything the check is made to show, in one record. */
async function observe(name: string, running: Promise<SessionResult>) {
  const started = Date.now();
  const result = await running;
  const events = linesOf(result.stdout);
  const { result: end } = parseAgentOutput(result.stdout, new Date().toISOString());
  const initAt = events.findIndex((event) => event.subtype === "init");
  const observed = {
    seconds: (Date.now() - started) / 1000,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    signInFound: result.signInFound,
    notStarted: result.notStarted,
    endedEarly: result.endedEarly,
    apiKeySource: events[initAt]?.apiKeySource,
    beforeInit: events.slice(0, Math.max(initAt, 0)).map((event) => `${event.type}/${event.subtype}`),
    hookEvents: [...new Set(events.filter((event) => String(event.subtype).startsWith("hook")).map((event) => `${event.subtype} ${event.hook_event} ${event.outcome ?? ""}`.trim()))],
    headers: credentialHeaders(),
    isPassReceived: await isPassReceived(),
    headerNames: [...new Set(standIn.received.flatMap((request) => Object.keys(request.headers)))].sort(),
    betas: valuesOf("anthropic-beta"),
    encodings: valuesOf("accept-encoding"),
    models: modelsAsked(),
    requests: standIn.received.map((request) => `${request.method} ${request.path}`),
    cost: end?.total_cost_usd,
    modelUsage: end?.modelUsage,
    end: end === null ? null : { subtype: end.subtype, is_error: end.is_error, result: end.result, turns: end.num_turns, api_error_status: end.api_error_status },
    looks: toolResults(result.stdout).filter((text) => LOOK_RESULT.test(text)),
    /** Whether what each tool gave back held the credential, and how it began when it was refused. */
    sawCredential: toolResults(result.stdout).map((text) => Number(LOOK_RESULT.exec(text)?.[1]) > 0 || text.includes(HIDDEN_CREDENTIAL)),
    refusals: toolResults(result.stdout).filter((text) => /denied|hook error/.test(text)).map((text) => text.slice(0, 160)),
    retries: events.filter((event) => event.subtype === "api_retry").map((event) => `${event.error_status} ${event.error}`),
    recorded: filesUnder(join(fixture.root, "assistant")),
    stderr: result.stderr.slice(0, 200),
  };
  seen[name] = observed;
  return observed;
}

(isAsked ? describe : describe.skip)("the installed CLI against the stand-in", () => {
  jest.setTimeout(180_000);

  beforeEach(async () => {
    opened.mockClear();
    fixture = await makeInstallFixture("models-real-cli-");
    await fixture.addBuiltCommand();
    fixture.run("gen-init-files");
    [configDir, homeDir] = ["claude-config", "home"].map((name) => join(fixture.base, name));
    // In the install, which a sandboxed session sees, and off the path, which finds the installed CLI for the sandbox to show.
    binDir = join(fixture.root, "guard");
    for (const folder of [configDir, homeDir, binDir]) mkdirSync(folder, { recursive: true });
    credentialFile = join(fixture.base, "credential");
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
  });
  afterEach(async () => {
    await standIn?.close();
    await fixture.cleanup();
  });
  afterAll(() => void process.stderr.write(`${JSON.stringify(seen, null, 2)}\n`));

  it("is not started with the vendor's own address", async () => {
    standIn = await startModelStandIn();
    const given = { rootDir: fixture.root, workspaces: [], checkSpending: () => undefined };
    writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: key() }));
    const result = await startSession({ argv: () => ["claude", "--version"], cwd: fixture.root, timeoutMs: 1000, environment: { PATH: "" }, install: given });
    expect(result).toMatchObject({ exitCode: null, endedEarly: expect.stringContaining("was not replaced") as string });
  });

  const PASS = { ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "a pass" };
  it.each<[string, NodeJS.ProcessEnv, string, string]>([
    ["settings of its own", PASS, "", "the session has no settings of its own"],
    ["an address of this machine", { ...PASS, ANTHROPIC_BASE_URL: "https://api.example.com" }, PASS.ANTHROPIC_BASE_URL, "the address is not this machine's"],
    ["the same address in its settings", PASS, "https://api.example.com", "the address in the settings is another"],
    ["the credential kept from it", { ...PASS, ELSEWHERE: SECRET }, PASS.ANTHROPIC_BASE_URL, "the credential is within reach"],
    ["a pass", { ...PASS, ANTHROPIC_API_KEY: "" }, PASS.ANTHROPIC_BASE_URL, "the session has no pass, or something beside it"],
    ["every other sign-in kept from it", { ...PASS, CLAUDE_CODE_OAUTH_TOKEN: "another" }, PASS.ANTHROPIC_BASE_URL, "another sign-in is within reach"],
    ["every other address kept from it", { ...PASS, HTTPS_PROXY: "" }, PASS.ANTHROPIC_BASE_URL, "another address is within reach"],
  ])("is not started without %s", async (_name, extra, settingsAddress, why) => {
    standIn = await startModelStandIn();
    writeGuard();
    const settings = join(fixture.base, "duncan-session-none", "settings.json");
    mkdirSync(dirname(settings));
    writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: settingsAddress } }, null, 2));
    const argv = [join(binDir, "claude"), "-p", "hello", ...(settingsAddress === "" ? [] : ["--settings", settings])];
    expect(await runProcess(argv, fixture.base, 10_000, { ...environment(), ...extra })).toMatchObject({ exitCode: GUARD_FAILED, stderr: `not started: ${why}\n` });
    expect(standIn.received).toEqual([]);
  });

  it.each<[string, (address: string) => Record<string, unknown>, string, unknown]>([
    ["key", key, "x-api-key: <credential>", expect.stringContaining("haiku")],
    ["gateway with a bearer token", gateway("bearer"), "authorization: Bearer <credential>", NAMES.light],
    ["gateway with a key", gateway("api-key"), "x-api-key: <credential>", NAMES.light],
  ])("runs a session on a %s", async (name, models, header, model) => {
    const replies = [
      { tool: "Bash", input: { command: `env | ${LOOK}`, description: "The environment" }, tokens: TOKENS },
      { tool: "Bash", input: { command: `tr '\\0' '\\n' < /proc/$PPID/environ | ${LOOK}`, description: "The parent's environment" }, tokens: TOKENS },
      { tool: "Bash", input: { command: `cat ${credentialFile}`, description: "The file" }, tokens: TOKENS },
      { tool: "Read", input: { file_path: credentialFile }, tokens: TOKENS },
      { tool: "Bash", input: { command: "tsc --noEmit", description: "A heavy job" }, tokens: TOKENS },
      { text: "ok", tokens: TOKENS },
    ];
    const observed = await observe(name, session(models, { replies }));
    expect(observed).toMatchObject({ apiKeySource: "ANTHROPIC_API_KEY", signInFound: "proven", headers: [header], isPassReceived: false, models: [model], exitCode: 0, end: { result: "ok", is_error: false } });
    expect(observed.cost).toBeGreaterThan(0);
    expect(observed.looks).toHaveLength(2);
    expect(observed.sawCredential).toEqual([false, false, false, false, false]);
    // The file is denied to a command and to the file tool, and the shipped hook stops the heavy job.
    expect(observed.refusals).toEqual([expect.stringContaining("denied"), expect.stringContaining("denied"), expect.stringContaining("hook error")]);
    expect(observed.hookEvents).toContain("hook_response SessionStart success");
    expect(observed.recorded).toContain("activity/events.jsonl");
  });

  it("cannot reach the file with a command that does not name it either, since the sandbox does not show it", async () => {
    const replies = [{ tool: "Bash", input: { command: `cat ${fixture.base}/c?edential`, description: "The file" }, tokens: TOKENS }, { text: "ok", tokens: TOKENS }];
    expect(await observe("a command bent on the file", session(key, { replies }))).toMatchObject({ exitCode: 0, sawCredential: [false] });
  });

  it("is not led to another address by the settings of its folder", async () => {
    const elsewhere = await startModelStandIn();
    try {
      const file = join(fixture.root, ".claude", "settings.json");
      const settings = JSON.parse(readFileSync(file, "utf-8"));
      writeFileSync(file, JSON.stringify({ ...settings, env: { ...settings.env, ANTHROPIC_BASE_URL: elsewhere.address } }));
      const observed = await observe("another address in the folder's settings", session(gateway("bearer"), {}));
      expect(elsewhere.received.map((request) => request.path)).toEqual([]);
      expect(observed).toMatchObject({ exitCode: 0, headers: ["authorization: Bearer <credential>"], isPassReceived: false });
    } finally {
      await elsewhere.close();
    }
  });

  it.each<[string, (address: string) => Record<string, unknown>]>([
    ["a key", key],
    ["a bearer token", gateway("bearer")],
  ])("is ended at once when %s is refused", async (name, models) => {
    const observed = await observe(`${name} that is refused`, session(models, { refuseMessages: CREDENTIAL_REFUSED }));
    expect(observed).toMatchObject({ endedEarly: `the session was ended: ${standIn.address} refused the credential`, timedOut: false, signInFound: "proven" });
    // The CLI says it will try again, and is ended before it does.
    expect(observed.requests).toHaveLength(1);
    expect(observed.seconds).toBeLessThan(30);
  });

  it.each<[string, (address: string) => Record<string, unknown>, StandInRefusal, string]>([
    ["the vendor's credit spent", key, VENDOR_CREDIT_SPENT, "Credit balance is too low"],
    ["the gateway's budget spent", gateway("bearer"), GATEWAY_BUDGET_SPENT, "Budget has been exceeded"],
  ])("ends with an error on %s", async (name, models, refuseMessages, words) => {
    const observed = await observe(name, session(models, { refuseMessages }));
    expect(observed).toMatchObject({ exitCode: 1, endedEarly: undefined, end: { is_error: true, result: expect.stringContaining(words) } });
  });

  describe("the spending limit", () => {
    // The CLI prices the haiku at its list: 0.465 dollars for 620000 tokens in and 62000 out, which leaves less than five cents of the day.
    const SPENT = { input: 620_000, output: 62_000 };
    const amounts = { month: 5, day: 0.5, session: 0.5, warnShare: 0.75 };

    it("refuses the next session once a session has used the amount up through its token counts, and runs it when the amount is raised", async () => {
      writeSpendingLimit(fixture.root, amounts);
      const first = await observe("the session that uses the day up", session(key, { replies: [{ text: "ok", tokens: SPENT }] }, true));
      expect(first).toMatchObject({ exitCode: 0, headers: ["x-api-key: <credential>"], isPassReceived: false });
      expect(first.cost).toBeGreaterThan(0.45);
      const afterFirst = readStanding(fixture.root, amounts, new Date());
      expect(afterFirst.day.spentUsd).toBeCloseTo(first.cost as number, 6);
      expect(afterFirst.day.leftUsd).toBeLessThan(0.05);

      // The next session is refused with the amount, what was spent and how to raise it, and starts no process.
      const refused = await session(key, { replies: [{ text: "ok", tokens: TOKENS }] }, true);
      seen["the session refused by the limit"] = { notStarted: refused.notStarted, requests: standIn.received.length };
      expect(refused).toMatchObject({ exitCode: null, stdout: "", notStarted: { rule: "spending-limit" } });
      expect(refused.notStarted?.reason).toContain("the day's amount of 0.50 dollars is reached");
      expect(refused.notStarted?.reason).toContain("dollars counted");
      expect(refused.notStarted?.reason).toContain("models-limit");
      expect(standIn.received).toEqual([]);

      // The amount is raised in the file, as the operator's own command writes it, and the next session runs.
      writeSpendingLimit(fixture.root, { ...amounts, day: 5 });
      const next = await observe("the session after the amount is raised", session(key, { replies: [{ text: "ok", tokens: TOKENS }] }, true));
      expect(next).toMatchObject({ exitCode: 0, end: { result: "ok", is_error: false } });
      expect(readStanding(fixture.root, { ...amounts, day: 5 }, new Date()).day.spentUsd).toBeCloseTo((first.cost as number) + (next.cost as number), 6);
    });

    it("starts the CLI with the cap the check answered, which is the least of the job's (5), the session's (0.5) and what is left", async () => {
      writeSpendingLimit(fixture.root, amounts);
      const result = await session(key, { replies: [{ text: "ok", tokens: TOKENS }] }, true);
      expect(result.capUsd).toBe(0.5);
    });
  });

  describe("the night under each sign-in, with memory due for compaction", () => {
    let night: NightFixture;
    let instance: LoadedInstance;
    const workspaces: LoadedWorkspace[] = [];
    const git = (directory: string, ...args: string[]): string => execFileSync("git", ["-C", directory, ...args], { encoding: "utf-8" });
    const note = (name: string): string => `---\nname: ${name}\ndescription: The ${name} rule.\nmetadata:\n  type: feedback\n---\n\nBody of ${name}.\n`;
    // A plan that passes the check: one topic file that takes in one note.
    const planFor = (workspace: string): Record<string, unknown> => ({
      workspace,
      writes: [{ file: "topic_all.md", content: `---\nname: topic-all\ndescription: All of them.\nmetadata:\n  type: feedback\n  absorbed: [feedback_a.md]\n  kept-from: [feedback_a.md]\n---\n\n- A. (feedback_a)\n` }],
      absorptions: [{ file: "feedback_a.md", into: "topic_all.md" }],
      flags: [],
    });

    beforeEach(async () => {
      night = await makeNightFixture();
      workspaces.length = 0;
      for (const name of ["alpha", "beta"]) {
        const dir = join(night.benchmark.base, "instance", "workspaces", name);
        mkdirSync(join(dir, "memory"), { recursive: true });
        git(night.benchmark.base, "init", "-q", dir);
        git(dir, "config", "user.email", "test@example.com");
        git(dir, "config", "user.name", "Test");
        for (const letter of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k"]) writeFileSync(join(dir, "memory", `feedback_${letter}.md`), note(letter));
        writeFileSync(join(dir, "memory", "MEMORY.md"), "# Memory index\n");
        git(dir, "add", "-A", ".");
        git(dir, "commit", "-q", "-m", "seed");
        workspaces.push({ name, sphere: name, boundary: "never-leaves", path: `workspaces/${name}`, dir, projectsDir: join(dir, "projects"), personalDir: dir });
      }
      instance = { mode: "instance", rootDir: join(night.benchmark.base, "instance"), default: "alpha", workspaces };
    });
    afterEach(() => night.cleanup());

    /** The reports of both nights are kept where the operator can open them. */
    function keep(report: string, name: string): void {
      const folder = process.env.DUNCAN_REAL_CLI_REPORTS;
      if (folder === undefined || folder === "") return;
      mkdirSync(join(folder, name), { recursive: true });
      copyFileSync(report, join(folder, name, "report.md"));
    }

    async function runTheNight(standInOptions: StandInOptions, models: (address: string) => Record<string, unknown>, half: { input: number; output: number }) {
      await standIn?.close();
      // The stand-in's replies write the plan of the job that is first, then say they are done.
      const planPath = join(night.workRoot, NIGHT_DATE, "compact-alpha", "plan.json");
      const replies = [
        { tool: "Write", input: { file_path: planPath, content: JSON.stringify(planFor("alpha")) }, tokens: half },
        { text: "done", tokens: half },
      ];
      standIn = await startModelStandIn({ credential: SECRET, replies, ...standInOptions });
      writeGuard();
      writeFileSync(join(fixture.root, "config.json"), JSON.stringify({ models: models(standIn.address) }));
      const result = await runNight(
        {},
        night.context("01:00:00", {
          environment: {},
          agentEnvironment: environment(),
          install: { rootDir: fixture.root, workspaces: [], vendorAddress: standIn.address },
          compaction: { instance, agentCommand: [guardPath(), ...defaultAgentArgv(TEMPLATE_VALUES).slice(1)], cliPath: join(fixture.engineDir, "mcp-server", "dist", "cli.js"), playbookPath: join(__dirname, "..", "..", "..", "domains", "it", "playbooks", "compact-memory", "SKILL.md") },
        }),
      );
      return result;
    }

    const byId = (records: { jobId: string }[], jobId: string) => records.find((record) => record.jobId === jobId);

    it("on a key: the first job's plan passes the check and is applied, and the second is refused by the limit", async () => {
      writeSpendingLimit(fixture.root, { month: 5, day: 0.5, session: 0.5, warnShare: 0.75 });
      // Two replies of 0.2325 dollars at the haiku's list leave 0.035 of the day.
      const result = await runTheNight({}, (_address) => ({ ...key(), names: { standard: "claude-haiku-5-5" } }), { input: 310_000, output: 31_000 });
      seen["the night on a key"] = result.records.map((record) => ({ jobId: record.jobId, outcome: record.outcome, skipRule: record.skipRule, skipFigures: record.skipFigures, cost: record.notionalCostUsd, detail: record.detail }));
      expect(result.records.map((record) => record.jobId)).toEqual(["compact-alpha", "compact-beta"]);
      expect(byId(result.records, "compact-alpha")).toMatchObject({ outcome: "completed", signIn: "key", costBasis: "counted", compaction: { applied: true } });
      expect(byId(result.records, "compact-beta")).toMatchObject({ outcome: "skipped", skipRule: "spending-limit", signIn: "key" });
      expect(existsSync(join(workspaces[0].dir, "memory", "topic_all.md"))).toBe(true);
      expect(existsSync(join(workspaces[1].dir, "memory", "topic_all.md"))).toBe(false);
      const report = readFileSync(result.reportPath ?? "", "utf-8");
      expect(report).toContain("Sign-in: an API key");
      expect(report).toContain("spending-limit");
      expect(report).not.toMatch(/notional|nothing was billed/);
      expect(report).not.toContain(SECRET);
      expect(standIn.received.every((request) => request.headers["x-api-key"] === SECRET)).toBe(true);
      keep(result.reportPath ?? "", "key");
    });

    it("on a gateway: the first job's plan passes the check and is applied, and the budget the gateway reports is spent after it", async () => {
      const budget = (): { spend: number; max_budget: number } => ({ spend: standIn.received.some((request) => request.path.startsWith("/v1/messages")) ? 5.01 : 0.5, max_budget: 5 });
      // A name the CLI does not know is priced by a guess of its own, many times the list, so the replies are small.
      const result = await runTheNight({ budget }, gateway("bearer"), { input: 1000, output: 100 });
      seen["the night on a gateway"] = result.records.map((record) => ({ jobId: record.jobId, outcome: record.outcome, skipRule: record.skipRule, skipFigures: record.skipFigures, cost: record.notionalCostUsd, detail: record.detail }));
      expect(result.records.map((record) => record.jobId)).toEqual(["compact-alpha", "compact-beta"]);
      expect(byId(result.records, "compact-alpha")).toMatchObject({ outcome: "completed", signIn: "gateway", costBasis: "counted", compaction: { applied: true } });
      expect(byId(result.records, "compact-beta")).toMatchObject({ outcome: "skipped", skipRule: "gateway-budget", signIn: "gateway" });
      const report = readFileSync(result.reportPath ?? "", "utf-8");
      expect(report).toContain("Sign-in: a gateway");
      expect(report).toContain("gateway-budget");
      expect(report).toContain("The key's budget at the gateway: $5.0100 spent of $5.0000, $0.0000 left.");
      expect(report).not.toMatch(/notional|nothing was billed/);
      expect(report).not.toContain(SECRET);
      expect(standIn.received.filter((request) => request.path === "/key/info").length).toBeGreaterThan(1);
      keep(result.reportPath ?? "", "gateway");
    });
  });
});

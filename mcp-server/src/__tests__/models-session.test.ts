import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent, type AgentRunRequest } from "../benchmark/agent";
import { isGroupAlive } from "../utils/process-group";
import { holdPath } from "../models/hold";
import * as keyKeeper from "../models/key-keeper";
import { startSession, type ModelInstall, type SessionRequest } from "../models/session";
import { configurationOf } from "./helpers/benchmark-fixture";
import { writeSpendingLimit } from "../models/limit";
import { secretListDenials } from "../secrets/list";
import { readStanding, spendingDir } from "../models/spending";
import { makeFakeClaude, type FakeClaude, type FakeClaudeCall } from "./helpers/fake-claude";
import { expectKeeperClosed } from "./helpers/keeper-closed";
import { OUTSIDE_SANDBOX, openInstall } from "./helpers/open-sessions";
import { CREDENTIAL_REFUSED, VENDOR_CREDIT_SPENT, startModelStandIn, type ModelStandIn, type StandInOptions } from "./helpers/model-stand-in";

jest.mock("../models/key-keeper", () => {
  const actual = jest.requireActual<typeof keyKeeper>("../models/key-keeper");
  return { ...actual, startKeyKeeper: jest.fn(actual.startKeyKeeper) };
});
const opened = jest.mocked(keyKeeper.startKeyKeeper);

const SECRET = "invented-credential";
const ADDRESS = "https://gateway.example.com";
const ON_THIS_MACHINE = expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/) as string;
const A_PASS = expect.stringMatching(/^[0-9a-f]{64}$/) as string;
const NAMES = { light: "small", standard: "medium", frontier: "large" };
const LIST = secretListDenials();

let base: string;
let root: string;
let work: string;
let credentialFile: string;
let fake: FakeClaude;
let install: ModelInstall;
let standIn: ModelStandIn | undefined;

beforeEach(() => {
  opened.mockClear();
  base = realpathSync(mkdtempSync(join(tmpdir(), "models-session-")));
  root = join(base, "install");
  work = join(base, "work");
  mkdirSync(root);
  mkdirSync(work);
  credentialFile = join(base, "credential");
  writeFileSync(credentialFile, `${SECRET}\n`, { mode: 0o600 });
  fake = makeFakeClaude(base);
  install = { rootDir: root, workspaces: [], checkSpending: () => undefined, ...OUTSIDE_SANDBOX };
});
afterEach(async () => {
  for (const keeper of await keepers()) await expectKeeperClosed(keeper);
  await standIn?.close();
  standIn = undefined;
  rmSync(base, { recursive: true, force: true });
});

/** The keepers the test's sessions had, each of which has to be closed by the test's end. */
const keepers = (): Promise<keyKeeper.KeyKeeper[]> => Promise.all(opened.mock.results.map((result) => result.value as Promise<keyKeeper.KeyKeeper>));

async function serve(options: StandInOptions = {}): Promise<ModelStandIn> {
  standIn = await startModelStandIn({ credential: SECRET, ...options });
  install = { ...install, vendorAddress: standIn.address };
  return standIn;
}

const set = (models: unknown): void => writeFileSync(join(root, "config.json"), JSON.stringify({ models }));
const gateway = (credentialKind: string, address = ADDRESS): Record<string, unknown> => ({ signIn: "gateway", credentialFile, credentialKind, address, confirmedAddress: address, names: NAMES });
const key = (): Record<string, unknown> => ({ signIn: "key", credentialFile });

/** What would lead a session elsewhere, as the shell or the desktop app would set it. */
const INTERFERING = { ANTHROPIC_API_KEY: "another", ANTHROPIC_AUTH_TOKEN: "another", ANTHROPIC_BASE_URL: "https://elsewhere.example.com", ANTHROPIC_MODEL: "another", CLAUDE_CODE_USE_BEDROCK: "1" };
const CLEAN = Object.fromEntries(["CLAUDE_CODE_OAUTH_TOKEN"].map((name) => [name, undefined]));

const request = (extra: Partial<SessionRequest> = {}): SessionRequest => ({
  argv: ({ model, settingsPath }) => [fake.program, "-p", "hello", ...(model === undefined ? [] : ["--model", model]), ...(settingsPath === undefined ? [] : ["--settings", settingsPath])],
  cwd: work,
  timeoutMs: 20_000,
  install,
  ...extra,
  environment: { ...CLEAN, ...INTERFERING, FAKE_FIND: Buffer.from(SECRET).toString("hex"), ...extra.environment },
});

describe("each sign-in", () => {
  it("gives the subscription no credential and no keeper, and the vendor's address in settings of its own", async () => {
    const settingsPath = join(base, "settings.json");
    writeFileSync(settingsPath, "{}");
    const result = await startSession(request({ settingsPath, modelClass: "light" }));
    expect(result).toMatchObject({ exitCode: 0, signInFound: "proven" });
    expect(result).not.toHaveProperty("notStarted");
    const [call] = fake.calls();
    expect(call.environment).toEqual({});
    expect(opened).not.toHaveBeenCalled();
    expect(call.settings).toEqual({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, permissions: { deny: LIST } });
    expect(call.settingsPath).not.toBe(settingsPath);
    expect(existsSync(call.settingsPath as string)).toBe(false);
    expect(call.argv).toEqual(expect.arrayContaining(["--model", "haiku", "--settings", call.settingsPath as string]));
  });

  it("marks the sessions it starts, so that the send-back hook knows them", async () => {
    await startSession(request());
    expect(fake.calls()[0].started).toBe("1");
  });

  it("says in an open session's environment that it writes nothing when the job says so, and only then", async () => {
    const argv = (): string[] => ["node", "-e", "console.log(process.env.DUNCAN_STARTED_SESSION, process.env.DUNCAN_SESSION_WRITES_NOTHING)"];
    expect(await startSession(request({ argv, writesWorkingFolder: false }))).toMatchObject({ stdout: "1 1\n" });
    expect(await startSession(request({ argv, writesWorkingFolder: true }))).toMatchObject({ stdout: "1 undefined\n" });
    expect(await startSession(request({ argv }))).toMatchObject({ stdout: "1 undefined\n" });
  });

  it("gives a subscription session without settings a file of its own, and keeps the rest of the settings it was given whole", async () => {
    await startSession(request());
    expect(fake.calls()[0].settings).toEqual({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, permissions: { deny: LIST } });
    expect(fake.calls()[0].argv).toEqual(expect.arrayContaining(["--settings"]));

    const settingsPath = join(base, "settings.json");
    const given = { env: { KEPT: "1" }, permissions: { allow: ["Read(//x/**)"], deny: ["Bash(rm:*)"] }, model: "x" };
    writeFileSync(settingsPath, JSON.stringify(given));
    await startSession(request({ settingsPath }));
    expect(fake.calls()[1].settings).toEqual({ ...given, env: { KEPT: "1", ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, permissions: { allow: ["Read(//x/**)"], deny: ["Bash(rm:*)", ...LIST] } });
    expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual(given);
  });

  it("holds a subscription session to the vendor's address when the settings it was given name another", async () => {
    const settingsPath = join(base, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://elsewhere.example.com", OTHER: "1" } }));
    mkdirSync(join(work, ".claude"));
    writeFileSync(join(work, ".claude", "settings.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://folder.example.com" } }));
    await startSession(request({ settingsPath }));
    expect(fake.calls()[0].settings).toEqual({ env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com", OTHER: "1" }, permissions: { deny: LIST } });
    expect(JSON.parse(readFileSync(join(work, ".claude", "settings.json"), "utf-8")).env.ANTHROPIC_BASE_URL).toBe("https://folder.example.com");
  });

  it("uses the install's vendor address for a subscription session where it gives one", async () => {
    install = { ...install, vendorAddress: "http://127.0.0.1:9" };
    await startSession(request());
    expect(fake.calls()[0].settings).toEqual({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" }, permissions: { deny: LIST } });
  });

  it("adds only the list of secrets files to the denials of a subscription session and counts nothing", async () => {
    const settingsPath = join(base, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ permissions: { deny: ["Bash(rm:*)"] } }));
    const checked = jest.fn(() => undefined);
    install = { ...install, checkSpending: checked };
    await startSession(request({ settingsPath }));
    expect((fake.calls()[0].settings as { permissions: { deny: string[] } }).permissions.deny).toEqual(["Bash(rm:*)", ...LIST]);
    await startSession(request());
    expect(fake.calls()[1].settings).toMatchObject({ permissions: { deny: LIST } });
    expect(checked).toHaveBeenCalledTimes(2);
    expect(opened).not.toHaveBeenCalled();
  });

  it.each<[string, () => unknown]>([
    ["a subscription", () => undefined],
    ["a key", key],
  ])("denies %s session the pass file of the program that runs the host", async (_name, models) => {
    const passFile = join(base, "program-pass");
    writeFileSync(passFile, "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o\n", { mode: 0o600 });
    writeFileSync(join(root, "config.json"), JSON.stringify({ models: models(), hostProgram: { passFile } }));
    await startSession(request());
    const deny = (fake.calls()[0].settings as { permissions: { deny: string[] } }).permissions.deny;
    expect(deny).toEqual(expect.arrayContaining([`Read(/${passFile})`, `Bash(*${passFile}*)`]));
  });

  it("is the subscription where the install sets nothing", async () => {
    expect(await startSession(request({ install: openInstall(join(base, "bare")) }))).toMatchObject({ exitCode: 0, signInFound: "proven" });
    expect(fake.calls()[0].environment).toEqual({});
  });

  it("gives a key only a pass, and denies the session its file", async () => {
    set(key());
    const settingsPath = join(base, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ env: { KEPT: "1" }, permissions: { allow: ["Read(//x/**)"], deny: ["Bash(rm:*)"] } }));
    const result = await startSession(request({ settingsPath, modelClass: "standard" }));
    expect(result).toMatchObject({ exitCode: 0, signInFound: "proven" });
    const [call] = fake.calls();
    expect(call.environment).toEqual({ ANTHROPIC_BASE_URL: ON_THIS_MACHINE, ANTHROPIC_API_KEY: A_PASS });
    expect(call.found).toEqual([]);
    expect(call.argv).toEqual(expect.arrayContaining(["--model", "sonnet"]));
    expect(call.settings).toEqual({ env: { KEPT: "1", ANTHROPIC_BASE_URL: call.environment.ANTHROPIC_BASE_URL }, permissions: { allow: ["Read(//x/**)"], deny: ["Bash(rm:*)", ...LIST, `Read(/${credentialFile})`, `Bash(*${credentialFile}*)`] } });
    expect(call.settingsPath).not.toBe(settingsPath);
    expect(existsSync(call.settingsPath as string)).toBe(false);
    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).permissions.deny).toEqual(["Bash(rm:*)"]);
  });

  it("denies the credential file of a key and of a gateway by its real path as well as the path written, beside the list", async () => {
    const link = join(base, "credential-link");
    symlinkSync(credentialFile, link);
    for (const sign of [{ signIn: "key", credentialFile: link }, { ...gateway("bearer"), credentialFile: link }]) {
      fake = makeFakeClaude(base);
      set(sign);
      await startSession(request());
      const deny = (fake.calls()[0].settings as { permissions: { deny: string[] } }).permissions.deny;
      expect(deny).toEqual([...LIST, ...[link, credentialFile].flatMap((path) => [`Read(/${path})`, `Bash(*${path}*)`])]);
    }
  });

  it.each(["bearer", "api-key"])("gives a gateway with %s a pass and its names", async (kind) => {
    set(gateway(kind));
    expect(await startSession(request({ modelClass: "light" }))).toMatchObject({ exitCode: 0, signInFound: "proven" });
    const [call] = fake.calls();
    expect(call.environment).toEqual({
      ANTHROPIC_BASE_URL: ON_THIS_MACHINE,
      ANTHROPIC_API_KEY: A_PASS,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "small",
      ANTHROPIC_SMALL_FAST_MODEL: "small",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "medium",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "large",
      ANTHROPIC_DEFAULT_FABLE_MODEL: "large",
    });
    expect(call.found).toEqual([]);
    expect(call.argv).toEqual(expect.arrayContaining(["--model", "small"]));
    // The session had no settings file, so the denials come in one of their own.
    expect(call.settings).toMatchObject({ env: { ANTHROPIC_BASE_URL: call.environment.ANTHROPIC_BASE_URL }, permissions: { deny: [...LIST, `Read(/${credentialFile})`, `Bash(*${credentialFile}*)`] } });
  });

  it("is looked through for the credential, which is found where it is", async () => {
    await startSession(request({ environment: { ELSEWHERE: SECRET } }));
    expect(fake.calls()[0].found).toEqual(["ELSEWHERE"]);
  });

  it.each<[string, (address: string) => Record<string, unknown>, Record<string, string>]>([
    ["a key", key, { "x-api-key": SECRET }],
    ["a gateway with a bearer token", (address) => gateway("bearer", address), { authorization: `Bearer ${SECRET}` }],
    ["a gateway with a key", (address) => gateway("api-key", address), { "x-api-key": SECRET }],
  ])("asks the service with the credential, on %s, and never with the pass", async (_name, models, header) => {
    const { received, address } = await serve();
    set(models(address));
    const result = await startSession(request({ environment: { FAKE_ASK: "1" } }));
    expect(result).toMatchObject({ exitCode: 0, signInFound: "proven", stdout: expect.stringContaining("msg_1") });
    const [{ environment, found }] = fake.calls();
    expect(found).toEqual([]);
    expect(received).toMatchObject([{ path: "/v1/messages", headers: header }]);
    expect(JSON.stringify(received)).not.toContain(environment.ANTHROPIC_API_KEY);
  });

  it("gives two sessions a pass each", async () => {
    set(key());
    await Promise.all([startSession(request()), startSession(request())]);
    const [one, other] = fake.calls().map((call: FakeClaudeCall) => call.environment);
    expect(one.ANTHROPIC_API_KEY).not.toBe(other.ANTHROPIC_API_KEY);
    expect(one.ANTHROPIC_BASE_URL).not.toBe(other.ANTHROPIC_BASE_URL);
  });

  it("reaches its keeper without the machine's web proxy, and the subscription's is left alone", async () => {
    const environment = { HTTP_PROXY: "http://proxy.example.com", NO_PROXY: "inside.example.com", no_proxy: undefined };
    await startSession(request({ environment }));
    await serve();
    set(key());
    await startSession(request({ environment }));
    const excepted = "inside.example.com,127.0.0.1";
    expect(fake.calls().map((call) => call.noProxy)).toEqual([["inside.example.com", null], [excepted, excepted]]);
  });

  it("keeps a model named by its own name", async () => {
    set(gateway("bearer"));
    await startSession(request({ model: "exactly-this", modelClass: "light" }));
    expect(fake.calls()[0].argv).toEqual(expect.arrayContaining(["--model", "exactly-this"]));
  });

  it("adds the settings to a command that does not take them", async () => {
    set(key());
    await startSession(request({ argv: () => [fake.program, "-p", "hello"] }));
    expect(fake.calls()[0].settings?.permissions?.deny).toContain(`Read(/${credentialFile})`);
  });

  it("starts another program on the subscription as it is, and not on a key or a gateway", async () => {
    const argv = (): string[] => ["node", "-e", "console.log(process.env.ANTHROPIC_MODEL)"];
    expect(await startSession(request({ argv }))).toMatchObject({ stdout: "another\n", signInFound: "not-proven" });
    for (const models of [key(), gateway("bearer")]) {
      set(models);
      const { notStarted } = await startSession(request({ argv }));
      expect(notStarted).toMatchObject({ rule: "model-host", reason: expect.stringContaining("node") });
    }
  });
});

describe("a wrong sign-in", () => {
  it("ends the run at once, holds every other, and says what was expected and found", async () => {
    set(key());
    const started = Date.now();
    const result = await startSession(request({ environment: { FAKE_SOURCE: "apiKeyHelper", FAKE_HANG: "1" }, now: () => new Date("2026-01-02T03:04:05Z") }));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(result).toMatchObject({ signInFound: "wrong", timedOut: false, interrupted: false, endedEarly: expect.stringContaining("apiKeyHelper") });
    expect(isGroupAlive(fake.calls()[0].pid)).toBe(false);
    expect(JSON.parse(readFileSync(holdPath(root), "utf-8"))).toEqual({ at: "2026-01-02T03:04:05.000Z", expected: "the key", found: "apiKeyHelper", run: work });

    const next = await startSession(request());
    expect(next.notStarted).toMatchObject({ rule: "model-hold", reason: expect.stringContaining("apiKeyHelper") });
    expect(fake.calls()).toHaveLength(1);
  });

  it("is found on the subscription as well", async () => {
    expect((await startSession(request({ environment: { FAKE_SOURCE: "ANTHROPIC_API_KEY" } }))).signInFound).toBe("wrong");
    expect(existsSync(holdPath(root))).toBe(true);
  });

  it("is told apart from one that cannot be proven, which goes on", async () => {
    set(key());
    expect(await startSession(request({ environment: { FAKE_SOURCE: "absent" } }))).toMatchObject({ signInFound: "not-proven", exitCode: 0 });
    expect(existsSync(holdPath(root))).toBe(false);
  });
});

describe("a keeper", () => {
  const settingsWith = (argv: (settingsPath: string) => string[]): Partial<SessionRequest> => ({ argv: ({ settingsPath }) => argv(settingsPath ?? "") });

  it.each<[string, () => Partial<SessionRequest>, Record<string, unknown>]>([
    ["a run", () => ({}), { exitCode: 0 }],
    ["a program that is not there", () => settingsWith(() => [join(base, "absent", "claude")]), { spawnError: expect.stringContaining("ENOENT") }],
    ["a timeout", () => ({ timeoutMs: 500, environment: { FAKE_HANG: "1" } }), { timedOut: true }],
    ["an early end", () => ({ environment: { FAKE_HANG: "1", FAKE_SOURCE: "none" } }), { signInFound: "wrong" }],
    ["a settings file that cannot be read", () => (writeFileSync(join(base, "broken.json"), "{"), { settingsPath: join(base, "broken.json") }), { notStarted: { rule: "model-settings-file" } }],
  ])("is closed after %s", async (_name, prepare, expected) => {
    set(key());
    expect(await startSession(request(prepare()))).toMatchObject(expected);
    const [keeper, ...others] = await keepers();
    expect(others).toEqual([]);
    await expectKeeperClosed(keeper);
  });

  it("is opened for a session the check on spending refuses, since that is asked last, and closed again", async () => {
    set(key());
    expect(await startSession(request({ install: { ...install, checkSpending: () => "nothing is left" } }))).toMatchObject({ notStarted: { rule: "model-spending" } });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(fake.calls()).toEqual([]);
  });

  it("is not opened for a program Duncan does not know, or on the subscription", async () => {
    set(key());
    await startSession(request({ argv: () => ["node", "-e", ""] }));
    set({ signIn: "subscription" });
    await startSession(request());
    expect(opened).not.toHaveBeenCalled();
  });
});

describe("a follower and a stop handed by the request", () => {
  const beats = (file: string): number => (existsSync(file) ? readFileSync(file, "utf-8").split("\n").length : 0);
  async function until(condition: () => boolean): Promise<void> {
    const end = Date.now() + 10_000;
    while (!condition()) {
      if (Date.now() > end) throw new Error("waited too long");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("tells the follower every line in order, with the pass and the credential hidden as in the output", async () => {
    set(key());
    const lines: string[] = [];
    const result = await startSession(request({ follow: (line) => lines.push(line), environment: { FAKE_ECHO: "1" } }));
    const [keeper] = await keepers();
    expect(lines).toEqual(result.stdout.trim().split("\n"));
    expect(lines.map((line) => (JSON.parse(line) as { type: string }).type)).toEqual(["system", "system", "result"]);
    expect(lines.at(-1)).toContain("bad credential");
    for (const line of lines) {
      expect(line).not.toContain(keeper.pass);
      expect(line).not.toContain(SECRET);
    }
  });

  it("tells it every line of a program Duncan does not know too", async () => {
    const lines: string[] = [];
    await startSession(request({ argv: () => ["node", "-e", "console.log('one'); console.log('two'); process.stdout.write('three')"], follow: (line) => lines.push(line) }));
    expect(lines).toEqual(["one", "two", "three"]);
  });

  it("ends the run and the programs it started when the signal is given, and the result says why", async () => {
    const heart = join(base, "beats");
    const stop = new AbortController();
    const running = startSession(request({ stop: stop.signal, environment: { FAKE_HANG: "1", FAKE_CHILD: heart } }));
    await until(() => beats(heart) > 2);
    stop.abort("the person stopped the session");
    const result = await running;
    expect(result).toMatchObject({ endedEarly: "the person stopped the session", timedOut: false, interrupted: false });
    expect(isGroupAlive(fake.calls()[0].pid)).toBe(false);
    const before = beats(heart);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(beats(heart)).toBe(before);
  });

  it("ends at once a run whose signal was given before it started, with a reason of its own when the signal gives none", async () => {
    const stop = new AbortController();
    stop.abort();
    const started = Date.now();
    const result = await startSession(request({ stop: stop.signal, environment: { FAKE_HANG: "1" } }));
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.endedEarly).toBe("the session was stopped");
  });

  it("runs as before without them", async () => {
    const result = await startSession(request());
    expect(result).toMatchObject({ exitCode: 0, timedOut: false, interrupted: false });
    expect(result).not.toHaveProperty("endedEarly");
  });
});

describe("a credential the service refuses", () => {
  it.each<[string, (address: string) => Record<string, unknown>]>([
    ["a key", key],
    ["a gateway", (address) => gateway("bearer", address)],
  ])("ends the session of %s at once with the reason, and the next may start", async (_name, models) => {
    const { address } = await serve({ refuseMessages: CREDENTIAL_REFUSED });
    set(models(address));
    const started = Date.now();
    const refused = await startSession(request({ environment: { FAKE_ASK: "1", FAKE_HANG: "1" } }));
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(refused).toMatchObject({ signInFound: "proven", timedOut: false, interrupted: false, endedEarly: `the session was ended: ${address} refused the credential` });
    expect(isGroupAlive(fake.calls()[0].pid)).toBe(false);
    expect(existsSync(holdPath(root))).toBe(false);
    expect(await startSession(request())).toMatchObject({ exitCode: 0, signInFound: "proven" });
  });

  it("is not any other error of it, which the session has to see to", async () => {
    await serve({ refuseMessages: VENDOR_CREDIT_SPENT });
    set(key());
    const result = await startSession(request({ environment: { FAKE_ASK: "1" } }));
    expect(result).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("credit balance") });
    expect(result).not.toHaveProperty("endedEarly");
  });
});

describe("a session that is refused", () => {
  const cases: [string, string, () => Partial<SessionRequest>][] = [
    ["a problem in the setting", "model-setting", () => (set({ signIn: "other" }), {})],
    ["a gateway's address beside a key", "model-setting", () => (set({ ...key(), address: "https://gateway.example.com" }), {})],
    ["a hold, also one that cannot be read", "model-hold", () => (mkdirSync(join(root, "assistant", "models"), { recursive: true }), writeFileSync(holdPath(root), "not JSON"), {})],
    ["the check on spending", "model-spending", () => (set(key()), { install: { ...install, checkSpending: () => "nothing is left" } })],
    ["a key with no amounts set", "spending-limit", () => (set(key()), { install: { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX } })],
    ["no credential file", "model-credential", () => (rmSync(credentialFile), set(key()), {})],
    ["a credential in a workspace", "model-credential", () => (set(key()), { install: { ...install, workspaces: [{ name: "work", dir: base }] } })],
    ["a settings file that cannot be read", "model-settings-file", () => (set(key()), writeFileSync(join(base, "broken.json"), "{"), { settingsPath: join(base, "broken.json") })],
  ];

  it.each(cases)("by %s starts no process and is told from a failure", async (_name, rule, prepare) => {
    const result = await startSession(request(prepare()));
    expect(result).toMatchObject({ notStarted: { rule }, exitCode: null, stdout: "" });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(fake.calls()).toEqual([]);
  });

  it("asks the check on spending with the sign-in and the cap, and lets the subscription and a gateway start by its own", async () => {
    const asked: unknown[] = [];
    set(gateway("bearer"));
    await startSession(request({ capUsd: 2, install: { ...install, checkSpending: (spending) => (asked.push(spending), undefined) } }));
    expect(asked).toEqual([{ signIn: "gateway", capUsd: 2, purpose: "a model session" }]);
    expect((await startSession(request({ install: { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX } }))).exitCode).toBe(0);
    set(undefined);
    expect((await startSession(request({ install: { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX } }))).exitCode).toBe(0);
  });
});

describe("a run of an agent", () => {
  const agentRequest = (environment: NodeJS.ProcessEnv = {}): AgentRunRequest => ({
    instruction: "hello",
    runDir: work,
    settingsPath: join(work, "settings.json"),
    configuration: configurationOf("fake", [], { agentCommand: [fake.program, "-p", "{instruction}", "--model", "{model}", "--settings", "{settingsPath}"] }),
    modelClass: "light",
    transcriptRoot: join(base, "transcripts"),
    install,
    environment: { ...CLEAN, ...environment },
  });

  it("gets its class of model and answers as before, with the sign-in found", async () => {
    set(gateway("api-key"));
    expect(await runAgent(agentRequest())).toMatchObject({ outcome: "completed", signInFound: "proven", reportedCost: 0.01 });
    expect(fake.calls()[0].argv).toEqual(expect.arrayContaining(["--model", "small"]));
  });

  it("says it was not started, with the rule, and not that it failed", async () => {
    set({ signIn: "other" });
    expect(await runAgent(agentRequest())).toMatchObject({ outcome: "not-started", notStarted: { rule: "model-setting" } });
  });

  it("fails when its sign-in is wrong, and starts nothing else", async () => {
    set(key());
    expect(await runAgent(agentRequest({ FAKE_SOURCE: "none" }))).toMatchObject({ outcome: "agent-failed", signInFound: "wrong", failure: expect.stringContaining("the session was ended") });
    expect(fake.calls()).toHaveLength(1);
  });

  it("holds neither the pass nor the credential when the CLI repeats it, and starts no second session", async () => {
    for (const models of [key(), gateway("bearer")]) {
      set(models);
      const run = await runAgent(agentRequest({ FAKE_ECHO: "1" }));
      expect(run).toMatchObject({ outcome: "agent-failed", answer: "bad credential [credential]", failure: expect.stringContaining("rejected [credential]") });
      expect(JSON.stringify(run)).not.toContain(SECRET);
      expect(JSON.stringify(run)).not.toContain(fake.calls().at(-1)?.environment.ANTHROPIC_API_KEY);
    }
    expect(fake.calls()).toHaveLength(2);
  });
});

describe("the limit", () => {
  const amounts = { month: 80, day: 8, session: 3, warnShare: 0.75 };
  const capOf = (call: FakeClaudeCall): string | undefined => call.argv[call.argv.indexOf("--max-budget-usd") + 1];
  const counted = (): ReturnType<typeof readStanding> => readStanding(root, amounts, new Date());

  // The install's own check on spending, not the test's.
  beforeEach(() => {
    install = { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX };
    writeSpendingLimit(root, amounts);
  });

  it("starts a key with the session's amount as its cap, and counts the cost it printed", async () => {
    set(key());
    const result = await startSession(request({ environment: { FAKE_COST: "0.37" } }));
    expect(result).toMatchObject({ exitCode: 0, capUsd: 3 });
    expect(capOf(fake.calls()[0])).toBe("3");
    expect(counted().day).toMatchObject({ spentUsd: 0.37, heldUsd: 0, leftUsd: 7.63 });
  });

  it("starts with the job's own cap when that is the least, also on a gateway, and replaces a bigger one in the command", async () => {
    set(gateway("bearer"));
    await startSession(request({ capUsd: 1.5 }));
    expect(capOf(fake.calls()[0])).toBe("1.5");
    await startSession(request({ capUsd: 2, argv: ({ settingsPath }) => [fake.program, "-p", "hello", "--max-budget-usd", "9", ...(settingsPath === undefined ? [] : ["--settings", settingsPath])] }));
    expect(capOf(fake.calls()[1])).toBe("2");
  });

  it("gives the cap of a session that had none of its own, as the recall eval's", async () => {
    set(key());
    await startSession(request());
    expect(fake.calls()[0].argv.filter((argument) => argument === "--max-budget-usd")).toHaveLength(1);
  });

  it("counts a run that was killed at its cap, until an end is entered", async () => {
    set(key());
    const result = await startSession(request({ timeoutMs: 500, capUsd: 2, environment: { FAKE_HANG: "1" } }));
    expect(result.timedOut).toBe(true);
    expect(counted().day).toMatchObject({ spentUsd: 2, heldUsd: 0 });
  });

  it("starts nothing and sets nothing aside when the amount is reached, and says why", async () => {
    set(key());
    writeSpendingLimit(root, { month: 80, day: 3, session: 3, warnShare: 0.75 });
    await startSession(request({ environment: { FAKE_COST: "2.97" } }));
    const result = await startSession(request());
    expect(result).toMatchObject({ exitCode: null, stdout: "", notStarted: { rule: "spending-limit" } });
    expect(result.notStarted?.reason).toContain("the day's amount of 3.00 dollars is reached");
    expect(fake.calls()).toHaveLength(1);
    expect(readStanding(root, { month: 80, day: 3, session: 3, warnShare: 0.75 }, new Date()).running).toBe(0);
  });

  it("gives the cap back when the process cannot be started", async () => {
    set(key());
    const result = await startSession(request({ argv: () => [join(base, "absent", "claude")] }));
    expect(result.spawnError).toContain("ENOENT");
    expect(counted()).toMatchObject({ running: 0, day: { spentUsd: 0, heldUsd: 0 } });
  });

  it.each([
    ["the service's credit spent", "Credit balance is too low", "money"],
    ["a gateway's budget spent", "API Error: 400 Budget has been exceeded! Current cost: 5.01, Max budget: 5.0", "money"],
    ["the session's own cap reached", "Reached maximum budget ($3)", undefined],
    ["a failure that is not money", "something broke", undefined],
  ])("tells a refusal over money from the words of the result: %s", async (_name, words, refusal) => {
    set(key());
    const result = await startSession(request({ environment: { FAKE_FAIL_WITH: words, FAKE_COST: "0" } }));
    expect(result.serviceRefusal).toBe(refusal);
    expect(counted().day.spentUsd).toBe(0);
  });

  it("tells every session's end to the install's observer", async () => {
    set(key());
    const ends: unknown[] = [];
    await startSession(request({ install: { ...install, observe: (result) => ends.push(result.exitCode) } }));
    await startSession(request({ install: { ...install, observe: (result) => ends.push(result.notStarted?.rule) }, argv: () => [join(base, "absent", "claude")] }));
    expect(ends).toEqual([0, undefined]);
  });

  it("tells the warning of a day nearly spent", async () => {
    set(key());
    await startSession(request({ environment: { FAKE_COST: "5" } }));
    const result = await startSession(request());
    expect(result.spendingWarning).toContain("of the day's 8.00 dollars");
  });

  it("counts a run that continues a conversation for the increase over what the conversation had reported, and never less than nothing", async () => {
    set(key());
    await startSession(request({ environment: { FAKE_COST: "0.37" } }));
    await startSession(request({ conversationCostUsd: 0.37, environment: { FAKE_COST: "0.5" } }));
    expect(counted().day.spentUsd).toBeCloseTo(0.5, 6);
    await startSession(request({ conversationCostUsd: 0.9, environment: { FAKE_COST: "0.5" } }));
    expect(counted().day.spentUsd).toBeCloseTo(0.5, 6);
  });

  it("tells the check on spending the increase alone, and counts as today a request that names nothing", async () => {
    const ends: unknown[] = [];
    install = { ...install, checkSpending: () => ({ allowed: true, ended: async (end) => void ends.push(end) }) };
    await startSession(request({ conversationCostUsd: 0.25, environment: { FAKE_COST: "1" } }));
    await startSession(request({ environment: { FAKE_COST: "1" } }));
    expect(ends).toEqual([{ costUsd: 0.75 }, { costUsd: 1, conversation: expect.stringMatching(/^fake-\d+$/) as string }]);
    set(key());
    install = { rootDir: root, workspaces: [], ...OUTSIDE_SANDBOX };
    await startSession(request({ environment: { FAKE_COST: "0.37" } }));
    await startSession(request({ environment: { FAKE_COST: "0.5" } }));
    expect(counted().day.spentUsd).toBeCloseTo(0.87, 6);
  });

  it("writes no file for the subscription and adds no cap to its command", async () => {
    const result = await startSession(request({ capUsd: 2 }));
    expect(result).toMatchObject({ exitCode: 0, capUsd: 2 });
    expect(fake.calls()[0].argv).not.toContain("--max-budget-usd");
    await startSession(request());
    expect(existsSync(spendingDir(root))).toBe(false);
  });
});

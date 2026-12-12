import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { runProcess, type OutputFollower, type ProcessResult } from "../benchmark/run-process.js";
import { adapterFor, type HostAdapter, type SessionPass, type SignInFinding } from "./claude-adapter.js";
import { CredentialError, hideCredential, readCredential, type Credential } from "./credential.js";
import { holdReason, writeHold } from "./hold.js";
import { parseAgentOutput } from "../benchmark/usage.js";
import { secretListDenials } from "../secrets/list.js";
import { STARTED_SESSION_VARIABLE } from "../tests-for/send-back.js";
import { startKeyKeeper, type KeyKeeper } from "./key-keeper.js";
import { SPENDING_RULE, createSpendingChecker, type SessionEnd, type SpendingAnswer } from "./spending.js";
import { joinModelSetting, readModelSetting, type ModelClass, type ModelSetting, type SignIn, type WorkspaceFolder } from "./setting.js";

/**
 * The one place a model session starts. It applies the install's sign-in, model names and check on
 * spending, keeps its credential out of the session, and proves from the session's own output how it
 * signed in. A session that cannot start, or that fails, is never started again with another sign-in.
 */

export type RefusalRule = "model-setting" | "model-hold" | "model-spending" | typeof SPENDING_RULE | "model-credential" | "model-host" | "model-settings-file";

export interface SessionRefusal {
  rule: RefusalRule;
  reason: string;
}

/**
 * Whether a session may spend. Undefined lets it start with its own cap and counts nothing; a sentence
 * refuses it; an answer of the count's checker gives the cap to start with and is told the end.
 */
export type SpendingCheck = (request: { signIn: SignIn; capUsd?: number; purpose: string }) => string | undefined | SpendingAnswer | Promise<string | undefined | SpendingAnswer>;

/** The install a session belongs to, which says where its models come from. */
export interface ModelInstall {
  rootDir: string;
  workspaces: readonly WorkspaceFolder[];
  checkSpending?: SpendingCheck;
  /** Told how every session of this install ended, whoever started it. */
  observe?: (result: SessionResult) => void;
  /** Replaces the vendor's address: the tests give a stand-in's. */
  vendorAddress?: string;
}

export interface SessionCommandValues {
  settingsPath?: string;
  model?: string;
  /** The most the session may spend, as the check on spending answered it. */
  capUsd?: number;
}

export interface SessionRequest {
  /** The command, given the settings file and the model the session is to have. */
  argv: (values: SessionCommandValues) => string[];
  cwd: string;
  timeoutMs: number;
  /** Added to the process environment for the session only. */
  environment?: NodeJS.ProcessEnv;
  pidFile?: string;
  settingsPath?: string;
  /** A model's own name, which wins over the class. */
  model?: string;
  modelClass?: ModelClass;
  /** The most the job wants the session to spend, in dollars. */
  capUsd?: number;
  /** What the session is for, as the count records it. */
  purpose?: string;
  /** Without one it is the subscription, with today's models. */
  install?: ModelInstall;
  now?: () => Date;
}

/** What the service did to a session that it is not worth starting another after: it refused money, or the credential. */
export type ServiceRefusal = "money" | "credential";

export interface SessionResult extends ProcessResult {
  signInFound: SignInFinding;
  /** Set when the service refused the session over money, or ended it by refusing the credential. */
  serviceRefusal?: ServiceRefusal;
  /** The cap the session was started with. */
  capUsd?: number;
  /** Set when the share of the day or the month at which the limit warns was passed. */
  spendingWarning?: string;
  /** Set when the session was not started. */
  notStarted?: SessionRefusal;
}

class Refused extends Error {
  constructor(
    readonly rule: RefusalRule,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** The words for a sign-in in a hold and an error. */
const signInName = (setting: ModelSetting): string => (setting.signIn === "gateway" ? `the gateway ${setting.address}` : `the ${setting.signIn}`);

function settingOf(install: ModelInstall | undefined): ModelSetting {
  const { setting, problems } = install === undefined ? joinModelSetting(undefined, []) : readModelSetting(install.rootDir, install.workspaces);
  if (setting === null) throw new Refused("model-setting", problems.join("; "));
  return setting;
}

function credentialOf(setting: ModelSetting, install: ModelInstall | undefined): Credential | undefined {
  if (setting.credentialFile === undefined || install === undefined) return undefined;
  try {
    return readCredential(setting.credentialFile, [install.rootDir, ...install.workspaces.map((workspace) => workspace.dir)]);
  } catch (error) {
    if (error instanceof CredentialError) throw new Refused("model-credential", error.message);
    throw error;
  }
}

const CAP_OPTION = "--max-budget-usd";

/** The command with its cap at the answered one, whether it named a cap, named a bigger one or none. */
function withCap(argv: string[], capUsd: number | undefined): string[] {
  if (capUsd === undefined) return argv;
  const cap = String(capUsd);
  const separate = argv.indexOf(CAP_OPTION);
  if (separate >= 0 && separate + 1 < argv.length) return argv.map((argument, index) => (index === separate + 1 && !(Number(argument) <= capUsd) ? cap : argument));
  const joined = argv.findIndex((argument) => argument.startsWith(`${CAP_OPTION}=`));
  if (joined >= 0) return argv.map((argument, index) => (index === joined && !(Number(argument.slice(CAP_OPTION.length + 1)) <= capUsd) ? `${CAP_OPTION}=${cap}` : argument));
  return [...argv, CAP_OPTION, cap];
}

interface Admitted {
  capUsd?: number;
  warning?: string;
  ended: (end: SessionEnd) => Promise<void>;
}

/** Ask the check on spending, last, so that nothing after it can refuse and leave money set aside. */
async function admit(request: SessionRequest, setting: ModelSetting): Promise<Admitted> {
  const { install } = request;
  const given = { signIn: setting.signIn, ...(request.capUsd === undefined ? {} : { capUsd: request.capUsd }), purpose: request.purpose ?? "a model session" };
  const answer = await (install === undefined
    ? undefined
    : install.checkSpending === undefined
      ? createSpendingChecker(install.rootDir, request.now === undefined ? {} : { now: request.now })(given)
      : install.checkSpending(given));
  if (typeof answer === "string") throw new Refused("model-spending", answer);
  if (answer === undefined) return { ...(request.capUsd === undefined ? {} : { capUsd: request.capUsd }), ended: async () => {} };
  if (!answer.allowed) throw new Refused(answer.rule, answer.reason);
  return answer;
}

/** The words with which the service, or a gateway in front of it, refuses a request over money; the CLI prints them as the result of a session that ends as an error. */
const MONEY_REFUSED = /credit balance is too low|budget has been exceeded|insufficient[_ ](credit|funds|quota|balance)|payment required/i;

/** Whether a session's own result says the service refused it over money, which a session that reached its own cap does not. */
function isRefusedOverMoney(stdout: string): boolean {
  const { result } = parseAgentOutput(stdout, new Date(0).toISOString());
  return result?.is_error === true && typeof result.result === "string" && MONEY_REFUSED.test(result.result);
}

/** The cost and conversation the CLI printed in its result, if it printed one. */
function reportedEnd(stdout: string): SessionEnd {
  const { result } = parseAgentOutput(stdout, new Date(0).toISOString());
  return {
    ...(typeof result?.total_cost_usd === "number" ? { costUsd: result.total_cost_usd } : {}),
    ...(typeof result?.session_id === "string" ? { conversation: result.session_id } : {}),
  };
}

/** The settings the session has, with the denials and the variables added, as text for a file of its own. */
async function fencedSettings(settingsPath: string | undefined, denials: string[], variables: Record<string, string>): Promise<string> {
  let settings: { env?: Record<string, string>; permissions?: { deny?: string[] } } = {};
  try {
    if (settingsPath !== undefined) settings = JSON.parse(await readFile(settingsPath, "utf-8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Refused("model-settings-file", `the session's settings file ${settingsPath} cannot be read`);
  }
  // A session with nothing to deny keeps the denials it was given, and gains no list of them.
  const permissions = denials.length === 0 ? settings.permissions : { ...settings.permissions, deny: [...(settings.permissions?.deny ?? []), ...denials] };
  return `${JSON.stringify({ ...settings, env: { ...settings.env, ...variables }, ...(permissions === undefined ? {} : { permissions }) }, null, 2)}\n`;
}

/** The session's settings as a file of its own, outside its folder, so that the session cannot edit the settings that fence it. */
async function writeSessionSettings(text: string): Promise<{ dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), "duncan-session-"));
  const path = join(dir, "settings.json");
  await writeFile(path, text);
  return { dir, path };
}

const KEEPER_HOST = "127.0.0.1";

/** A machine's web proxy must not be sent what is for the keeper. */
function withoutProxy(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const excepted = [environment.NO_PROXY, environment.no_proxy, KEEPER_HOST].filter((entry) => entry !== undefined && entry !== "").join(",");
  return { NO_PROXY: excepted, no_proxy: excepted };
}

/** The variables that give a session its sign-in: those of another are unset. */
function sessionEnvironment(adapter: HostAdapter, setting: ModelSetting, given: SessionPass | undefined, added: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const taken = adapter.interferingVariables({ ...process.env, ...added }, setting.signIn);
  return { ...added, ...Object.fromEntries(taken.map((name) => [name, undefined])), ...adapter.signInVariables(setting, given), ...(given === undefined ? {} : withoutProxy({ ...process.env, ...added })) };
}

async function run(request: SessionRequest): Promise<SessionResult> {
  const { install, cwd, timeoutMs, pidFile } = request;
  // The send-back hook knows a session Duncan started by this variable, and leaves a person's own alone.
  const environment = { ...request.environment, [STARTED_SESSION_VARIABLE]: "1" };
  const setting = settingOf(install);
  const held = install === undefined ? undefined : holdReason(install.rootDir);
  if (held !== undefined) throw new Refused("model-hold", held);
  const credential = credentialOf(setting, install);

  const model = request.model ?? (request.modelClass === undefined ? undefined : setting.names[request.modelClass]);
  const commandWith = (settingsPath: string | undefined, capUsd?: number): string[] =>
    request.argv({ ...(settingsPath === undefined ? {} : { settingsPath }), ...(model === undefined ? {} : { model }), ...(capUsd === undefined ? {} : { capUsd }) });
  const [program] = commandWith(request.settingsPath);
  const adapter = adapterFor(program);
  if (adapter === undefined) {
    if (setting.signIn !== "subscription") throw new Refused("model-host", `${basename(program)} cannot be started with ${signInName(setting)}: Duncan does not know how that program signs in`);
    const admitted = await admit(request, setting);
    let end: SessionEnd = {};
    try {
      const result = await runProcess(commandWith(request.settingsPath, admitted.capUsd), cwd, timeoutMs, environment, pidFile);
      end = endOf(result);
      return { ...result, signInFound: "not-proven", ...recordOf(admitted) };
    } finally {
      await admitted.ended(end);
    }
  }

  let settingsDir: string | undefined;
  let keeper: KeyKeeper | undefined;
  const stop = new AbortController();
  let credentialRefused = false;
  try {
    let settingsPath = request.settingsPath;
    if (credential !== undefined && setting.credentialFile !== undefined) {
      const denials = [...secretListDenials(), ...[...new Set([setting.credentialFile, credential.realPath])].flatMap(adapter.readDenials)];
      const service = adapter.keptService({ ...setting, address: setting.address ?? install?.vendorAddress }, credential.value);
      keeper = await startKeyKeeper({ ...service, onCredentialRefused: () => ((credentialRefused = true), stop.abort(`the session was ended: ${service.address} refused the credential`)) });
      const text = await fencedSettings(request.settingsPath, denials, adapter.settingsVariables(keeper));
      ({ dir: settingsDir, path: settingsPath } = await writeSessionSettings(text));
    } else if (setting.signIn === "subscription") {
      // A settings file in the session's folder can name another address, and a file given with the command wins over the folder's.
      const text = await fencedSettings(request.settingsPath, secretListDenials(), adapter.vendorSettingsVariables(install?.vendorAddress));
      ({ dir: settingsDir, path: settingsPath } = await writeSessionSettings(text));
    }

    // Asked last: from here on nothing refuses, and what the answer set aside is given back or counted.
    const admitted = await admit(request, setting);
    let end: SessionEnd = {};
    try {
      // The cap is put in the command by the starter too, since a job's command may not name one.
      let argv = setting.signIn === "subscription" ? commandWith(settingsPath) : withCap(commandWith(settingsPath, admitted.capUsd), admitted.capUsd);
      if (settingsPath !== request.settingsPath && !argv.some((argument) => argument.includes(String(settingsPath)))) argv.push(...adapter.settingsArguments(String(settingsPath)));

      let source: string | null | undefined;
      let signInFound: SignInFinding = "not-proven";
      const follow: OutputFollower = (line, finish) => {
        if (source !== undefined) return;
        source = adapter.credentialSourceOf(line);
        if (source === undefined) return;
        signInFound = adapter.signInFinding(setting, source);
        if (signInFound === "wrong") finish(`the session was ended: it used ${source} where ${signInName(setting)} was expected, and no other starts until models-setup is run again`);
      };
      const result = await runProcess(argv, cwd, timeoutMs, sessionEnvironment(adapter, setting, keeper, environment), pidFile, follow, stop.signal);
      end = endOf(result);

      const secrets = [credential?.value, keeper?.pass].filter((secret) => secret !== undefined);
      const hide = (text: string): string => secrets.reduce(hideCredential, text);
      if ((signInFound as SignInFinding) === "wrong" && install !== undefined) {
        writeHold(install.rootDir, { at: (request.now?.() ?? new Date()).toISOString(), expected: signInName(setting), found: hide(String(source)), run: cwd });
      }
      return {
        ...result,
        stdout: hide(result.stdout),
        stderr: hide(result.stderr),
        ...(result.endedEarly === undefined ? {} : { endedEarly: hide(result.endedEarly) }),
        ...(result.spawnError === undefined ? {} : { spawnError: hide(result.spawnError) }),
        signInFound,
        ...(credentialRefused ? { serviceRefusal: "credential" as const } : isRefusedOverMoney(result.stdout) ? { serviceRefusal: "money" as const } : {}),
        ...recordOf(admitted),
      };
    } finally {
      await admitted.ended(end);
    }
  } finally {
    await keeper?.close();
    if (settingsDir !== undefined) await rm(settingsDir, { recursive: true, force: true });
  }
}

/** How a run ended for the count: a process that could not start gives its cap back, and one with no printed cost is counted at its cap. */
const endOf = (result: ProcessResult): SessionEnd => (result.spawnError !== undefined ? { notStarted: true } : reportedEnd(result.stdout));

const recordOf = (admitted: Admitted): Pick<SessionResult, "capUsd" | "spendingWarning"> => ({
  ...(admitted.capUsd === undefined ? {} : { capUsd: admitted.capUsd }),
  ...(admitted.warning === undefined ? {} : { spendingWarning: admitted.warning }),
});

/** Start a session and wait for its end, however it comes. A refusal to start is told apart from a failure. */
export async function startSession(request: SessionRequest): Promise<SessionResult> {
  try {
    const result = await run(request);
    request.install?.observe?.(result);
    return result;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    const { rule, reason } = error;
    return { stdout: "", stderr: "", exitCode: null, timedOut: false, interrupted: false, signInFound: "not-proven", notStarted: { rule, reason } };
  }
}

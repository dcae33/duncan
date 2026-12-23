import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { runProcess, type OutputFollower, type ProcessResult } from "../utils/run-program.js";
import { bubblewrapCommand, makeEmptyFile } from "../sandbox/bubblewrap.js";
import { sandboxEnvironment } from "../sandbox/environment.js";
import { withHidden } from "../sandbox/hidden.js";
import { INSIDE_PROGRAM, insideArguments } from "../sandbox/inside.js";
import { describeSandbox, machineFacts, makeSandboxFolders, realPathOf, removePlacedFolders, type HostFiles, type PlacedFolder, type SandboxDoor } from "../sandbox/rules.js";
import { installStanding, trialSentence } from "../sandbox/setting.js";
import { startVendorDoor, type VendorDoor } from "../sandbox/vendor-door.js";
import { adapterFor, type HostAdapter, type SessionPass, type SignInFinding } from "./claude-adapter.js";
import { CredentialError, hideCredential, readCredential, type Credential } from "./credential.js";
import { holdReason, writeHold } from "./hold.js";
import { parseAgentOutput } from "../utils/claude-output.js";
import { secretListDenials } from "../secrets/list.js";
import { STARTED_SESSION_VARIABLE, WRITES_NOTHING_VARIABLE } from "../tests-for/send-back.js";
import { KEEPER_DOOR_PORT, startKeyKeeper, type KeyKeeper } from "./key-keeper.js";
import { SPENDING_RULE, createSpendingChecker, type SessionEnd, type SpendingAnswer } from "./spending.js";
import type { ModelClass } from "../utils/model-classes.js";
import { joinModelSetting, readModelSetting, type ModelSetting, type SignIn, type WorkspaceFolder } from "../workspaces/model-setting.js";

/**
 * The one place a model session starts. It applies the install's sign-in, model names and check on
 * spending, keeps its credential out of the session, and proves from the session's own output how it
 * signed in. A session that cannot start, or that fails, is never started again with another sign-in.
 */

export type RefusalRule = "model-setting" | "model-hold" | "model-spending" | typeof SPENDING_RULE | "model-credential" | "model-host" | "model-settings-file" | "model-sandbox";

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
  /** For the product's own tests only, which start a stand-in program on machines that may have no sandbox: set in code, never by a file, a setting or the environment. */
  outsideSandboxForTests?: boolean;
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
  /** What the conversation this run continues had already reported it cost, so that only the increase is counted. */
  conversationCostUsd?: number;
  /** Without one it is the subscription, with today's models. */
  install?: ModelInstall;
  /** The folders the session writes beside its working folder; in the sandbox it writes nowhere else. */
  writable?: readonly string[];
  /** The folders the session reads besides what every session of its kind sees. */
  readable?: readonly string[];
  /** True for a session that is given the install's sign-in, limit and denials and is not shown the install or its workspaces. */
  withoutInstall?: boolean;
  /** False for a session that writes nothing in its working folder. */
  writesWorkingFolder?: boolean;
  /** A session of the host at the install's root, which writes what a person working there writes and nothing that guards it. */
  isHostSession?: boolean;
  /** The folder that keeps the session's conversation, so that a later run can continue it. */
  conversationFolder?: string;
  /** Told each line of the output as it comes, with the credentials hidden. */
  follow?: (line: string) => void;
  /** Ends the run with its whole process group; its reason, when a sentence, is what the result says. */
  stop?: AbortSignal;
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
  /** How a session that started ran: inside the sandbox, or open, as only the product's own tests ask. */
  sandbox?: "sandboxed" | "open";
  /** Each host the session asked the door for and was refused. */
  refusedHosts?: string[];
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

/** The session's settings as a file of its own, outside its folder, so that the session cannot edit the settings that fence it: in the sandbox's folder of the session when it has one, where nothing else is beside it. */
async function writeSessionSettings(text: string, sessionFolder?: string): Promise<{ dir: string; path: string }> {
  const dir = sessionFolder === undefined ? await mkdtemp(join(tmpdir(), "duncan-session-")) : join(sessionFolder, "settings");
  if (sessionFolder !== undefined) await mkdir(dir, { mode: 0o700 });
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

/** Where the folders of sandboxed sessions are made: on disk, since a folder in memory would take from what this machine has to run on, and outside the system's temporary folder, which a session sees as its own. */
const SESSION_FOLDERS_PARENT = "/var/tmp";

const SESSION_FOLDER_PREFIX = "duncan-session-";

/** The folders a run placed in the install, kept in its session folder so that the next start takes them away when the run was killed. */
const PLACED_FILE = "placed.json";

/** Take away what the run placed, as its session folder records it, before the folder itself goes. */
async function removePlacedOf(sessionFolder: string): Promise<void> {
  let placed: PlacedFolder[];
  try {
    placed = JSON.parse(await readFile(join(sessionFolder, PLACED_FILE), "utf-8")) as PlacedFolder[];
  } catch {
    return;
  }
  if (Array.isArray(placed)) await removePlacedFolders(placed);
}

/** A process's start time in the kernel's own ticks: with its number it tells a process from another that took the number later. */
export function startTimeOf(processNumber: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${processNumber}/stat`, "utf-8");
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

/** The kernel's name for the process-number space of this process, which a starter in another one cannot be judged from. */
const processSpaceOf = (): string | undefined => {
  try {
    return /\d+/.exec(readlinkSync("/proc/self/ns/pid"))?.[0];
  } catch {
    return undefined;
  }
};

/** The prefix of a session folder: the starter's process space, number and start time, made with the folder so that no moment exists in which a folder cannot be told. */
function sessionFolderPrefix(): string {
  const space = processSpaceOf();
  const started = startTimeOf(process.pid);
  return space === undefined || started === undefined ? SESSION_FOLDER_PREFIX : `${SESSION_FOLDER_PREFIX}${space}-${process.pid}-${started}-`;
}

/**
 * Remove the folders a starter that is gone left behind, where it can be told with no doubt: the name
 * says the process space, number and start time of the starter, the space is this one, the folder is
 * ours and no process of that number started at that time. A folder of any other name is left.
 */
export async function removeLeftSessionFolders(parent: string = SESSION_FOLDERS_PARENT): Promise<void> {
  const space = processSpaceOf();
  if (space === undefined) return;
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    const match = new RegExp(`^${SESSION_FOLDER_PREFIX}${space}-(\\d+)-(\\d+)-[A-Za-z0-9]{6}$`).exec(name);
    if (match === null) continue;
    try {
      const folder = join(parent, name);
      const info = lstatSync(folder);
      if (!info.isDirectory() || info.uid !== process.getuid?.()) continue;
      const started = startTimeOf(Number(match[1]));
      if (started === match[2]) continue;
      // A process that is there but cannot be read is not judged gone; one with another start time took the number later.
      if (started === undefined && existsSync(`/proc/${match[1]}`)) continue;
      await removePlacedOf(folder);
      await rm(folder, { recursive: true, force: true });
    } catch {
      // A folder that cannot be judged stays.
    }
  }
}

/** The port of the vendor's door inside a sandbox, beside the keeper's. */
export const VENDOR_DOOR_PORT = KEEPER_DOOR_PORT + 1;

interface Fence {
  sandboxed: boolean;
  /** How this machine builds the sandbox, for a sandboxed session. */
  program?: string;
  insideProgram?: string;
}

/** The engine's mcp-server folder: beside the source the tests run, or above the built command that runs. */
export function engineFolder(): string | undefined {
  if (typeof __dirname === "string") return join(__dirname, "..", "..");
  const entry = process.argv[1] === undefined ? undefined : realPathOf(process.argv[1]);
  return entry !== undefined && basename(dirname(entry)) === "dist" ? dirname(dirname(entry)) : undefined;
}

/** Whether the session runs inside, and how; a session that should and cannot is refused, before anything is set aside. */
function fenceOf(install: ModelInstall | undefined): Fence {
  if (install?.outsideSandboxForTests === true) return { sandboxed: false };
  const standing = installStanding();
  if (standing.kind === "trial") throw new Refused("model-sandbox", trialSentence(standing));
  const folder = engineFolder();
  const insideProgram = folder === undefined ? undefined : join(folder, INSIDE_PROGRAM);
  if (insideProgram === undefined || !existsSync(insideProgram)) throw new Refused("model-sandbox", `the program that runs a session inside the sandbox is not there${insideProgram === undefined ? "" : ` at ${insideProgram}`}: build the engine again`);
  return { sandboxed: true, ...(standing.program === undefined ? {} : { program: standing.program }), insideProgram };
}

/** A door to the tests' stand-in for the vendor, on this machine: inside, the session reaches it at the same address. */
async function startStandInDoor(address: string, parent: string): Promise<{ door: SandboxDoor; close: () => Promise<void> }> {
  const url = new URL(address);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.port === "") throw new Refused("model-sandbox", `${address} is not an address on this machine, which is the only stand-in for the vendor a sandboxed session reaches`);
  const port = Number(url.port);
  const server = createServer((incoming) => {
    const outgoing = connect(port, url.hostname);
    incoming.pipe(outgoing);
    outgoing.pipe(incoming);
    outgoing.on("error", () => incoming.destroy());
    incoming.on("error", () => outgoing.destroy());
  });
  const socket = join(parent, "stand-in.sock");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  return { door: { name: "stand-in", port, socket }, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

interface InsideRun {
  fence: Fence;
  install: ModelInstall | undefined;
  sessionFolder: string;
  argv: string[];
  request: SessionRequest;
  signIn: SignIn;
  settingsPath: string | undefined;
  doors: SandboxDoor[];
  /** What the session's environment is made of, apart from the starter's short list. */
  job: NodeJS.ProcessEnv;
  adapterVariables?: Record<string, string>;
  takenAway?: readonly string[];
  hostFiles?: HostFiles;
  follow?: OutputFollower;
  stop?: AbortSignal;
}

/** Run the session's command through the program inside, in bubblewrap, with the environment the description gives and no other. */
async function runInside(run: InsideRun): Promise<ProcessResult> {
  const { request, sessionFolder, fence } = run;
  const environment = sandboxEnvironment({ starter: process.env, job: run.job, writesNothing: request.writesWorkingFolder === false, ...(run.adapterVariables === undefined ? {} : { adapter: run.adapterVariables }), ...(run.takenAway === undefined ? {} : { takenAway: run.takenAway }) });
  const facts = machineFacts({ ...process.env, ...run.job }, run.job.HOME ?? homedir(), run.hostFiles);
  const insideProgram = String(fence.insideProgram);
  const description = describeSandbox(
    run.install,
    {
      workingFolder: request.cwd,
      ...(request.writesWorkingFolder === undefined ? {} : { writesWorkingFolder: request.writesWorkingFolder }),
      ...(request.writable === undefined ? {} : { writable: request.writable }),
      ...(request.readable === undefined ? {} : { readable: request.readable }),
      ...(request.withoutInstall === true ? { withoutInstall: true } : {}),
      ...(request.isHostSession === true ? { isHostSession: true } : {}),
      ...(request.conversationFolder === undefined ? {} : { transcriptsFolder: request.conversationFolder }),
      ...(run.settingsPath === undefined || !run.settingsPath.startsWith(`${sessionFolder}/`) ? {} : { settingsFile: run.settingsPath }),
      sessionFolder,
      signIn: run.signIn,
      doors: run.doors,
      environment,
      // The program inside and node, wherever they are: an install shows them already, a checkout's tests do not. A session without the install is shown the program its command names too.
      starterFiles: [insideProgram, join(dirname(dirname(dirname(insideProgram))), "package.json"), process.execPath, ...(request.withoutInstall === true && isAbsolute(run.argv[0]) ? [run.argv[0]] : [])],
    },
    facts,
  );
  const placed = await makeSandboxFolders(description);
  if (placed.length > 0) await writeFile(join(sessionFolder, PLACED_FILE), JSON.stringify(placed));
  const command = bubblewrapCommand(withHidden(description, run.install), [process.execPath, ...insideArguments(insideProgram, description.doors, run.argv)], {
    program: String(fence.program),
    emptyFile: makeEmptyFile(sessionFolder),
  });
  return runProcess(command.argv, request.cwd, request.timeoutMs, command.environment, request.pidFile, run.follow, run.stop, { environmentAlone: true });
}

async function run(request: SessionRequest): Promise<SessionResult> {
  const { install, cwd, timeoutMs, pidFile } = request;
  // The send-back hook knows a session Duncan started by this variable, and leaves a person's own alone; it does not check one that writes nothing.
  const environment = { ...request.environment, [STARTED_SESSION_VARIABLE]: "1", ...(request.writesWorkingFolder === false ? { [WRITES_NOTHING_VARIABLE]: "1" } : {}) };
  const setting = settingOf(install);
  const held = install === undefined ? undefined : holdReason(install.rootDir);
  if (held !== undefined) throw new Refused("model-hold", held);
  const credential = credentialOf(setting, install);

  const model = request.model ?? (request.modelClass === undefined ? undefined : setting.names[request.modelClass]);
  const commandWith = (settingsPath: string | undefined, capUsd?: number): string[] =>
    request.argv({ ...(settingsPath === undefined ? {} : { settingsPath }), ...(model === undefined ? {} : { model }), ...(capUsd === undefined ? {} : { capUsd }) });
  const [program] = commandWith(request.settingsPath);
  const adapter = adapterFor(program);
  if (adapter === undefined && setting.signIn !== "subscription") throw new Refused("model-host", `${basename(program)} cannot be started with ${signInName(setting)}: Duncan does not know how that program signs in`);
  const fence = fenceOf(install);
  if (fence.sandboxed) await removeLeftSessionFolders();
  const sessionFolder = fence.sandboxed ? await mkdtemp(join(SESSION_FOLDERS_PARENT, sessionFolderPrefix())) : undefined;
  const sandbox = fence.sandboxed ? ("sandboxed" as const) : ("open" as const);

  let settingsDir: string | undefined;
  let keeper: KeyKeeper | undefined;
  let vendorDoor: VendorDoor | undefined;
  let standInDoor: { door: SandboxDoor; close: () => Promise<void> } | undefined;
  const stop = new AbortController();
  const stopAsked = (): void => stop.abort(stoppedReason(request.stop));
  if (request.stop?.aborted === true) stopAsked();
  request.stop?.addEventListener("abort", stopAsked);
  let credentialRefused = false;
  try {
    if (adapter === undefined) {
      let settingsPath = request.settingsPath;
      if (sessionFolder !== undefined && settingsPath !== undefined) settingsPath = await ownCopy(settingsPath, sessionFolder);
      const admitted = await admit(request, setting);
      let end: SessionEnd = {};
      try {
        const argv = commandWith(settingsPath, admitted.capUsd);
        const follow = followerOf(request, (line) => line);
        const result =
          sessionFolder === undefined
            ? await runProcess(argv, cwd, timeoutMs, environment, pidFile, follow, stop.signal)
            : await runInside({ fence, install, sessionFolder, argv, request, signIn: setting.signIn, settingsPath, doors: [], job: environment, ...(follow === undefined ? {} : { follow }), stop: stop.signal });
        end = endOf(result, request.conversationCostUsd);
        return { ...result, signInFound: "not-proven", sandbox, ...recordOf(admitted) };
      } finally {
        await admitted.ended(end);
      }
    }

    let settingsPath = request.settingsPath;
    if (credential !== undefined && setting.credentialFile !== undefined) {
      const denials = [...secretListDenials(), ...[...new Set([setting.credentialFile, credential.realPath])].flatMap(adapter.readDenials)];
      const service = adapter.keptService({ ...setting, address: setting.address ?? install?.vendorAddress }, credential.value);
      const kept = { ...service, onCredentialRefused: () => ((credentialRefused = true), stop.abort(`the session was ended: ${service.address} refused the credential`)) };
      keeper = sessionFolder === undefined ? await startKeyKeeper(kept) : await startKeyKeeper(kept, { port: KEEPER_DOOR_PORT, parent: sessionFolder });
      const text = await fencedSettings(request.settingsPath, denials, adapter.settingsVariables(keeper));
      ({ dir: settingsDir, path: settingsPath } = await writeSessionSettings(text, sessionFolder));
    } else if (setting.signIn === "subscription") {
      // A settings file in the session's folder can name another address, and a file given with the command wins over the folder's.
      const text = await fencedSettings(request.settingsPath, secretListDenials(), adapter.vendorSettingsVariables(install?.vendorAddress));
      ({ dir: settingsDir, path: settingsPath } = await writeSessionSettings(text, sessionFolder));
      if (sessionFolder !== undefined) {
        vendorDoor = await startVendorDoor({ hosts: install?.vendorAddress === undefined ? adapter.vendorHosts : [], port: VENDOR_DOOR_PORT, parent: sessionFolder });
        if (install?.vendorAddress !== undefined) standInDoor = await startStandInDoor(install.vendorAddress, sessionFolder);
      }
    } else if (sessionFolder !== undefined && settingsPath !== undefined) {
      settingsPath = await ownCopy(settingsPath, sessionFolder);
    }

    // Asked last: from here on nothing refuses, and what the answer set aside is given back or counted.
    const admitted = await admit(request, setting);
    let end: SessionEnd = {};
    try {
      // The cap is put in the command by the starter too, since a job's command may not name one.
      let argv = setting.signIn === "subscription" ? commandWith(settingsPath) : withCap(commandWith(settingsPath, admitted.capUsd), admitted.capUsd);
      if (settingsPath !== request.settingsPath && !argv.some((argument) => argument.includes(String(settingsPath)))) argv.push(...adapter.settingsArguments(String(settingsPath)));

      const secrets = [credential?.value, keeper?.pass].filter((secret) => secret !== undefined);
      const hide = (text: string): string => secrets.reduce(hideCredential, text);
      const followed = followerOf(request, hide);
      let source: string | null | undefined;
      let signInFound: SignInFinding = "not-proven";
      const follow: OutputFollower = (line, finish) => {
        followed?.(line, finish);
        if (source !== undefined) return;
        source = adapter.credentialSourceOf(line);
        if (source === undefined) return;
        signInFound = adapter.signInFinding(setting, source);
        if (signInFound === "wrong") finish(`the session was ended: it used ${source} where ${signInName(setting)} was expected, and no other starts until models-setup is run again`);
      };
      const result =
        sessionFolder === undefined
          ? await runProcess(argv, cwd, timeoutMs, sessionEnvironment(adapter, setting, keeper, environment), pidFile, follow, stop.signal)
          : await runInside({
              fence,
              install,
              sessionFolder,
              argv,
              request,
              signIn: setting.signIn,
              settingsPath,
              doors: [keeper?.door, vendorDoor?.door, standInDoor?.door].filter((door) => door !== undefined),
              job: environment,
              adapterVariables: { ...adapter.sandboxVariables, ...adapter.signInVariables(setting, keeper), ...(vendorDoor === undefined ? {} : adapter.doorVariables(vendorDoor.address)) },
              takenAway: adapter.interferingVariables({ ...process.env, ...environment }, setting.signIn),
              hostFiles: adapter.files,
              follow,
              stop: stop.signal,
            });
      end = endOf(result, request.conversationCostUsd);

      if ((signInFound as SignInFinding) === "wrong" && install !== undefined) {
        writeHold(install.rootDir, { at: (request.now?.() ?? new Date()).toISOString(), expected: signInName(setting), found: hide(String(source)), run: cwd });
      }
      const refusedHosts = vendorDoor?.refused() ?? [];
      return {
        ...result,
        stdout: hide(result.stdout),
        stderr: hide(result.stderr),
        ...(result.endedEarly === undefined ? {} : { endedEarly: hide(result.endedEarly) }),
        ...(result.spawnError === undefined ? {} : { spawnError: hide(result.spawnError) }),
        signInFound,
        sandbox,
        ...(refusedHosts.length === 0 ? {} : { refusedHosts }),
        ...(credentialRefused ? { serviceRefusal: "credential" as const } : isRefusedOverMoney(result.stdout) ? { serviceRefusal: "money" as const } : {}),
        ...recordOf(admitted),
      };
    } finally {
      await admitted.ended(end);
    }
  } finally {
    request.stop?.removeEventListener("abort", stopAsked);
    await keeper?.close();
    await vendorDoor?.close();
    await standInDoor?.close();
    if (settingsDir !== undefined && sessionFolder === undefined) await rm(settingsDir, { recursive: true, force: true });
    if (sessionFolder !== undefined) {
      await removePlacedOf(sessionFolder);
      await rm(sessionFolder, { recursive: true, force: true });
    }
  }
}

/** What a stop asked by the request's signal says in the result. */
const stoppedReason = (signal: AbortSignal | undefined): string => (typeof signal?.reason === "string" ? signal.reason : "the session was stopped");

/** The request's follower, given each line with what must not be written down hidden. */
const followerOf = (request: SessionRequest, hide: (text: string) => string): OutputFollower | undefined => (request.follow === undefined ? undefined : (line) => request.follow?.(hide(line)));

/** The job's settings file copied whole into the session's own folder, so that the folder the sandbox shows holds nothing else; a file that is not there stays as it is named. */
async function ownCopy(settingsPath: string, sessionFolder: string): Promise<string> {
  let text: string;
  try {
    text = await readFile(settingsPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return settingsPath;
    throw new Refused("model-settings-file", `the session's settings file ${settingsPath} cannot be read`);
  }
  return (await writeSessionSettings(text, sessionFolder)).path;
}

/** How a run ended for the count: a process that could not start gives its cap back, and one with no printed cost is counted at its cap. */
function endOf(result: ProcessResult, conversationCostUsd: number | undefined): SessionEnd {
  if (result.spawnError !== undefined) return { notStarted: true };
  const end = reportedEnd(result.stdout);
  if (conversationCostUsd === undefined || end.costUsd === undefined) return end;
  // The CLI reports a continued conversation's whole total; the increase is taken here, so the conversation is not named for the count to take it again.
  return { costUsd: Math.max(0, end.costUsd - conversationCostUsd) };
}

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

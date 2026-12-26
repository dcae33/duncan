import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { currentBootId, dropEmptyLock, lockDeadline, releaseLock, tryLock } from "../heavy/registry.js";
// The folders of sandboxed sessions lie on disk, since a folder in memory would take from what this machine has to run on, and outside the system's temporary folder, which a session sees as its own.
import { readPlain } from "../utils/plain-read.js";
import { replacePlain } from "../utils/plain-write.js";
import { isStarterGone, processSpaceOf, RUN_FILE, SESSION_FOLDER_PREFIX, SESSION_FOLDERS_PARENT, startTimeOf, whoseFolder, type OwnerOf } from "../utils/session-folders.js";
import { runProcess, type OutputFollower, type ProcessResult } from "../utils/run-program.js";
import { bubblewrapCommand, expectedMounts, makeEmptyFile } from "../sandbox/bubblewrap.js";
import { lookAtRepositories, newSince, type RepositoryLook } from "../sandbox/git-names.js";
import { sandboxEnvironment } from "../sandbox/environment.js";
import { withHidden } from "../sandbox/hidden.js";
import { CHANGED_FOLDER, INSIDE_PROGRAM, insideArguments } from "../sandbox/inside.js";
import { ReachRefused, describeSandbox, machineFacts, makeSandboxFolders, type SandboxDescription, type SessionReach, realPathOf, removePlacedFolders, type HostFiles, type PlacedFolder, type SandboxDoor } from "../sandbox/rules.js";
import { installStanding, trialSentence } from "../sandbox/setting.js";
import { startVendorDoor, type VendorDoor } from "../sandbox/vendor-door.js";
import { adapterFor, type HostAdapter, type SessionPass, type SignInFinding } from "./claude-adapter.js";
import { CredentialError, hideCredential, readCredential, type Credential } from "./credential.js";
import { holdReason, writeHold } from "./hold.js";
import { parseAgentOutput } from "../utils/claude-output.js";
import { passFileDenials, secretListDenials } from "../secrets/list.js";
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

export type RefusalRule = "model-setting" | "model-hold" | "model-spending" | typeof SPENDING_RULE | "model-credential" | "model-host" | "model-settings-file" | "model-sandbox" | "model-cap";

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
  /** For the product's own tests only: where the run folders and the account's home are, and who is said to own a folder. Set in code alone, as the line above. */
  foldersForTests?: RunFolders;
}

/** Where a run's folders lie; without them, where the product has them. */
export interface RunFolders {
  runs?: string;
  home?: string;
  ownerOf?: OwnerOf;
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
  /** Given to the program on its input, which is closed after it; without it the program is given none. */
  input?: string;
  settingsPath?: string;
  /** A model's own name, which wins over the class. */
  model?: string;
  modelClass?: ModelClass;
  /** The most the job wants the session to spend, in dollars. */
  capUsd?: number;
  /** Refuse the session where its cap could not be held, as on a subscription, rather than run it without. */
  mustHoldCap?: boolean;
  /** Told the cap the check on spending answered, when nothing refuses any more and before the program starts. */
  beforeRun?: (capUsd: number | undefined) => void;
  /** What the session is for, as the count records it. */
  purpose?: string;
  /** Whom the session is for: its requests carry this to a gateway that is set to be told. */
  name?: string;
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
  /** A session at the install's root that only reads: it sees what a session of the host sees, and writes what the install's hooks write and nothing else of the install. */
  readsOnly?: boolean;
  /** The folder that keeps the session's conversation, so that a later run can continue it. */
  conversationFolder?: string;
  /** A session that reads and writes the folders named and its working folder, which is its own, and sees nothing else of the install. */
  reach?: Omit<SessionReach, "engine" | "finish">;
  /** Told what the person should know of the run's view, before the session starts. */
  tell?: (sentence: string) => void;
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
  /** Set where no program was started, so nothing was spent. */
  programNeverRan?: true;
  /** Set when the session was not started. */
  notStarted?: SessionRefusal;
  /** How a session that started ran: inside the sandbox, or open, as only the product's own tests ask. */
  sandbox?: "sandboxed" | "open";
  /** Each host the session asked the door for and was refused. */
  refusedHosts?: string[];
}

/** Told what could not be done after a run, or beside it: it is said once and changes nothing about how the run ended. */
type Failed = (what: string, error: unknown) => void;

/** A note that cannot be kept changes nothing about the run. */
function say(request: SessionRequest, sentence: string): void {
  try {
    request.tell?.(sentence);
  } catch {
    // As above.
  }
}

/** What did not go after the work was done, gathered so that it is said once. */
function gathered(request: SessionRequest): { failed: Failed; after: (what: string, step: () => unknown) => Promise<void>; tellAll: () => void } {
  const failures: string[] = [];
  const failed: Failed = (what, error) => void failures.push(`${what} (${(error as Error).message})`);
  return {
    failed,
    after: async (what, step) => {
      try {
        await step();
      } catch (error) {
        failed(what, error);
      }
    },
    tellAll: () => {
      if (failures.length > 0) say(request, `After this run: ${failures.join("; ")}.`);
    },
  };
}

/** Results of runs in which no program was started, so nothing was spent. */
const neverStarted = new WeakSet<ProcessResult>();

/** A start that a fault of this machine ended: a run that failed. */
function failedStart(request: SessionRequest, error: unknown, sentence: string = startFault(error)): ProcessResult {
  say(request, sentence);
  const result = { stdout: "", stderr: (error as Error).message, exitCode: null, timedOut: false, interrupted: false, endedEarly: sentence };
  neverStarted.add(result);
  return result;
}

function startFault(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  const why = code === "ENOSPC" || code === "EDQUOT" ? `the disk is full: ${message}` : message;
  return `The session did not start (${why}). The message can be sent again once that is mended.`;
}

/** What says the machine could not, as opposed to what a folder changing under the sandbox raises. */
const MACHINE_FAULTS = new Set(["ENOSPC", "EDQUOT", "EACCES", "EPERM", "EROFS", "EMFILE", "ENFILE", "EIO", "ENOMEM"]);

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

/** Where the CLI keeps its sign-in for a run of this environment: as the path names it and by its real path. */
function signInPaths(files: HostFiles, environment: NodeJS.ProcessEnv): string[] {
  const written = join(machineFacts(environment, environment.HOME ?? homedir(), files).host?.folder ?? "", files.signIn);
  return [...new Set([written, realPathOf(written)])];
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

/** A keeper that cannot be told changes nothing about the run. */
function tellCap(request: SessionRequest, capUsd: number | undefined): void {
  try {
    request.beforeRun?.(capUsd);
  } catch {
    // As above.
  }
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
    if (settingsPath !== undefined) settings = JSON.parse(readPlain(settingsPath));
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

/**
 * What a run stands on of the things placed in the install, what another run placed among them. It is
 * kept in its session folder, where no session can write, so that a placed thing is taken away only by
 * the last run that stands on it, and by the next start when a starter was killed.
 */
const PLACED_FILE = "placed.json";

async function recordRun(description: SandboxDescription, sessionFolder: string): Promise<void> {
  const written = description.recorded ?? description.written ?? description.paths.filter((entry) => entry.access === "writable" && entry.from === undefined).map((entry) => entry.path);
  // Put in place whole, since a record read half written says that the run may write anything.
  replacePlain(join(sessionFolder, RUN_FILE), JSON.stringify({ written, repositories: description.repositories ?? [], whole: description.whole ?? [], boot: currentBootId() }));
}

/** What Duncan itself could not have, which keeps a run from starting. */
class StartFault extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const lockFault = (error: unknown): StartFault => new StartFault(`Duncan's lock in the account's state folder could not be taken: ${(error as Error).message}`, (error as NodeJS.ErrnoException).code);

/**
 * The lock every install of the account shares, as they share the run folders: below the home the system names
 * for the account, whatever a program is told, in a folder for the account alone that no session is shown.
 */
function readyLock(home: string | undefined): string {
  try {
    const at = home ?? userInfo().homedir;
    if (!isAbsolute(at) || !statSync(at).isDirectory()) throw new Error(`the account's home ${at} is no folder`);
    const folder = join(at, ".local", "state", "duncan");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const lock = join(folder, "placed.lock");
    for (const path of [folder, lock]) {
      const found = lstatSync(path, { throwIfNoEntry: false });
      if (found !== undefined && (!found.isDirectory() || found.uid !== process.getuid?.())) throw new Error(`${path} is no folder of this account`);
    }
    if ((lstatSync(folder).mode & 0o077) !== 0) chmodSync(folder, 0o700);
    return lock;
  } catch (error) {
    throw lockFault(error);
  }
}

/** Keeps a run's look and record apart from another's removal. It is the engine's lock for files, taken by the registry's calls, since the module of the file helpers reads the install's settings as it loads. */
async function underPlacedLock<T>(at: RunFolders, failed: Failed, action: (lock: string) => Promise<T>): Promise<T> {
  const lock = readyLock(at.home);
  const deadline = lockDeadline();
  try {
    while (!tryLock(lock, deadline)) await new Promise((wake) => setTimeout(wake, 20));
  } catch (error) {
    // A taking that a fault stopped may have left the folder it made.
    dropEmptyLock(lock);
    throw lockFault(error);
  }
  try {
    return await action(lock);
  } finally {
    try {
      releaseLock(lock);
    } catch (error) {
      failed("the lock could not be taken away", error);
    }
  }
}

async function recordedPlaced(sessionFolder: string): Promise<PlacedFolder[]> {
  try {
    const placed = JSON.parse(await readFile(join(sessionFolder, PLACED_FILE), "utf-8")) as PlacedFolder[];
    return Array.isArray(placed) ? placed.filter((thing) => typeof thing?.path === "string") : [];
  } catch {
    return [];
  }
}

/** What the runs beside this one stand on: those of this account whose session folders lie beside its own and whose starters are not gone. */
async function placedByOthers(sessionFolder: string, ownerOf: OwnerOf | undefined): Promise<PlacedFolder[]> {
  const parent = dirname(sessionFolder);
  const others = readdirSync(parent).filter((name) => name.startsWith(SESSION_FOLDER_PREFIX) && name !== basename(sessionFolder));
  const lists = others.map((name) => {
    const folder = join(parent, name);
    const whose = whoseFolder(folder, ownerOf);
    if (whose === "unknown") throw new StartFault(`it could not be seen whose ${folder} is`);
    return whose === "own" && !isStarterGone(parent, name) ? recordedPlaced(folder) : [];
  });
  return (await Promise.all(lists)).flat();
}

/** Makes the folders of a description and records what the run stands on, which the caller does under the lock. */
async function makeAndRecord(description: SandboxDescription, sessionFolder: string, ownerOf: OwnerOf | undefined): Promise<void> {
  await recordRun(description, sessionFolder);
  const others = await placedByOthers(sessionFolder, ownerOf);
  const made: PlacedFolder[] = [];
  try {
    await makeSandboxFolders(description, made);
  } finally {
    const shown = new Set(description.paths.map((entry) => entry.path));
    const adopted = new Map(others.filter((placed) => shown.has(placed.path) && !made.some((own) => own.path === placed.path)).map((placed) => [placed.path, placed]));
    // Outer before inner, so that the removal, which goes backwards, takes the inner first.
    const relied = [...made, ...adopted.values()].sort((first, second) => first.path.length - second.path.length);
    if (relied.length > 0) {
      try {
        await writeFile(join(sessionFolder, PLACED_FILE), JSON.stringify(relied));
      } catch (error) {
        // Unrecorded, it would never be taken away.
        await removePlacedFolders(made);
        throw error;
      }
    }
  }
}

/** Take away what the run stood on that no other run stands on, before its folder goes. */
async function removePlacedOf(sessionFolder: string, at: RunFolders, failed: Failed): Promise<void> {
  // A run that stood on nothing needs no lock to go, and only its own starter writes what it stood on.
  if ((await recordedPlaced(sessionFolder)).length === 0) return;
  await underPlacedLock(at, failed, async () => {
    const mine = await recordedPlaced(sessionFolder);
    const held = new Set((await placedByOthers(sessionFolder, at.ownerOf)).map((placed) => placed.path));
    await removePlacedFolders(mine.filter((placed) => !held.has(placed.path)));
    await rm(join(sessionFolder, PLACED_FILE), { force: true });
  });
}

/** Folders of runs of this process that have ended and could not be cleared away: the next start tries again. */
const leftHere = new Set<string>();

/** The end of a run's own folder. One that cannot go keeps no record of a run, since its run has ended. */
async function clearRunFolder(folder: string, at: RunFolders, failed: Failed): Promise<void> {
  try {
    await removePlacedOf(folder, at, failed);
    await rm(folder, { recursive: true, force: true });
    leftHere.delete(folder);
  } catch (error) {
    leftHere.add(folder);
    await rm(join(folder, RUN_FILE), { force: true }).catch(() => {});
    failed("its folder could not be cleared away and is tried again at the next start", error);
  }
}

export { startTimeOf };

/** The prefix of a session folder: the starter's process space, number and start time, made with the folder so that no moment exists in which a folder cannot be told. */
export function sessionFolderPrefix(): string {
  const space = processSpaceOf();
  const started = startTimeOf(process.pid);
  return space === undefined || started === undefined ? SESSION_FOLDER_PREFIX : `${SESSION_FOLDER_PREFIX}${space}-${process.pid}-${started}-`;
}

/** Remove the folders a starter that is gone left behind, where they are ours; a folder of any other name is left. */
export async function removeLeftSessionFolders(parent: string = SESSION_FOLDERS_PARENT, at: RunFolders = {}, failed: Failed = () => {}): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names.filter((entry) => entry.startsWith(SESSION_FOLDER_PREFIX))) {
    const folder = join(parent, name);
    // A folder that cannot be judged stays.
    if (whoseFolder(folder, at.ownerOf) !== "own" || !isStarterGone(parent, name)) continue;
    try {
      if (!lstatSync(folder).isDirectory()) continue;
      await removePlacedOf(folder, at, failed);
      await rm(folder, { recursive: true, force: true });
    } catch (error) {
      failed("a folder of an earlier run could not be cleared away", error);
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

/** The sentence of an install that is a trial, where a session of it would have to run inside; for who has to know before anything is made. */
export function trialRefusal(install: ModelInstall): string | undefined {
  if (install.outsideSandboxForTests === true) return undefined;
  const standing = installStanding();
  return standing.kind === "trial" ? trialSentence(standing) : undefined;
}

/** Whether an install's sessions run outside the sandbox, which the product's tests alone ask; what else runs a session's work asks it here. */
export const runsOutsideForTests = (install: ModelInstall | undefined): boolean => install?.outsideSandboxForTests === true;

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
  folders: RunFolders;
  failed: Failed;
}

/** Run the session's command through the program inside, in bubblewrap, with the environment the description gives and no other. */
async function runInside(run: InsideRun): Promise<ProcessResult> {
  const { request, sessionFolder, fence } = run;
  const environment = sandboxEnvironment({ starter: process.env, job: run.job, writesNothing: request.writesWorkingFolder === false, ...(run.adapterVariables === undefined ? {} : { adapter: run.adapterVariables }), ...(run.takenAway === undefined ? {} : { takenAway: run.takenAway }) });
  const facts = machineFacts({ ...process.env, ...run.job }, run.job.HOME ?? homedir(), run.hostFiles);
  const insideProgram = String(fence.insideProgram);
  // The look at what is there and the record of what the run stands on are one step to every other run.
  const build = async (lock: string): Promise<SandboxDescription> => {
    const description = describeSandbox(
      run.install,
      {
        workingFolder: request.cwd,
        ...(request.writesWorkingFolder === undefined ? {} : { writesWorkingFolder: request.writesWorkingFolder }),
        ...(request.writable === undefined ? {} : { writable: request.writable }),
        ...(request.readable === undefined ? {} : { readable: request.readable }),
        ...(request.withoutInstall === true ? { withoutInstall: true } : {}),
        ...(request.isHostSession === true ? { isHostSession: true } : {}),
        ...(request.readsOnly === true ? { readsOnly: true } : {}),
        ...(request.conversationFolder === undefined ? {} : { transcriptsFolder: request.conversationFolder }),
        ...(request.reach === undefined ? {} : { reach: { ...request.reach, engine: dirname(dirname(dirname(insideProgram))), finish: (view: SandboxDescription) => withHidden(view, run.install) } }),
        ...(run.settingsPath === undefined || !run.settingsPath.startsWith(`${sessionFolder}/`) ? {} : { settingsFile: run.settingsPath }),
        sessionFolder,
        signIn: run.signIn,
        doors: run.doors,
        environment,
        // The program inside and node, wherever they are: an install shows them already, a checkout's tests do not. A session without the install is shown the program its command names too.
        starterFiles: [insideProgram, join(dirname(dirname(dirname(insideProgram))), "package.json"), process.execPath, ...((request.withoutInstall === true || request.reach !== undefined) && isAbsolute(run.argv[0]) ? [run.argv[0]] : [])],
      },
      facts,
    );
    // Searched before anything is made: the search can show a repository read-only whole, in which nothing is then placed.
    const searched = withHidden(description, run.install);
    for (const note of searched.notes ?? []) say(request, note);
    // The lock is for the starters alone, also in a session whose view would take it in.
    searched.hidden = [...searched.hidden, String(realPathOf(dirname(lock)))];
    await makeAndRecord(searched, sessionFolder, run.folders.ownerOf);
    return searched;
  };
  let command;
  let written: string[] | undefined;
  let before: RepositoryLook | undefined;
  try {
    const description = await underPlacedLock(run.folders, run.failed, build);
    written = description.written;
    command = await commandFor(description, run, insideProgram);
    if (written !== undefined && request.tell !== undefined) before = tellingFailure(request, () => lookAtRepositories(written ?? []));
  } catch (error) {
    return notBuilt(request, error);
  }
  const result = await runProcess(command.argv, request.cwd, request.timeoutMs, command.environment, request.pidFile, run.follow, run.stop, { environmentAlone: true, ...inputOf(request) });
  const seen = before;
  if (seen !== undefined) tellingFailure(request, () => newSince(seen, written ?? [], request.reach !== undefined).forEach((sentence) => say(request, sentence)));
  return toldOfChange(request, result);
}

/** A look for new repositories, whose failure is told and changes nothing about the run. */
function tellingFailure<T>(request: SessionRequest, look: () => T): T | undefined {
  try {
    return look();
  } catch (error) {
    say(request, `The look for repositories made in this run failed: ${(error as Error).message}`);
    return undefined;
  }
}

/** The command that runs inside, with the file of what the program inside is to find mounted. */
async function commandFor(description: SandboxDescription, run: InsideRun, insideProgram: string): Promise<{ argv: string[]; environment: Record<string, string> }> {
  const emptyFile = makeEmptyFile(run.sessionFolder);
  const expected = expectedMounts(description, emptyFile);
  const mountsFile = expected === undefined ? undefined : join(run.sessionFolder, "mounts.json");
  if (mountsFile !== undefined) await writeFile(mountsFile, JSON.stringify(expected));
  return bubblewrapCommand(description, [process.execPath, ...insideArguments(insideProgram, description.doors, run.argv, mountsFile)], {
    program: String(run.fence.program),
    emptyFile,
    ...(mountsFile === undefined ? {} : { mountsFile }),
  });
}

const CHANGED_SENTENCE = (folder: string | undefined): string => `A folder changed while the sandbox was being built${folder === undefined ? "" : ` (${folder})`}, so the session did not start: the message can be sent again.`;

/** A sandbox that could not be worked out or made, which a folder changing under it can cause: a run that failed, and never the end of the starter. */
function notBuilt(request: SessionRequest, error: unknown): ProcessResult {
  // Said as a session that was not started too, so that whoever waits with a message keeps it.
  if (error instanceof ReachRefused) return Object.assign(failedStart(request, error, `The session did not start: ${error.message}`), { notStarted: { rule: "model-reach", reason: error.message } });
  const { code, path, message } = error as NodeJS.ErrnoException;
  const isOfMachine = error instanceof StartFault || MACHINE_FAULTS.has(code ?? "");
  return failedStart(request, error, isOfMachine ? startFault(error) : `${CHANGED_SENTENCE(path)} ${message}`);
}

/** A start the program inside ended, told in the person's words. Nothing is read from it about spending: an agent could end the same way. */
function toldOfChange(request: SessionRequest, result: ProcessResult): ProcessResult {
  if (result.stdout !== "" || !result.stderr.startsWith(CHANGED_FOLDER)) return result;
  const sentence = CHANGED_SENTENCE(result.stderr.slice(CHANGED_FOLDER.length).split("\n")[0]);
  say(request, sentence);
  return { ...result, endedEarly: sentence };
}

async function run(request: SessionRequest): Promise<SessionResult> {
  const { install, cwd, timeoutMs, pidFile } = request;
  // The send-back hook knows a session Duncan started by this variable, and leaves a person's own alone; it does not check one that writes nothing.
  const environment = { ...request.environment, [STARTED_SESSION_VARIABLE]: "1", ...(request.writesWorkingFolder === false ? { [WRITES_NOTHING_VARIABLE]: "1" } : {}) };
  const setting = settingOf(install);
  if (request.mustHoldCap === true && request.capUsd !== undefined && setting.signIn === "subscription") throw new Refused("model-cap", "No cap can be held on a subscription, so the session was not started.");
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
  if (request.reach !== undefined && !fence.sandboxed) throw new Refused("model-sandbox", "A session with a reach needs the sandbox, which is what holds it.");
  const folders = install?.foldersForTests ?? {};
  const runs = folders.runs ?? SESSION_FOLDERS_PARENT;
  const { failed, after, tellAll } = gathered(request);
  if (fence.sandboxed) {
    for (const left of [...leftHere].filter((folder) => dirname(folder) === runs)) await clearRunFolder(left, folders, failed);
    await removeLeftSessionFolders(runs, folders, failed);
  }
  let sessionFolder: string | undefined;
  try {
    if (fence.sandboxed) sessionFolder = await mkdtemp(join(runs, sessionFolderPrefix()));
  } catch (error) {
    tellAll();
    throw error;
  }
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
        tellCap(request, admitted.capUsd);
        const follow = followerOf(request, (line) => line);
        const result =
          sessionFolder === undefined
            ? await runProcess(argv, cwd, timeoutMs, environment, pidFile, follow, stop.signal, inputOf(request))
            : await runInside({ fence, install, sessionFolder, argv, request, signIn: setting.signIn, settingsPath, doors: [], job: environment, folders, failed, ...(follow === undefined ? {} : { follow }), stop: stop.signal });
        end = endOf(result, request.conversationCostUsd);
        return { ...result, signInFound: "not-proven", sandbox, ...recordOf(admitted), ...neverRanOf(end) };
      } finally {
        await after("what it spent could not be recorded", () => admitted.ended(end));
      }
    }

    // Whatever else it may read, a run that only reads or has a reach is never shown the CLI's own sign-in by its tools.
    const signInDenials = request.readsOnly === true || request.reach !== undefined ? signInPaths(adapter.files, { ...process.env, ...environment }).flatMap(adapter.readDenials) : [];
    const passDenials = install === undefined ? [] : passFileDenials(install.rootDir);
    let settingsPath = request.settingsPath;
    if (credential !== undefined && setting.credentialFile !== undefined) {
      const denials = [...secretListDenials(), ...signInDenials, ...passDenials, ...[...new Set([setting.credentialFile, credential.realPath])].flatMap(adapter.readDenials)];
      const service = adapter.keptService({ ...setting, address: setting.address ?? install?.vendorAddress }, credential.value);
      const naming = { header: setting.nameHeader, name: request.name, takenOut: setting.takenOut ?? [] };
      const kept = { ...service, naming, onCredentialRefused: () => ((credentialRefused = true), stop.abort(`the session was ended: ${service.address} refused the credential`)) };
      keeper = sessionFolder === undefined ? await startKeyKeeper(kept) : await startKeyKeeper(kept, { port: KEEPER_DOOR_PORT, parent: sessionFolder });
      const text = await fencedSettings(request.settingsPath, denials, adapter.settingsVariables(keeper));
      ({ dir: settingsDir, path: settingsPath } = await writeSessionSettings(text, sessionFolder));
    } else if (setting.signIn === "subscription") {
      // A settings file in the session's folder can name another address, and a file given with the command wins over the folder's.
      const text = await fencedSettings(request.settingsPath, [...secretListDenials(), ...signInDenials, ...passDenials], adapter.vendorSettingsVariables(install?.vendorAddress));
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
      tellCap(request, admitted.capUsd);
      const result =
        sessionFolder === undefined
          ? await runProcess(argv, cwd, timeoutMs, sessionEnvironment(adapter, setting, keeper, environment), pidFile, follow, stop.signal, inputOf(request))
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
              folders,
              failed,
              adapterVariables: { ...adapter.sandboxVariables, ...adapter.signInVariables(setting, keeper), ...(vendorDoor === undefined ? {} : adapter.doorVariables(vendorDoor.address)) },
              takenAway: adapter.interferingVariables({ ...process.env, ...environment }, setting.signIn),
              hostFiles: adapter.files,
              follow,
              stop: stop.signal,
            });
      end = endOf(result, request.conversationCostUsd);

      if ((signInFound as SignInFinding) === "wrong" && install !== undefined) {
        await after("the hold on a wrong sign-in could not be written", () => writeHold(install.rootDir, { at: (request.now?.() ?? new Date()).toISOString(), expected: signInName(setting), found: hide(String(source)), run: cwd }));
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
        ...neverRanOf(end),
      };
    } finally {
      await after("what it spent could not be recorded", () => admitted.ended(end));
    }
  } finally {
    request.stop?.removeEventListener("abort", stopAsked);
    await after("the key keeper did not close", () => keeper?.close());
    await after("the door to the vendor did not close", () => vendorDoor?.close());
    await after("the door to the stand-in did not close", () => standInDoor?.close());
    const own = settingsDir;
    if (own !== undefined && sessionFolder === undefined) await after("its settings could not be cleared away", () => rm(own, { recursive: true, force: true }));
    if (sessionFolder !== undefined) await clearRunFolder(sessionFolder, folders, failed);
    tellAll();
  }
}

const inputOf = (request: SessionRequest): { input?: string } => (request.input === undefined ? {} : { input: request.input });

/** What a stop asked by the request's signal says in the result. */
const stoppedReason = (signal: AbortSignal | undefined): string => (typeof signal?.reason === "string" ? signal.reason : "the session was stopped");

/** The request's follower, given each line with what must not be written down hidden. */
function followerOf(request: SessionRequest, hide: (text: string) => string): OutputFollower | undefined {
  if (request.follow === undefined) return undefined;
  let isSaid = false;
  return (line) => {
    try {
      request.follow?.(hide(line));
    } catch (error) {
      if (!isSaid) say(request, `A line of this run could not be passed on (${(error as Error).message}); the run goes on.`);
      isSaid = true;
    }
  };
}

/** The job's settings file copied whole into the session's own folder, so that the folder the sandbox shows holds nothing else; a file that is not there stays as it is named. */
async function ownCopy(settingsPath: string, sessionFolder: string): Promise<string> {
  let text: string;
  try {
    text = readPlain(settingsPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return settingsPath;
    throw new Refused("model-settings-file", `the session's settings file ${settingsPath} cannot be read`);
  }
  return (await writeSessionSettings(text, sessionFolder)).path;
}

/** How a run ended for the count: a process that could not start gives its cap back, and one with no printed cost is counted at its cap. */
function endOf(result: ProcessResult, conversationCostUsd: number | undefined): SessionEnd {
  if (result.spawnError !== undefined || result.neverBegan === true || neverStarted.has(result)) return { notStarted: true };
  const end = reportedEnd(result.stdout);
  if (conversationCostUsd === undefined || end.costUsd === undefined) return end;
  // The CLI reports a continued conversation's whole total; the increase is taken here, so the conversation is not named for the count to take it again.
  return { costUsd: Math.max(0, end.costUsd - conversationCostUsd) };
}

const neverRanOf = (end: SessionEnd): Pick<SessionResult, "programNeverRan"> => (end.notStarted === true ? { programNeverRan: true } : {});

const recordOf = (admitted: Admitted): Pick<SessionResult, "capUsd" | "spendingWarning"> => ({
  ...(admitted.capUsd === undefined ? {} : { capUsd: admitted.capUsd }),
  ...(admitted.warning === undefined ? {} : { spendingWarning: admitted.warning }),
});

/** Start a session and wait for its end, however it comes. A refusal to start is told apart from a failure. */
export async function startSession(request: SessionRequest): Promise<SessionResult> {
  let result: SessionResult;
  try {
    result = await run(request);
  } catch (error) {
    if (error instanceof Refused) {
      const { rule, reason } = error;
      return { stdout: "", stderr: "", exitCode: null, timedOut: false, interrupted: false, signInFound: "not-proven", notStarted: { rule, reason } };
    }
    // Whoever starts a session is promised an answer.
    result = { ...failedStart(request, error), signInFound: "not-proven" };
  }
  try {
    request.install?.observe?.(result);
  } catch (error) {
    say(request, `How this session ended could not be recorded (${(error as Error).message}).`);
  }
  return result;
}

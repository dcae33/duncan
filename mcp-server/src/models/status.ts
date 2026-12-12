import { checkSandbox } from "../sandbox/bubblewrap.js";
import { readSandboxSetting, SANDBOX_SETTING_FILE } from "../sandbox/setting.js";
import { existsSync } from "node:fs";
import { claudeAdapter } from "./claude-adapter.js";
import { CredentialError, readCredential } from "./credential.js";
import { readBudgetOfSetting } from "./gateway-budget.js";
import { holdReason } from "./hold.js";
import { firstLimitLineFor, limitPath, readSpendingLimit } from "./limit.js";
import { readStanding, warningOfStanding } from "./spending.js";
import { MODEL_CLASSES, readModelSetting, type ModelSetting, type WorkspaceFolder } from "./setting.js";

/** What the next model session of an install would use, one line for each thing. It writes, starts and sends nothing. */
export interface ModelsStatus {
  signIn: string;
  address: string;
  credential: string;
  models: string[];
  hold: string;
  /** The names of variables set here that a session does not get, never their values. */
  environment: string;
  /** The lines on money: on a key and a gateway only, never on the subscription. */
  spending?: SpendingStatus;
  /** Whether the sessions of this install would be sandboxed, refused or open. */
  sandbox: SandboxStatus;
  problems: string[];
}

/** What the next session would be, in the words the starter refuses a session in. */
export interface SandboxStatus {
  /** Whether this machine can build the sandbox: bubblewrap's version, or the reason it cannot with the line that installs it. */
  machine: string;
  /** What session-sandbox.yaml says, or that nothing is set. */
  setting: string;
  /** What the next session would be. */
  sessions: string;
}

export interface SpendingStatus {
  amounts: string;
  today: string;
  month: string;
  /** What sessions with no end hold. */
  setAside: string;
  warning: string;
  /** A gateway's key budget; it is asked only when the command is given check. */
  budget?: string;
}

const NOT_READ = "unknown while the setting has a problem";
const NONE = "none";

function credentialLine(setting: ModelSetting, outside: string[]): string {
  if (setting.credentialFile === undefined) return "none needed: the subscription's own sign-in, which Duncan does not read";
  try {
    readCredential(setting.credentialFile, outside);
    return `in place, in ${setting.credentialFile}`;
  } catch (error) {
    if (error instanceof CredentialError) return `not usable: ${error.message}`;
    throw error;
  }
}

const dollars = (amount: number): string => `${amount.toFixed(2)} dollars`;

/** What the limit and the count say, in one line each. It reads and writes nothing else. */
function spendingStatus(rootDir: string, signIn: "key" | "gateway", now: Date): SpendingStatus {
  const limit = readSpendingLimit(rootDir);
  const unknown = "not known without amounts";
  if (limit.state === "none") {
    const amounts =
      signIn === "key"
        ? `none set in ${limitPath(rootDir)}, so no session will start. A person sets them in a terminal: ${firstLimitLineFor(rootDir)}`
        : `none set in ${limitPath(rootDir)}: sessions start on the gateway's budget alone, and what is spent is not counted against anything`;
    return { amounts, today: unknown, month: unknown, setAside: unknown, warning: unknown };
  }
  if (limit.state === "wrong") {
    return { amounts: `cannot be read, so no session starts: ${limit.problems.join("; ")}`, today: unknown, month: unknown, setAside: unknown, warning: unknown };
  }
  const { amounts } = limit;
  const described = `month ${dollars(amounts.month)}, day ${dollars(amounts.day)}, session ${dollars(amounts.session)}, warning at ${Math.round(amounts.warnShare * 100)}%`;
  try {
    const standing = readStanding(rootDir, amounts, now);
    const line = (period: { amountUsd: number; spentUsd: number; heldUsd: number; leftUsd: number }): string =>
      `${dollars(period.spentUsd + period.heldUsd)} counted of ${dollars(period.amountUsd)}, ${dollars(period.leftUsd)} left`;
    return {
      amounts: described,
      today: line(standing.day),
      month: line(standing.month),
      setAside:
        standing.running === 0 ? "nothing: no session is running or without an end" : `${dollars(standing.month.heldUsd)} by ${standing.running} session${standing.running === 1 ? "" : "s"} with no end yet, counted at their caps`,
      warning: warningOfStanding(standing) ?? "none: the share is not reached",
    };
  } catch (error) {
    const why = `the count cannot be read, so no session starts: ${(error as Error).message}`;
    return { amounts: described, today: why, month: why, setAside: why, warning: why };
  }
}

/** The sandbox part of the status, and the setting's problems, for the commands that say how this machine stands. */
export function sandboxStatus(rootDir: string, environment: NodeJS.ProcessEnv): { status: SandboxStatus; problems: string[] } {
  const check = checkSandbox(environment);
  const reading = readSandboxSetting(rootDir);
  const machine = check.available ? `can build the sandbox: bubblewrap ${check.version}` : `cannot build the sandbox: ${check.reason}. Install bubblewrap with: ${check.installLine}`;
  const refusal = `would be refused: sessions run in the sandbox and this machine cannot build one: ${check.reason}. Install bubblewrap with: ${check.installLine}`;
  if (reading.state === "wrong") {
    return {
      status: { machine, setting: `wrong, so no session starts until it is mended: ${reading.problems.join("; ")}`, sessions: "would be refused: the setting that says whether sessions run in the sandbox is wrong" },
      problems: reading.problems,
    };
  }
  const setting = reading.state === "open" ? `open, set in ${reading.path}: sessions run outside the sandbox` : existsSync(reading.path) ? `sandboxed, set in ${reading.path}` : `sandboxed, as nothing is set (${SANDBOX_SETTING_FILE} is not there)`;
  const sessions = reading.state === "open" ? "open, outside the sandbox, by this install's setting" : check.available ? "sandboxed" : refusal;
  return { status: { machine, setting, sessions }, problems: [] };
}

export function modelsStatus(rootDir: string, workspaces: readonly WorkspaceFolder[], environment: NodeJS.ProcessEnv, now: Date = new Date()): ModelsStatus {
  const { setting, problems, gateway } = readModelSetting(rootDir, workspaces);
  const taken = claudeAdapter.interferingVariables(environment, setting?.signIn ?? "subscription");
  const sandbox = sandboxStatus(rootDir, environment);
  return {
    signIn: setting === null ? "no session starts until the problems below are solved" : `${setting.signIn}, ${setting.signInFrom === "default" ? "as nothing is set" : "set on this machine"}`,
    address: gateway !== undefined ? `${gateway.address}, from ${gateway.from}${gateway.confirmed ? "" : ", not confirmed on this machine"}` : setting === null ? NOT_READ : `${NONE} set: the vendor's own`,
    credential: setting === null ? NOT_READ : credentialLine(setting, [rootDir, ...workspaces.map((workspace) => workspace.dir)]),
    models: setting === null ? [] : MODEL_CLASSES.map((modelClass) => `${modelClass}: ${setting.names[modelClass]}${setting.namesSet[modelClass] === undefined ? "" : " (set)"}`),
    hold: holdReason(rootDir) ?? NONE,
    environment: taken.length === 0 ? "nothing set here would interfere" : `taken away from every session: ${taken.join(", ")}`,
    ...(setting === null || setting.signIn === "subscription"
      ? {}
      : { spending: { ...spendingStatus(rootDir, setting.signIn, now), ...(setting.signIn === "gateway" ? { budget: "not asked: the command is run with check to ask the gateway" } : {}) } }),
    sandbox: sandbox.status,
    problems: [...problems, ...sandbox.problems],
  };
}

/** The same with a gateway's key budget asked of the gateway, which only the command given check does. */
export async function modelsStatusChecked(rootDir: string, workspaces: readonly WorkspaceFolder[], environment: NodeJS.ProcessEnv, now: Date = new Date(), timeoutMs?: number): Promise<ModelsStatus> {
  const status = modelsStatus(rootDir, workspaces, environment, now);
  const { setting } = readModelSetting(rootDir, workspaces);
  if (setting === null || setting.signIn !== "gateway" || status.spending === undefined) return status;
  const budget = await readBudgetOfSetting(setting, [rootDir, ...workspaces.map((workspace) => workspace.dir)], timeoutMs);
  const line = budget.known
    ? `${dollars(budget.spentUsd)} spent of ${dollars(budget.maxUsd)}, ${dollars(budget.leftUsd)} left at the gateway`
    : `not known: ${budget.reason}`;
  return { ...status, spending: { ...status.spending, budget: line } };
}

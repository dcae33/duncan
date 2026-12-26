import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadSettings } from "../config-root.js";
import { TRIAL_HAS, TRIAL_LACKS, becomingFull, installStanding, trialSentence } from "../sandbox/setting.js";
import { SANDBOX_SETTING_FILE } from "../secrets/vendor-files.js";
import { claudeAdapter } from "./claude-adapter.js";
import { CredentialError, readCredential } from "./credential.js";
import { readBudgetOfSetting } from "./gateway-budget.js";
import { holdReason } from "./hold.js";
import { firstLimitLineFor, limitPath, readSpendingLimit } from "./limit.js";
import { readStanding, warningOfStanding } from "./spending.js";
import type { SandboxStatus } from "../setup/status.js";
import { MODEL_CLASSES } from "../utils/model-classes.js";
import { HOST_PROGRAM_KEY } from "../workspaces/part-settings.js";
import { readModelSetting, type ModelSetting, type WorkspaceFolder } from "../workspaces/model-setting.js";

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
  /** Whether this install is full or a trial, and whether its sessions would be sandboxed or refused. */
  sandbox: SandboxStatus;
  /** Said where sessions may be started with a name and no request carries it. */
  names?: string;
  problems: string[];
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

/** Only a host that a program runs takes names, so only there is a missing header worth a line. */
function namesLine(rootDir: string, setting: ModelSetting): { names?: string } {
  if (setting.nameHeader !== undefined || (loadSettings(rootDir)[HOST_PROGRAM_KEY] ?? null) === null) return {};
  return { names: "a program runs this install's console and may start sessions with a name, and no request carries a name: only a gateway is told one, in the header models-setup takes as nameHeader" };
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

/** The sandbox part of the status, for the commands that say how this install stands. It reads no setting. */
export function sandboxStatus(rootDir: string, environment: NodeJS.ProcessEnv): SandboxStatus {
  const standing = installStanding(environment);
  const oldFile = join(rootDir, SANDBOX_SETTING_FILE);
  const oldSetting = existsSync(oldFile) ? { oldSetting: `${oldFile} is no longer read, whatever it says: the sessions Duncan starts run in the sandbox, or are refused on a trial. It may be removed; Duncan leaves it in place.` } : {};
  if (standing.kind === "full") return { install: "full: this machine can build the sandbox, and the sessions Duncan starts run in it", machine: `can build the sandbox: bubblewrap ${standing.version}`, sessions: "sandboxed", ...oldSetting };
  return {
    install: `trial: this machine cannot build the sandbox: ${standing.reason}. A trial has ${TRIAL_HAS}. It lacks ${TRIAL_LACKS}. ${becomingFull(standing)}`,
    machine: `cannot build the sandbox: ${standing.reason}${standing.fullLine === undefined ? "" : `. Install bubblewrap with: ${standing.fullLine}`}`,
    sessions: `would be refused: ${trialSentence(standing)}`,
    ...oldSetting,
  };
}

export function modelsStatus(rootDir: string, workspaces: readonly WorkspaceFolder[], environment: NodeJS.ProcessEnv, now: Date = new Date()): ModelsStatus {
  const { setting, problems, gateway, unusedSharedAddress } = readModelSetting(rootDir, workspaces);
  const taken = claudeAdapter.interferingVariables(environment, setting?.signIn ?? "subscription");
  const sandbox = sandboxStatus(rootDir, environment);
  return {
    signIn: setting === null ? "no session starts until the problems below are solved" : `${setting.signIn}, ${setting.signInFrom === "default" ? "as nothing is set" : "set on this machine"}`,
    address: gateway !== undefined ? `${gateway.address}, from ${gateway.from}${gateway.confirmed ? "" : ", not confirmed on this machine"}` : setting === null ? NOT_READ : `${NONE} set: the vendor's own${unusedSharedAddress === undefined ? "" : `. The address workspace ${unusedSharedAddress} shares does not count with the sign-in "${setting.signIn}"`}`,
    credential: setting === null ? NOT_READ : credentialLine(setting, [rootDir, ...workspaces.map((workspace) => workspace.dir)]),
    models: setting === null ? [] : MODEL_CLASSES.map((modelClass) => `${modelClass}: ${setting.names[modelClass]}${setting.namesSet[modelClass] === undefined ? "" : " (set)"}`),
    hold: holdReason(rootDir) ?? NONE,
    environment: taken.length === 0 ? "nothing set here would interfere" : `taken away from every session: ${taken.join(", ")}`,
    ...(setting === null || setting.signIn === "subscription"
      ? {}
      : { spending: { ...spendingStatus(rootDir, setting.signIn, now), ...(setting.signIn === "gateway" ? { budget: "not asked: the command is run with check to ask the gateway" } : {}) } }),
    sandbox,
    ...(setting === null ? {} : namesLine(rootDir, setting)),
    problems,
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

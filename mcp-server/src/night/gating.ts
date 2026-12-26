import type { UsageReading } from "../utils/claude-output.js";
import { readBudgetOfSetting } from "../models/gateway-budget.js";
import { readSpendingLimit } from "../models/limit.js";
import { loadSettings } from "../config-root.js";
import { MODELS_KEY, readModelSetting, type ModelSetting, type SignIn } from "../workspaces/model-setting.js";
import { readStanding, warningOfStanding, type Standing } from "../models/spending.js";
import { decideGate, type BudgetFigures, type GateDecision, type GateRequest, type SpendingFigures } from "./gate.js";
import { readAllRecords, latestReading, type JobKind } from "./records.js";
import type { NightContext } from "./runner.js";
import { readOverrideCeiling, weeklyUse } from "./weekly.js";

/** Of a refused setting: the sign-in as the machine's part writes it, which may name none that there is, and the starter's reason. */
export function signInOf(context: Pick<NightContext, "install">): { signIn?: string; signInRefusal?: string } {
  const { install } = context;
  if (install === undefined) return { signIn: "subscription" };
  const { setting, problems } = readModelSetting(install.rootDir, install.workspaces);
  if (setting !== null) return { signIn: setting.signIn };
  const written = (loadSettings(install.rootDir)[MODELS_KEY] as { signIn?: unknown } | undefined)?.signIn;
  return { ...(typeof written === "string" ? { signIn: written } : {}), signInRefusal: problems.join("; ") };
}

/** Whether the night's sessions run on the subscription; with a refused setting none runs on anything. */
export function isOnSubscription(context: Pick<NightContext, "install">): boolean {
  const { signIn, signInRefusal } = signInOf(context);
  return signIn === "subscription" && signInRefusal === undefined;
}

/** What the limit has left, read from the count and never written to it. */
function spendingFigures(rootDir: string, now: Date): SpendingFigures {
  const limit = readSpendingLimit(rootDir);
  if (limit.state === "none") return { state: "none" };
  if (limit.state === "wrong") return { state: "wrong", reason: limit.problems.join("; ") };
  try {
    const { day, month } = readStanding(rootDir, limit.amounts, now);
    // The order the starter takes the least in, so a tie names the same amount.
    const candidates = [
      { boundBy: "session" as const, leftUsd: limit.amounts.session },
      { boundBy: "day" as const, leftUsd: day.leftUsd },
      { boundBy: "month" as const, leftUsd: month.leftUsd },
    ];
    const bound = candidates.reduce((least, candidate) => (candidate.leftUsd <= least.leftUsd ? candidate : least));
    const period = bound.boundBy === "month" ? month : bound.boundBy === "day" ? day : undefined;
    return {
      state: "set",
      amountUsd: period?.amountUsd ?? limit.amounts.session,
      spentUsd: period === undefined ? 0 : period.spentUsd + period.heldUsd,
      leftUsd: bound.leftUsd,
      boundBy: bound.boundBy,
    };
  } catch (error) {
    return { state: "wrong", reason: (error as Error).message };
  }
}

const budgetFigures = (setting: ModelSetting, rootDir: string, workspaceDirs: string[]): Promise<BudgetFigures> => readBudgetOfSetting(setting, [rootDir, ...workspaceDirs]);

/** The sign-in and, for a key or a gateway, what is left to spend. */
async function moneyFor(context: NightContext, kind: JobKind, now: Date): Promise<Pick<GateRequest, "signIn" | "isSettingRefused" | "spending" | "budget">> {
  const { install } = context;
  if (install === undefined) return {};
  const { setting } = readModelSetting(install.rootDir, install.workspaces);
  if (setting === null) return { isSettingRefused: true };
  if (setting.signIn === "subscription") return {};
  if (kind === "free") return { signIn: setting.signIn };
  const spending = spendingFigures(install.rootDir, now);
  if (setting.signIn !== "gateway") return { signIn: setting.signIn, spending };
  return { signIn: setting.signIn, spending, budget: await budgetFigures(setting, install.rootDir, install.workspaces.map((workspace) => workspace.dir)) };
}

/** The gate's answer for a job, from the records on file, the weekly override, the reading the night holds and what the install has left to spend. Asking sets nothing aside. */
export async function gateFor(
  context: NightContext,
  reading: UsageReading | undefined,
  kind: JobKind,
  estimate: number | undefined,
  now = context.now(),
): Promise<GateDecision> {
  const records = (await readAllRecords(context.paths)).map((entry) => entry.record);
  const used = weeklyUse(records, reading ?? latestReading(records), now);
  const weeklyCeiling = used.resetsAt === undefined ? undefined : await readOverrideCeiling(context.paths, used.resetsAt);
  return decideGate({
    now,
    ...(reading === undefined ? {} : { reading }),
    kind,
    ...(estimate === undefined ? {} : { estimate }),
    weeklyUse: used.use,
    ...(weeklyCeiling === undefined ? {} : { weeklyCeiling }),
    environment: context.environment,
    ...(await moneyFor(context, kind, now)),
  });
}

/** nights/<date>/money.json: what a night on a key or a gateway left to spend, written at its end. */
export const MONEY_FILE = "money.json";

/** What the install has left to spend at the end of a night on a key or a gateway, kept beside the night's records so the report can say it. */
export interface NightMoney {
  signIn: SignIn;
  /** The limit's amounts: none set, a file that is wrong, or the standing. */
  limit: { state: "none" } | { state: "wrong"; reason: string } | { state: "set"; standing: Standing; warning?: string };
  /** A gateway's key budget; absent for a key. */
  budget?: BudgetFigures;
}

export async function nightMoney(context: NightContext, now: Date): Promise<NightMoney | undefined> {
  const { install } = context;
  if (install === undefined) return undefined;
  const { setting } = readModelSetting(install.rootDir, install.workspaces);
  if (setting === null || setting.signIn === "subscription") return undefined;
  const reading = readSpendingLimit(install.rootDir);
  let limit: NightMoney["limit"];
  if (reading.state === "none") limit = { state: "none" };
  else if (reading.state === "wrong") limit = { state: "wrong", reason: reading.problems.join("; ") };
  else {
    try {
      const standing = readStanding(install.rootDir, reading.amounts, now);
      const warning = warningOfStanding(standing);
      limit = { state: "set", standing, ...(warning === undefined ? {} : { warning }) };
    } catch (error) {
      limit = { state: "wrong", reason: (error as Error).message };
    }
  }
  return {
    signIn: setting.signIn,
    limit,
    ...(setting.signIn === "gateway" ? { budget: await budgetFigures(setting, install.rootDir, install.workspaces.map((workspace) => workspace.dir)) } : {}),
  };
}

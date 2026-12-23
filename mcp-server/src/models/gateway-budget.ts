import { claudeAdapter } from "./claude-adapter.js";
import { CredentialError, readCredential } from "./credential.js";
import type { ModelSetting } from "../workspaces/model-setting.js";

/**
 * What a key has spent and may spend at a gateway, asked of the gateway with the key itself. A gateway
 * that does not answer, refuses, answers in another shape or sets no budget on the key is not known,
 * with the reason; it is never read as nothing spent.
 */

/** The LiteLLM proxy's information on the key that asks. */
export const DEFAULT_BUDGET_PATH = "/key/info";

const ANSWER_TIMEOUT_MS = 10_000;

export type GatewayBudget =
  | { known: true; spentUsd: number; maxUsd: number; leftUsd: number }
  | { known: false; reason: string };

export interface BudgetRequest {
  setting: Pick<ModelSetting, "signIn" | "address" | "credentialKind" | "budgetPath" | "namesSet">;
  credential: string;
  timeoutMs?: number;
}

const unknown = (reason: string): GatewayBudget => ({ known: false, reason });
const isAmount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

export async function readGatewayBudget(request: BudgetRequest): Promise<GatewayBudget> {
  const { setting, credential } = request;
  if (setting.address === undefined) return unknown("the install has no gateway address");
  const url = `${setting.address}${setting.budgetPath ?? DEFAULT_BUDGET_PATH}`;
  const { credentialHeader } = claudeAdapter.keptService(setting, credential);

  let status: number;
  let body: unknown;
  try {
    // A redirect would carry the key to an address nobody confirmed.
    const response = await fetch(url, { headers: credentialHeader, redirect: "manual", signal: AbortSignal.timeout(request.timeoutMs ?? ANSWER_TIMEOUT_MS) });
    status = response.status;
    body = await response.json().catch(() => null);
  } catch (error) {
    // The message of a failed request can quote its headers, so only what kind of failure it was is passed on.
    const { name, cause } = error as { name?: string; cause?: { code?: unknown } };
    const code = typeof cause?.code === "string" ? ` (${cause.code})` : "";
    return unknown(name === "TimeoutError" ? `${setting.address} did not answer within ${(request.timeoutMs ?? ANSWER_TIMEOUT_MS) / 1000} seconds` : `${setting.address} did not answer${code}`);
  }

  if (status >= 300 && status < 400) return unknown(`${setting.address} answered with a redirect (status ${status}), which is not followed`);
  if (status === 401 || status === 403) return unknown(`${setting.address} refused the key (status ${status})`);
  if (status !== 200) return unknown(`${setting.address} answered with status ${status} for ${setting.budgetPath ?? DEFAULT_BUDGET_PATH}`);

  const info = (body as { info?: unknown } | null)?.info;
  if (typeof info !== "object" || info === null) return unknown(`${setting.address} answered in a shape this version does not know: no info of the key`);
  const { spend, max_budget: maxBudget } = info as { spend?: unknown; max_budget?: unknown };
  if (maxBudget === null || maxBudget === undefined) return unknown(`the key has no budget set at ${setting.address}`);
  if (!isAmount(maxBudget) || !isAmount(spend)) return unknown(`${setting.address} answered in a shape this version does not know: spend and max_budget are not amounts`);
  return { known: true, spentUsd: spend, maxUsd: maxBudget, leftUsd: Math.max(0, maxBudget - spend) };
}

/** A setting's budget, with its credential read from the file the setting names, which must lie outside the folders given. */
export async function readBudgetOfSetting(setting: ModelSetting, outside: readonly string[], timeoutMs?: number): Promise<GatewayBudget> {
  if (setting.credentialFile === undefined) return unknown("the gateway has no credential file");
  try {
    const credential = readCredential(setting.credentialFile, outside);
    return await readGatewayBudget({ setting, credential: credential.value, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  } catch (error) {
    if (error instanceof CredentialError) return unknown(`the credential cannot be used: ${error.message}`);
    throw error;
  }
}

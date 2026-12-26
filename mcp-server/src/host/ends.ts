import { killLiveGroups } from "../utils/process-group.js";
import { NetworkProblem } from "./network.js";
import { ProgramProblem } from "./program.js";
import { HostSettingError } from "./runs.js";

/**
 * How serve ends, as a service manager reads it: an orderly end; a fault that may pass by itself, after
 * which it is worth starting again; and one that will not, after which it is not. The last two are the
 * system's own codes for a temporary failure and a wrong configuration.
 */
export const SERVE_ENDS = { orderly: 0, mayPass: 75, willNotPass: 78 } as const;

/** A fault nobody named counts as one that may pass: the service manager gives up after several in a row. */
export const endOfFault = (fault: unknown): number =>
  fault instanceof HostSettingError || fault instanceof ProgramProblem || (fault instanceof NetworkProblem && !fault.mayPass) ? SERVE_ENDS.willNotPass : SERVE_ENDS.mayPass;

/** How long an orderly stop may take before the host ends all the same. */
export const STOP_LIMIT_MS = 20_000;

/** The orderly end, within its limit: false when it was not over in time, and then what the runs started is ended all the same. */
export async function endWithin(end: () => Promise<void>, limitMs: number = STOP_LIMIT_MS): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const isOver = await Promise.race([
    end().then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), limitMs);
    }),
  ]);
  clearTimeout(timer);
  if (!isOver) await killLiveGroups();
  return isOver;
}

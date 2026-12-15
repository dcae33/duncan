import { mkdirSync } from "node:fs";
import type { ModelInstall } from "../../models/session";

/**
 * The tests of what a session does, as against where it runs, start their stub programs outside the
 * sandbox, by a value only code hands the starter. What runs inside is the sandbox tests' part.
 */

export const OUTSIDE_SANDBOX = { outsideSandboxForTests: true } as const;

/** An install with nothing in it, whose sessions run outside the sandbox: the subscription, today's models. */
export function openInstall(rootDir: string): ModelInstall {
  mkdirSync(rootDir, { recursive: true });
  return { rootDir, workspaces: [], ...OUTSIDE_SANDBOX };
}

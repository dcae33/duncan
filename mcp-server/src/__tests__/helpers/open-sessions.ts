import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelInstall } from "../../models/session";
import { SANDBOX_SETTING_FILE } from "../../sandbox/setting";

/**
 * The tests of what a session does, as against where it runs, start their stub programs open: a person's
 * setting in the install they give, as a person would write it. What runs inside is the sandbox tests' part.
 */

export function setSessionsOpen(rootDir: string): void {
  mkdirSync(rootDir, { recursive: true });
  writeFileSync(join(rootDir, SANDBOX_SETTING_FILE), "sessions: open\n");
}

/** An install with nothing in it but the setting that runs its sessions open: the subscription, today's models. */
export function openInstall(rootDir: string): ModelInstall {
  setSessionsOpen(rootDir);
  return { rootDir, workspaces: [] };
}

import type { SetupState } from "./state.js";

/**
 * The hard setup gate. Only the project-workflow commands are gated; every
 * other command — the setup command itself, the tutorial's commands
 * (gen-init-files, sync-wrappers, recall, the loop commands), and every
 * read-only command — passes by construction, so the tutorial can never lock
 * itself out. Grandfathering lives in the state model (absent file → not gated),
 * so this predicate is a pure function of state + command.
 */

/** The commands blocked while setup is incomplete. Everything else passes. */
export const GATED_COMMANDS = new Set<string>([
  "init",
  "create-spec",
  "create-plan",
  "claim-task",
  "update-status",
  "complete",
]);

/** Whether `command` must be refused given the current setup state. Pure. */
export function isBlocked(state: SetupState, command: string): boolean {
  return state.gated && GATED_COMMANDS.has(command);
}

/** The error message shown when a gated command is refused. */
export function gateMessage(command: string): string {
  return `Setup is incomplete, so "${command}" is gated. Run /start-here to configure this install (or an approved \`setup skip\` for expert use). This gate is invisible once setup completes; delete .ai/setup-state.yaml to opt out entirely.`;
}

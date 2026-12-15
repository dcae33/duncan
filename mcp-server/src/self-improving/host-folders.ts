/**
 * Where the product generates each supported host's files, relative to the root. Kept apart from the
 * generators, which read the install's configuration, so that the sandbox's rules can name them too.
 */

/** Where Claude Code looks for skills. */
export const SKILLS_WRAPPER_HOME = ".claude/skills";

/** Where the Gemini CLI looks for custom commands. */
export const GEMINI_COMMANDS_HOME = ".gemini/commands";

/** Where Cursor looks for custom commands. */
export const CURSOR_COMMANDS_HOME = ".cursor/commands";

/** The host's settings file. */
export const HOST_SETTINGS_FILE = ".claude/settings.json";

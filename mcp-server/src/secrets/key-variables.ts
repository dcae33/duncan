export const API_KEY_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"] as const;

/** The environment variables that would turn a session's usage into money, set to something. */
export function apiKeyVariablesSet(environment: NodeJS.ProcessEnv): string[] {
  return API_KEY_VARIABLES.filter((name) => (environment[name] ?? "") !== "");
}

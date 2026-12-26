/** The variable an agent's host sets in what the agent runs, and not in the terminal of an editor a person types in, as it does CLAUDECODE. */
export const AGENT_VARIABLE = "CLAUDE_CODE_CHILD_SESSION";

/** The first of the variables that says an agent's session is running the command, for what is the person's alone. */
export const agentVariableOf = (environment: NodeJS.ProcessEnv, others: readonly string[]): string | undefined =>
  [AGENT_VARIABLE, ...others].find((name) => (environment[name] ?? "") !== "");

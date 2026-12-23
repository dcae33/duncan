/** Token counts of the API message that issued a call, as the host reported them. */
export interface AgentEventTokens {
  input: number;
  cacheRead: number;
  cacheCreation: number;
  output: number;
}

export const sumTokens = (t: AgentEventTokens): number => t.input + t.cacheRead + t.cacheCreation + t.output;

/** The context a message was sent with: its input plus cache read plus cache creation. */
export const contextSizeOf = (t: AgentEventTokens): number => t.input + t.cacheRead + t.cacheCreation;

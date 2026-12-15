import { randomBytes } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isStepId, readAnswer, writeRequest, type StepAnswer } from "../host/asking.js";

/**
 * The tool the command line asks before a step its settings do not allow outright, and with which it
 * puts the agent's questions. It is offered only to a session of the host, whose environment names the
 * two folders: it writes what is asked in the one, and waits for the person's answer in the other for as
 * long as it takes. The limit on the wait is the command line's, which the host sets.
 */

export const APPROVE_TOOL = "approve";
export const ASKED_FOLDER_VARIABLE = "DUNCAN_HOST_ASKED";
export const ANSWERS_FOLDER_VARIABLE = "DUNCAN_HOST_ANSWERS";

export const REFUSED_WITHOUT_WORDS = "The person refused this step.";

const LOOK_EVERY_MS = 200;

/** The two folders, when the environment names both. */
export function askingFoldersFrom(environment: NodeJS.ProcessEnv): { asked: string; answers: string } | undefined {
  const asked = environment[ASKED_FOLDER_VARIABLE];
  const answers = environment[ANSWERS_FOLDER_VARIABLE];
  return asked === undefined || asked === "" || answers === undefined || answers === "" ? undefined : { asked, answers };
}

/** The answer in the one form the command line takes from a permission prompt tool. */
export function promptResult(answer: StepAnswer): Record<string, unknown> {
  if (answer.decision === "allow") return { behavior: "allow", updatedInput: answer.input };
  if (answer.decision === "answer") return { behavior: "allow", updatedInput: { questions: answer.questions, answers: answer.answers } };
  return { behavior: "deny", message: answer.words === undefined || answer.words.trim() === "" ? REFUSED_WITHOUT_WORDS : answer.words };
}

async function answerOf(folder: string, id: string): Promise<StepAnswer> {
  for (;;) {
    const answer = readAnswer(folder, id);
    if (answer !== undefined) return answer;
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
}

export function registerApproveTool(server: McpServer, folders: { asked: string; answers: string }): void {
  server.tool(
    APPROVE_TOOL,
    "Asks the person whether a step may be taken, or puts the agent's questions to them, and waits for the answer.",
    {
      tool_name: z.string(),
      input: z.record(z.string(), z.unknown()),
      tool_use_id: z.string().optional(),
    },
    async (args) => {
      // A use with no safe identifier, or with one a request already has, is named here: it gets a file of its own, so an answer given before never answers it.
      const own = `step_${randomBytes(12).toString("hex")}`;
      const named = args.tool_use_id !== undefined && isStepId(args.tool_use_id) ? args.tool_use_id : own;
      const id = writeRequest(folders.asked, { id: named, tool: args.tool_name, input: args.input }) ? named : own;
      if (id !== named) writeRequest(folders.asked, { id, tool: args.tool_name, input: args.input });
      const answer = await answerOf(folders.answers, id);
      return { content: [{ type: "text" as const, text: JSON.stringify(promptResult(answer)) }] };
    },
  );
}

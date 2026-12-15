import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Stands in for the MCP server whose tool a run asks before a step its settings do not allow outright.
 * It is a small program the run starts over standard input and output: it records each question in a
 * file and answers with the next answer the test wrote, after the wait the test chose. The program and
 * its files live in a folder the test gives, which a sandboxed run must be able to write.
 */

export const STUB_SERVER = "approvals";
export const STUB_TOOL = "approve";
/** The name the command line knows the tool by. */
export const STUB_TOOL_NAME = `mcp__${STUB_SERVER}__${STUB_TOOL}`;

/** One answer, as the command line reads it from the tool, given after `afterMs`; `never` leaves the question unanswered. */
export type StubAnswer =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; afterMs?: number }
  | { behavior: "deny"; message: string; afterMs?: number }
  | { never: true };

/** What the tool was sent, with when it was asked and when it answered. */
export interface StubQuestion {
  arguments: Record<string, unknown>;
  askedAt: number;
  answeredAt?: number;
  answer?: Record<string, unknown>;
}

export interface ApprovalStub {
  folder: string;
  program: string;
  /** The server's entry for the command line's MCP configuration; `timeoutMs` is the per-server limit on a call. */
  serverEntry: (timeoutMs?: number) => Record<string, unknown>;
  /** The MCP configuration as the text the command line takes on its command line. */
  configText: (timeoutMs?: number) => string;
  /** The answers, in order; the last repeats. */
  answerWith: (answers: StubAnswer[]) => void;
  asked: () => StubQuestion[];
}

const PROGRAM = String.raw`
const fs = require("fs");
const path = require("path");
const folder = process.argv[2];
const answersFile = path.join(folder, "answers.json");
const askedFile = path.join(folder, "asked.jsonl");
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const record = (line) => fs.appendFileSync(askedFile, JSON.stringify(line) + "\n");
let calls = 0;

function nextAnswer() {
  const answers = JSON.parse(fs.readFileSync(answersFile, "utf8"));
  return answers[Math.min(calls++, answers.length - 1)];
}

function call(id, params) {
  const askedAt = Date.now();
  const given = params.arguments || {};
  const answer = nextAnswer();
  record({ event: "asked", arguments: given, askedAt });
  if (answer.never) return;
  const { afterMs = 0, ...result } = answer;
  const decided = result.behavior === "allow" && result.updatedInput === undefined ? { ...result, updatedInput: given.input || {} } : result;
  setTimeout(() => {
    record({ event: "answered", askedAt, answeredAt: Date.now(), answer: decided });
    send({ id, result: { content: [{ type: "text", text: JSON.stringify(decided) }] } });
  }, afterMs);
}

const tool = {
  name: "${STUB_TOOL}",
  description: "Asks the person whether a step may be taken.",
  inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name", "input"] },
};

let unfinished = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  const lines = (unfinished + chunk).split("\n");
  unfinished = lines.pop();
  for (const line of lines) {
    if (line.trim() === "") continue;
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "approval-stub", version: "1.0.0" } } });
    else if (message.method === "tools/list") send({ id: message.id, result: { tools: [tool] } });
    else if (message.method === "tools/call") call(message.id, message.params);
    else if (message.method === "ping") send({ id: message.id, result: {} });
    else send({ id: message.id, error: { code: -32601, message: "Method not found" } });
  }
});
`;

/** Write the program into the folder, which the run starts with node. */
export function makeApprovalStub(folder: string, answers: StubAnswer[] = [{ behavior: "allow" }]): ApprovalStub {
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "approval-stub.cjs");
  writeFileSync(program, PROGRAM);
  const answerWith = (given: StubAnswer[]): void => writeFileSync(join(folder, "answers.json"), JSON.stringify(given));
  answerWith(answers);
  const serverEntry = (timeoutMs?: number): Record<string, unknown> => ({ type: "stdio", command: process.execPath, args: [program, folder], ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }) });
  const asked = (): StubQuestion[] => {
    const file = join(folder, "asked.jsonl");
    if (!existsSync(file)) return [];
    const lines = readFileSync(file, "utf-8").trim().split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
    return lines
      .filter((line) => line.event === "asked")
      .map((question) => {
        const answered = lines.find((line) => line.event === "answered" && line.askedAt === question.askedAt);
        return {
          arguments: question.arguments as Record<string, unknown>,
          askedAt: question.askedAt as number,
          ...(answered === undefined ? {} : { answeredAt: answered.answeredAt as number, answer: answered.answer as Record<string, unknown> }),
        };
      });
  };
  return { folder, program, serverEntry, configText: (timeoutMs) => JSON.stringify({ mcpServers: { [STUB_SERVER]: serverEntry(timeoutMs) } }), answerWith, asked };
}

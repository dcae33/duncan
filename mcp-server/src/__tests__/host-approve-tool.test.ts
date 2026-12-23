import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askingFoldersOf, readRequest, requestNames, writeAnswer, type AskedQuestion } from "../host/asking";
import { ANSWERS_FOLDER_VARIABLE, APPROVE_TOOL, ASKED_FOLDER_VARIABLE, REFUSED_WITHOUT_WORDS } from "../host/approve-tool";
import { builtCommand } from "./helpers/built-command";

/**
 * Duncan's MCP server started as a program, as the command line starts it, and spoken to over its
 * standard input and output in the command line's own way.
 */

interface Reply {
  id: number;
  result?: { tools?: { name: string }[]; content?: { type: string; text: string }[] };
  error?: unknown;
}

interface Server {
  call: (method: string, params?: Record<string, unknown>) => Promise<Reply>;
  /** The call's reply, or "waiting" when none came within the time. */
  within: (reply: Promise<Reply>, ms: number) => Promise<Reply | "waiting">;
  end: () => Promise<number | null>;
}

let base: string;
let folders: { asked: string; answers: string };
const started: ChildProcessWithoutNullStreams[] = [];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "host-approve-tool-"));
  folders = askingFoldersOf(join(base, "session"));
});

afterEach(async () => {
  for (const child of started.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  rmSync(base, { recursive: true, force: true });
});

async function startServer(withFolders: boolean): Promise<Server> {
  const program = join(dirname(builtCommand()), "index.js");
  const environment: NodeJS.ProcessEnv = { ...process.env, DUNCAN_ROOT: base };
  delete environment[ASKED_FOLDER_VARIABLE];
  delete environment[ANSWERS_FOLDER_VARIABLE];
  if (withFolders) Object.assign(environment, { [ASKED_FOLDER_VARIABLE]: folders.asked, [ANSWERS_FOLDER_VARIABLE]: folders.answers });
  const child = spawn(process.execPath, [program], { cwd: base, env: environment, stdio: ["pipe", "pipe", "pipe"] });
  started.push(child);
  const waiting = new Map<number, (reply: Reply) => void>();
  let unfinished = "";
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (chunk: string) => {
    const lines = (unfinished + chunk).split("\n");
    unfinished = lines.pop() ?? "";
    for (const line of lines.filter((text) => text.trim() !== "")) {
      const reply = JSON.parse(line) as Reply;
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    }
  });
  const ended = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  let next = 0;
  const send = (message: Record<string, unknown>): void => void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const call = (method: string, params: Record<string, unknown> = {}): Promise<Reply> => {
    next += 1;
    const id = next;
    const reply = new Promise<Reply>((resolve) => waiting.set(id, resolve));
    send({ id, method, params });
    return reply;
  };
  await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "the command line's stand-in", version: "1" } });
  send({ method: "notifications/initialized" });
  return {
    call,
    within: (reply, ms) => Promise.race([reply, new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), ms))]),
    end: async () => {
      child.kill("SIGTERM");
      return ended;
    },
  };
}

const ask = (server: Server, id: string, tool = "Bash", input: Record<string, unknown> = { command: "touch a", description: "A step" }): Promise<Reply> =>
  server.call("tools/call", { name: APPROVE_TOOL, arguments: { tool_name: tool, input, tool_use_id: id } });

const resultOf = (reply: Reply | "waiting"): unknown => {
  if (reply === "waiting") throw new Error("no reply came");
  return JSON.parse(String(reply.result?.content?.[0]?.text));
};

async function asked(id: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (readRequest(folders.asked, id) === undefined) {
    if (Date.now() > end) throw new Error(`${id} was never asked`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("whether the tool is offered", () => {
  it("is absent from a server started without the two folders, which keeps its two tools", async () => {
    const server = await startServer(false);
    const names = (await server.call("tools/list")).result?.tools?.map((tool) => tool.name).sort();
    expect(names).toEqual(["get_next_tasks", "sync_conventions"]);
    await server.end();
  }, 20_000);

  it("is present when the server is started for a session of the host, beside the two", async () => {
    const server = await startServer(true);
    const names = (await server.call("tools/list")).result?.tools?.map((tool) => tool.name).sort();
    expect(names).toEqual([APPROVE_TOOL, "get_next_tasks", "sync_conventions"]);
    await server.end();
  }, 20_000);
});

describe("a call", () => {
  it("writes what is asked and gives back the allow with the input the answer holds", async () => {
    const server = await startServer(true);
    const reply = ask(server, "toolu_1");
    await asked("toolu_1");
    expect(readRequest(folders.asked, "toolu_1")).toMatchObject({ request: { id: "toolu_1", tool: "Bash", input: { command: "touch a", description: "A step" } } });
    expect(await server.within(reply, 300)).toBe("waiting");
    writeAnswer(folders.answers, "toolu_1", { decision: "allow", input: { command: "touch a", description: "A step" } });
    expect(resultOf(await server.within(reply, 5_000))).toEqual({ behavior: "allow", updatedInput: { command: "touch a", description: "A step" } });
    await server.end();
  }, 20_000);

  it("gives back a refusal with the person's words, and one without in one plain sentence", async () => {
    const server = await startServer(true);
    const withWords = ask(server, "toolu_1");
    const without = ask(server, "toolu_2");
    await asked("toolu_2");
    writeAnswer(folders.answers, "toolu_1", { decision: "refuse", words: "Not this file, write the notes instead." });
    writeAnswer(folders.answers, "toolu_2", { decision: "refuse" });
    expect(resultOf(await server.within(withWords, 5_000))).toEqual({ behavior: "deny", message: "Not this file, write the notes instead." });
    expect(resultOf(await server.within(without, 5_000))).toEqual({ behavior: "deny", message: REFUSED_WITHOUT_WORDS });
    await server.end();
  }, 20_000);

  it("gives back a question's answers with its questions", async () => {
    const questions: AskedQuestion[] = [
      { question: "Which format?", header: "Format", options: [{ label: "Summary" }, { label: "Detailed" }], multiSelect: false },
      { question: "Which sections?", header: "Sections", options: [{ label: "Introduction" }, { label: "Conclusion" }], multiSelect: true },
    ];
    const server = await startServer(true);
    const reply = ask(server, "toolu_3", "AskUserQuestion", { questions });
    await asked("toolu_3");
    const answers = { "Which format?": "Summary", "Which sections?": "Introduction, Conclusion" };
    writeAnswer(folders.answers, "toolu_3", { decision: "answer", questions, answers });
    expect(resultOf(await server.within(reply, 5_000))).toEqual({ behavior: "allow", updatedInput: { questions, answers } });
    await server.end();
  }, 20_000);

  it("gives two calls at once each its own answer, in the order the answers come", async () => {
    const server = await startServer(true);
    const first = ask(server, "toolu_a", "Bash", { command: "first" });
    const second = ask(server, "toolu_b", "Bash", { command: "second" });
    await asked("toolu_a");
    await asked("toolu_b");
    writeAnswer(folders.answers, "toolu_b", { decision: "allow", input: { command: "second" } });
    expect(resultOf(await server.within(second, 5_000))).toEqual({ behavior: "allow", updatedInput: { command: "second" } });
    expect(await server.within(first, 300)).toBe("waiting");
    writeAnswer(folders.answers, "toolu_a", { decision: "refuse", words: "Not the first." });
    expect(resultOf(await server.within(first, 5_000))).toEqual({ behavior: "deny", message: "Not the first." });
    await server.end();
  }, 20_000);

  it("finds an answer written before the wait began", async () => {
    writeAnswer(folders.answers, "toolu_early", { decision: "allow", input: { command: "early" } });
    const server = await startServer(true);
    expect(resultOf(await server.within(ask(server, "toolu_early", "Bash", { command: "early" }), 5_000))).toEqual({ behavior: "allow", updatedInput: { command: "early" } });
    await server.end();
  }, 20_000);

  it("gives a use under an identifier already asked a request of its own, never the answer given before", async () => {
    const server = await startServer(true);
    const first = ask(server, "toolu_twice", "Bash", { command: "first" });
    await asked("toolu_twice");
    writeAnswer(folders.answers, "toolu_twice", { decision: "allow", input: { command: "first" } });
    expect(resultOf(await server.within(first, 5_000))).toEqual({ behavior: "allow", updatedInput: { command: "first" } });
    const second = ask(server, "toolu_twice", "Bash", { command: "second" });
    expect(await server.within(second, 2_000)).toBe("waiting");
    const own = requestNames(folders.asked).filter((name) => name !== "toolu_twice");
    expect(own).toHaveLength(1);
    expect(readRequest(folders.asked, own[0])).toMatchObject({ request: { tool: "Bash", input: { command: "second" } } });
    writeAnswer(folders.answers, own[0], { decision: "refuse", words: "Not again." });
    expect(resultOf(await server.within(second, 5_000))).toEqual({ behavior: "deny", message: "Not again." });
    await server.end();
  }, 30_000);

  it("is still waiting after the test's own wait when no answer comes, and ends when the server is ended", async () => {
    const server = await startServer(true);
    const reply = ask(server, "toolu_never");
    await asked("toolu_never");
    expect(await server.within(reply, 3_000)).toBe("waiting");
    expect(await server.end()).not.toBeUndefined();
    expect(existsSync(join(folders.answers, "toolu_never.json"))).toBe(false);
  }, 20_000);
});

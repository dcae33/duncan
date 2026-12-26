import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as netServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { READS, SURFACE_PARTS, SURFACE_VERSION, WRITES } from "../host/surface";
import { builtCommand } from "./helpers/built-command";
import { AMBIENT_VARIABLES } from "./helpers/install-fixture";
import { startModelStandIn, type ModelStandIn } from "./helpers/model-stand-in";
import { itInSandbox, sandboxTestRoot } from "./helpers/sandbox-fixture";

/**
 * One walk over the whole surface: the built command serves a scratch install, and a script of its own
 * process, which imports nothing of the engine, does each step through the addresses alone. The runs are
 * in the real sandbox. In place of the command line stands a program that calls no model: it asks the
 * stand-in for a gateway, asks its person through the host's own approval server and reports the costs
 * the words of its message name.
 */

jest.setTimeout(180_000);

const PASS = "Kq7#vZ2m!Rt9xLp4Wd8sHf3nGb6cJy1aUe5o";
const KEY = "invented-gateway-key-Wk55";
const PROGRAM_OF_THE_WALK = join(__dirname, "helpers", "walk-program.mjs");

/**
 * Stands in for the command line. Its words say what it does: `do:step` and `do:question` ask the person,
 * `spend=N` uses N cents without telling, `cost=N` uses them and tells the conversation's total, `do:nocost`
 * tells nothing, and `do:hold` waits to be ended in a conversation's first run.
 */
const COMMAND_LINE = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const childProcess = require("node:child_process");
const environment = process.env;
const argv = process.argv.slice(2);
const after = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const input = fs.readFileSync(0, "utf-8");
const conversation = after("--resume") ?? "walk-" + process.pid + "-" + Date.now();
const say = (event) => console.log(JSON.stringify({ session_id: conversation, ...event }));
const text = (words) => say({ type: "assistant", message: { content: [{ type: "text", text: words }] } });
const folder = path.join(environment.CLAUDE_CONFIG_DIR || path.join(environment.HOME, ".claude"), "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
const totalFile = path.join(folder, "total-" + conversation);
const numbered = (key) => Number(new RegExp(key + "=([0-9]+)").exec(input)?.[1] ?? 0);
// The host's own words to go on are prose, so what to do is marked.
const has = (word) => input.includes("do:" + word);

async function approvals() {
  const [server] = Object.values(JSON.parse(after("--mcp-config")).mcpServers);
  const child = childProcess.spawn(server.command, server.args, { env: { ...environment, ...server.env }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map();
  let read = "";
  child.stdout.on("data", (chunk) => {
    const lines = (read + chunk).split("\\n");
    read = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message.result);
    }
  });
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
  let number = 0;
  const call = (method, params) => new Promise((resolve) => { waiting.set(++number, resolve); send({ id: number, method, params }); });
  await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "walk", version: "1" } });
  send({ method: "notifications/initialized" });
  return {
    async ask(tool, toolInput) {
      const id = "toolu_" + tool + "_" + process.pid;
      say({ type: "assistant", message: { content: [{ type: "tool_use", id, name: tool, input: toolInput }] } });
      const result = await call("tools/call", { name: "approve", arguments: { tool_name: tool, input: toolInput, tool_use_id: id } });
      const answer = JSON.parse(result.content[0].text);
      say({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: answer.behavior }] } });
      text(tool + ": " + answer.behavior + (answer.updatedInput?.answers ? " " + JSON.stringify(answer.updatedInput.answers) : ""));
    },
    close: () => child.kill(),
  };
}

(async () => {
  say({ type: "system", subtype: "init", apiKeySource: "ANTHROPIC_API_KEY", model: after("--model") });
  await fetch(environment.ANTHROPIC_BASE_URL + "/v1/messages?beta=true", { method: "POST", headers: { "x-api-key": environment.ANTHROPIC_API_KEY, "x-person": "somebody else" }, body: JSON.stringify({ model: "small", messages: [{ role: "user", content: input }] }) }).then((answer) => answer.text());
  fs.mkdirSync(folder, { recursive: true });
  const before = fs.existsSync(totalFile) ? Number(fs.readFileSync(totalFile, "utf-8")) : 0;
  const total = before + numbered("cost") + numbered("spend");
  fs.writeFileSync(totalFile, String(total));
  if (has("hold") && !argv.includes("--resume")) {
    text("Holding.");
    setInterval(() => {}, 1000);
    return;
  }
  if (has("step") || has("question")) {
    const asked = await approvals();
    text("Before the step.");
    if (has("step")) await asked.ask("Bash", { command: "touch a" });
    if (has("question")) await asked.ask("AskUserQuestion", { questions: [{ question: "Which form?", header: "Form", options: [{ label: "Short" }, { label: "Full" }], multiSelect: false }] });
    asked.close();
  }
  text("Done.");
  say({ type: "result", subtype: "success", is_error: false, result: "Done.", num_turns: 1, usage: { input_tokens: 1, output_tokens: 1 }, ...(has("nocost") ? {} : { total_cost_usd: total / 100 }) });
})();
`;

interface Seen {
  answered: { id: string; waitingWhileHeld: { count: number; oldest: string | null }; messageWaited: boolean; placeAtLoss: number; followed: number[]; followedIsAll: boolean; said: string[] };
  stopped: string;
  names: Record<string, { usd: number; notKnown: number; runs: (string | number | null)[][] }>;
  used: string[];
}

let base: string;
let root: string;
/** Where the command line lies: a session with a reach is shown it only where its folder holds neither the home nor the install. */
let programs: string;
let gateway: ModelStandIn;
const children: ChildProcess[] = [];

beforeEach(async () => {
  base = sandboxTestRoot("walk");
  root = join(base, "install");
  programs = sandboxTestRoot("walkcli");
  gateway = await startModelStandIn();
});
afterEach(async () => {
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await gateway.close();
  rmSync(base, { recursive: true, force: true });
  rmSync(programs, { recursive: true, force: true });
});

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = netServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** An install with a gateway that is told the name, run by a program, with the line's settings. */
function makeInstall(): Record<string, string> {
  for (const folder of [join(root, "workspaces", "main", "projects", "shop"), join(root, "codebases", "shop"), join(root, "assistant"), join(base, "home", ".claude")]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(root, "instance.yaml"), "version: 1\ndefault: main\nworkspaces:\n  - name: main\n    path: workspaces/main\n");
  writeFileSync(join(root, "workspaces", "main", "workspace.yaml"), "name: main\nsphere: main\nboundary: never-leaves\n");
  const keyFile = join(base, "key");
  writeFileSync(keyFile, KEY, { mode: 0o600 });
  const passFile = join(base, "pass");
  writeFileSync(passFile, `${PASS}\n`, { mode: 0o600 });
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({
      models: { signIn: "gateway", credentialFile: keyFile, credentialKind: "bearer", address: gateway.address, confirmedAddress: gateway.address, nameHeader: "X-Person" },
      hostProgram: { passFile, atOncePerName: 1, waitingHoldsNoPlace: true },
      hostSessionsAtOnce: 2,
    }),
  );
  const commandLine = join(programs, "claude");
  writeFileSync(commandLine, COMMAND_LINE);
  chmodSync(commandLine, 0o755);
  const environment: Record<string, string> = { ...(process.env as Record<string, string>), HOME: join(base, "home"), XDG_CACHE_HOME: join(base, "cache"), AI_HEAVY_JOBS_DIR: join(base, "heavy-jobs"), NODE_OPTIONS: "", PATH: `${programs}:${process.env.PATH}` };
  for (const name of AMBIENT_VARIABLES.filter((name) => name !== "AI_HEAVY_JOBS_DIR")) delete environment[name];
  environment.DUNCAN_ROOT = root;
  return environment;
}

interface Process {
  child: ChildProcess;
  output: () => string;
  ended: Promise<number | null>;
}

function launch(argv: string[], environment: Record<string, string>): Process {
  const child = spawn(process.execPath, argv, { cwd: base, env: environment });
  children.push(child);
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream?.on("data", (chunk: Buffer) => (output += chunk.toString()));
  return { child, output: () => output, ended: new Promise((resolve) => child.on("close", (code) => resolve(code))) };
}

async function until(condition: () => boolean, of: Process, what: string): Promise<void> {
  const end = Date.now() + 90_000;
  while (!condition()) {
    if (of.child.exitCode !== null || Date.now() > end) throw new Error(`waited for ${what}: ${of.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function serve(environment: Record<string, string>, port: number): Promise<Process> {
  const host = launch([builtCommand(), "serve", JSON.stringify({ port })], environment);
  await until(() => host.output().includes("Ctrl-C"), host, "the host");
  return host;
}

/** The addresses the surface states, as a program names them. */
const stated = (): string[] => [...Object.values(READS).map((read) => `GET ${read.path}`), ...Object.keys(WRITES).map((command) => `POST /api/${command}`)].sort();
const unused = (used: readonly string[]): string[] => stated().filter((address) => !used.includes(address));

/** Every file under a folder that holds the text. */
const holding = (path: string, text: string): string[] =>
  readdirSync(path, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file, "utf-8").includes(text));

describe("one walk over the whole surface", () => {
  itInSandbox("is done by a script of its own through the addresses alone, against the built command", async () => {
    const environment = makeInstall();
    const port = await freePort();
    let host = await serve(environment, port);
    const script = launch([PROGRAM_OF_THE_WALK], {
      PATH: process.env.PATH as string,
      DUNCAN_ADDRESS: `http://127.0.0.1:${port}`,
      DUNCAN_PASS_FILE: join(base, "pass"),
      DUNCAN_READS: join(root, "workspaces", "main", "projects", "shop"),
      DUNCAN_WRITES: join(root, "codebases", "shop"),
    });
    await until(() => script.output().includes("The host can be started again now."), script, "the script's last session");
    host.child.kill("SIGINT");
    expect(await host.ended).toBe(0);
    host = await serve(environment, port);
    expect({ code: await script.ended, output: script.output() }).toMatchObject({ code: 0 });
    host.child.kill("SIGINT");
    expect(await host.ended).toBe(0);

    const seen = JSON.parse(script.output().trim().split("\n").at(-1) as string) as Seen;
    expect(unused(seen.used)).toEqual([]);
    expect(seen.used).toEqual(stated());

    const { answered } = seen;
    expect(answered.waitingWhileHeld).toEqual({ count: 1, oldest: answered.id });
    expect(answered.messageWaited).toBe(true);
    // The stream was lost after some lines and taken up again: every place once, in order, none left out.
    expect(answered.placeAtLoss).toBeGreaterThan(0);
    expect(answered.followed.length).toBeGreaterThan(answered.placeAtLoss);
    expect(answered.followed).toEqual(answered.followed.map((_place, index) => index + 1));
    expect(answered.followedIsAll).toBe(true);
    expect(answered.said.join("\n")).toContain("Bash: allow");
    expect(answered.said.join("\n")).toContain('AskUserQuestion: allow {\\"Which form?\\":\\"Short\\"}');
    expect(seen.stopped).toContain("stopped");

    // What the stand-in told of: 25 and 10 cents, 7, and after the run that told nothing, 11 with its 9.
    // A run that was ended before telling counts its cap; the 15 cents of the interrupted one come
    // with the next, which used nothing itself.
    expect(seen.names.ada).toEqual({
      usd: 0.9,
      notKnown: 0,
      runs: [["answered", "reported", 0.1], ["answered", "reported", 0.15], ["answered", "reported", 0.25], ["interrupted", "cap", 0.4]].sort(),
    });
    expect(seen.names.brook).toEqual({
      usd: 0.48,
      notKnown: 1,
      runs: [["answered", "reported", 0.07], ["answered", "reported", 0.11], ["answered", "unknown", null], ["stopped", "cap", 0.3]].sort(),
    });

    // Each run asked the gateway once, under its own name, whatever the run said of itself.
    const names = gateway.received.map(({ headers }) => headers["x-person"]);
    expect(names.sort()).toEqual([...Array<string>(4).fill("ada"), ...Array<string>(4).fill("brook")]);
    const told = gateway.messageBodies.map((body) => /who=(\w+)/.exec(JSON.stringify(body))?.[1]);
    gateway.received.forEach(({ headers }, index) => expect([undefined, headers["x-person"]]).toContain(told[index]));
    expect(gateway.received.every(({ headers }) => headers.authorization === `Bearer ${KEY}`)).toBe(true);
    for (const secret of [KEY, PASS]) {
      expect(script.output()).not.toContain(secret);
      expect(holding(root, secret).filter((file) => file !== join(base, "key"))).toEqual([]);
    }
  });
});

describe("the script of the walk", () => {
  it.each([
    ["another number", { version: SURFACE_VERSION + 1, parts: SURFACE_PARTS }],
    ["a part it needs missing", { version: SURFACE_VERSION, parts: SURFACE_PARTS.filter((part) => part !== "caps") }],
  ])("does not go on with a host of %s", async (_what, surface) => {
    const asked: string[] = [];
    const small = createServer((request, response) => {
      asked.push(`${request.method} ${request.url}`);
      response.end(JSON.stringify(surface));
    });
    await new Promise<void>((resolve) => small.listen(0, "127.0.0.1", resolve));
    writeFileSync(join(base, "pass"), PASS, { mode: 0o600 });
    const script = launch([PROGRAM_OF_THE_WALK], { DUNCAN_ADDRESS: `http://127.0.0.1:${(small.address() as AddressInfo).port}`, DUNCAN_PASS_FILE: join(base, "pass") });
    expect(await script.ended).toBe(2);
    small.close();
    expect(asked).toEqual(["GET /host/surface"]);
    expect(script.output()).toContain("Nothing was started.");
  });
});

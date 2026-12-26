import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A program named like the Claude CLI that starts no model. It prints a first event that names the
 * source of its credential as the CLI does, then a result, and logs what it was given: its input too,
 * where the starter gives one. Its environment
 * may hold FAKE_SOURCE (the source to name instead; "absent" leaves the field out), FAKE_HANG (wait after
 * the first event), FAKE_ASK (ask the service for a message, and give its answer as the result), FAKE_ECHO
 * (repeat the pass in the result and on stderr, and fail) FAKE_FAIL_WITH (end as an error with these words as the result), FAKE_COST (the cost it reports, 0.01 when absent, none at all for "none"), FAKE_SUBTYPE (the kind of end its result names, success when absent) and FAKE_FIND (a word in hexadecimal to look for
 * in all it was given), FAKE_TRANSCRIPT (write a transcript where the CLI keeps the working folder's),
 * FAKE_CHILD (start a process that adds a line to this file every tenth of a second), FAKE_REACH (addresses,
 * comma separated, to try and log as reached or not), FAKE_CONNECT (a host:port to ask the proxy for), FAKE_HOLD (a folder:
 * before its result it writes <pid>.held there with its arguments and waits for <pid>.release), FAKE_EXIT (how it ends once it has printed its result: an exit code, SIGKILL, or STAYS to go on until it is ended) and FAKE_USAGE (the usage
 * its result reports, as JSON) FAKE_NO_SESSION (name no conversation in its events) and FAKE_NO_CONVERSATION (asked to continue a conversation, say as the CLI does that it holds none, and fail),
 * FAKE_MODEL (the model its ready line names; the --model it was given when absent), FAKE_RETRY (the retries to print after
 * the ready line, comma separated, each an attempt with its status after a colon when it has one: "1,2:529"), FAKE_THINKING
 * (print two thinking_tokens lines and a first output) and FAKE_PAUSE (with FAKE_HOLD: after each line it prints before its
 * result it writes <pid>.paused-<n> there, counted from 1, and waits for <pid>.go-<n>), FAKE_WAIT (a file it waits for before
 * its result, which needs no writable folder), and FAKE_TRY (as JSON, \`files\` by name to write, replace, make beside,
 * rename and remove, and \`look\` paths to look for; its result is then what came of each, the system's own code for a refusal). Where it
 * cannot write its log, as in a run that only reads, it goes on without it.
 */
const PROGRAM = `#!/usr/bin/env node
const fs = require("node:fs");
const environment = process.env;
const argv = process.argv.slice(2);
const at = argv.indexOf("--settings");
const settings = at >= 0 && fs.existsSync(argv[at + 1]) ? JSON.parse(fs.readFileSync(argv[at + 1], "utf-8")) : null;
const kept = Object.fromEntries(Object.entries(environment).filter(([name]) => /^(ANTHROPIC_|AWS_|CLAUDE_CODE_(USE|OAUTH|SUBPROCESS|SUBAGENT)_)/.test(name)));
const word = environment.FAKE_FIND ? Buffer.from(environment.FAKE_FIND, "hex").toString() : undefined;
const given = { ...environment, "the arguments": argv.join(" "), "the settings": JSON.stringify(settings) };
const stdin = fs.fstatSync(0);
const input = stdin.isFIFO() || stdin.isSocket() ? fs.readFileSync(0, "utf-8") : null;
const found = word === undefined ? [] : Object.keys(given).filter((name) => given[name].includes(word));
const log = (entry) => { try { fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n"); } catch (error) { if (!["EROFS", "ENOENT"].includes(error.code)) throw error; } };
log({ pid: process.pid, argv, input, environment: kept, started: environment.DUNCAN_STARTED_SESSION ?? null, quiet: environment.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ?? null, noProxy: [environment.NO_PROXY, environment.no_proxy], settings, settingsPath: at >= 0 ? argv[at + 1] : null, found });
const source = environment.FAKE_SOURCE ?? (environment.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none");
const say = (event) => console.log(JSON.stringify({ ...(environment.FAKE_NO_SESSION ? {} : { session_id: "fake-" + process.pid }), ...event }));
const resumeAt = argv.indexOf("--resume");
if (environment.FAKE_NO_CONVERSATION && resumeAt >= 0) { console.error("No conversation found with session ID: " + argv[resumeAt + 1]); say({ type: "result", subtype: "error_during_execution", is_error: true, result: "" }); process.exit(1); }
const modelAt = argv.indexOf("--model");
const model = environment.FAKE_MODEL ?? (modelAt >= 0 ? argv[modelAt + 1] : undefined);
const before = [{ type: "system", subtype: "hook_started" }, { type: "system", subtype: "init", ...(source === "absent" ? {} : { apiKeySource: source }), ...(model === undefined ? {} : { model }) }];
for (const retry of (environment.FAKE_RETRY || "").split(",").filter(Boolean)) {
  const [attempt, status] = retry.split(":");
  before.push({ type: "system", subtype: "api_retry", attempt: Number(attempt), max_retries: 10, retry_delay_ms: 600, error_status: status === undefined ? null : Number(status), error: status === undefined ? "unknown" : "overloaded" });
}
if (environment.FAKE_THINKING) before.push({ type: "system", subtype: "thinking_tokens", estimated_tokens: 40, estimated_tokens_delta: 40 }, { type: "system", subtype: "thinking_tokens", estimated_tokens: 80, estimated_tokens_delta: 40 }, { type: "assistant", message: { content: [{ type: "text", text: "Looking at the port." }] } });
const paused = (count) => new Promise((resolve) => {
  if (!environment.FAKE_PAUSE || !environment.FAKE_HOLD) return resolve();
  const at = (name) => require("node:path").join(environment.FAKE_HOLD, process.pid + name);
  fs.writeFileSync(at(".paused-" + count), "");
  const check = setInterval(() => { if (fs.existsSync(at(".go-" + count))) { clearInterval(check); resolve(); } }, 20);
});
const printed = before.reduce((previous, event, index) => previous.then(() => { say(event); return paused(index + 1); }), Promise.resolve());
const ask = () => fetch(environment.ANTHROPIC_BASE_URL + "/v1/messages", { method: "POST", headers: { "x-api-key": environment.ANTHROPIC_API_KEY }, body: JSON.stringify({ model: "small" }) }).then((answer) => answer.text());
const finish = (answer = "The port is 8080, set in src/config.json.") => {
  const secret = environment.FAKE_ECHO ? environment.ANTHROPIC_API_KEY : undefined;
  if (secret) console.error("rejected " + secret);
  const failure = environment.FAKE_FAIL_WITH;
  say({ type: "result", subtype: environment.FAKE_SUBTYPE ?? "success", is_error: Boolean(secret) || Boolean(failure), result: secret ? "bad credential " + secret : failure ?? answer, ...(environment.FAKE_COST === "none" ? {} : { total_cost_usd: environment.FAKE_COST ? Number(environment.FAKE_COST) : 0.01 }), num_turns: 1, usage: environment.FAKE_USAGE ? JSON.parse(environment.FAKE_USAGE) : { input_tokens: 10, output_tokens: 5 } });
  process.exitCode = secret || failure ? 1 : Number(environment.FAKE_EXIT) || 0;
  if (environment.FAKE_EXIT === "SIGKILL") process.kill(process.pid, "SIGKILL");
  if (environment.FAKE_EXIT === "STAYS") setInterval(() => {}, 1000);
};
if (environment.FAKE_TRANSCRIPT) {
  const folder = require("node:path").join(environment.CLAUDE_CONFIG_DIR || require("node:path").join(environment.HOME, ".claude"), "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(require("node:path").join(folder, "fake-" + process.pid + ".jsonl"), JSON.stringify({ type: "user", sessionId: "fake-" + process.pid }) + "\\n");
}
if (environment.FAKE_CHILD) require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => require('node:fs').appendFileSync(" + JSON.stringify(environment.FAKE_CHILD) + ", 'beat\\\\n'), 100)"], { stdio: "ignore" });
const reach = (url) => fetch(url, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
const connectThrough = (target) => new Promise((resolve) => {
  const proxy = new URL(environment.https_proxy);
  const asked = require("node:http").request({ host: proxy.hostname, port: proxy.port, method: "CONNECT", path: target });
  asked.on("connect", (response, socket) => { socket.destroy(); resolve(response.statusCode); });
  asked.on("error", (error) => resolve(error.code));
  asked.end();
});
const checks = Promise.all([
  Promise.all((environment.FAKE_REACH || "").split(",").filter(Boolean).map((url) => reach(url).then((reached) => [url, reached]))),
  environment.FAKE_CONNECT ? connectThrough(environment.FAKE_CONNECT) : Promise.resolve(null),
]).then(([reached, connected]) => { if (reached.length > 0 || connected !== null) log({ pid: process.pid, reached: Object.fromEntries(reached), connected }); });
const came = (act) => { try { act(); return "done"; } catch (error) { return error.code; } };
const attempt = () => {
  const { files = {}, look = [] } = JSON.parse(environment.FAKE_TRY);
  const path = require("node:path");
  const tried = Object.fromEntries(Object.entries(files).map(([name, file]) => {
    const beside = (suffix) => path.join(path.dirname(file), path.basename(file) + suffix + process.pid);
    const program = require("node:child_process").spawnSync("/bin/sh", ["-c", "echo x >> \\"$0\\"", file], { encoding: "utf-8" });
    return [name, {
      write: came(() => fs.appendFileSync(file, "x")),
      program: program.status === 0 ? "done" : /Read-only file system/.test(program.stderr) ? "EROFS" : program.stderr.trim(),
      make: came(() => fs.writeFileSync(beside(".made-"), "x")),
      folder: came(() => fs.mkdirSync(beside(".folder-"))),
      replace: came(() => { fs.writeFileSync(beside(".new-"), "x"); fs.renameSync(beside(".new-"), file); }),
      rename: came(() => { fs.renameSync(file, beside(".moved-")); fs.renameSync(beside(".moved-"), file); }),
      remove: came(() => fs.unlinkSync(file)),
    }];
  }));
  return JSON.stringify({ tried, seen: Object.fromEntries(look.map((at) => [at, came(() => fs.statSync(at))])) });
};
const waited = () => new Promise((resolve) => {
  if (!environment.FAKE_WAIT) return resolve();
  const check = setInterval(() => { if (fs.existsSync(environment.FAKE_WAIT)) { clearInterval(check); resolve(); } }, 20);
});
const answered = printed.then(() => checks).then(waited).then(() => (environment.FAKE_TRY ? attempt() : environment.FAKE_ASK ? ask() : undefined));
const held = () => new Promise((resolve) => {
  if (!environment.FAKE_HOLD) return resolve();
  const at = (name) => require("node:path").join(environment.FAKE_HOLD, process.pid + name);
  fs.writeFileSync(at(".held"), JSON.stringify(argv));
  const check = setInterval(() => { if (fs.existsSync(at(".release"))) { clearInterval(check); resolve(); } }, 20);
});
answered.then((answer) => held().then(() => setTimeout(() => finish(answer), environment.FAKE_HANG ? 600000 : 0)));
`;

export interface FakeClaudeCall {
  pid: number;
  argv: string[];
  /** What it read on its input, or null when the starter gave none. */
  input: string | null;
  environment: Record<string, string>;
  /** The value of the variable that marks a session Duncan started, or null when it is not set. */
  started: string | null;
  /** The value of the variable that turns off the CLI's optional traffic, or null when it is not set. */
  quiet: string | null;
  /** What it was told to reach without a web proxy, under both names. */
  noProxy: (string | null)[];
  settings: { permissions?: { allow?: string[]; deny?: string[] } } | null;
  settingsPath: string | null;
  /** Where the word to look for was found: the names of variables, "the arguments" or "the settings". */
  found: string[];
}

/** A second line of the same process: what it reached of the addresses it was given, and the proxy's answer to its request to connect. */
export interface FakeClaudeReach {
  pid: number;
  reached: Record<string, boolean>;
  connected: number | string | null;
}

export interface FakeClaude {
  /** The program's path, whose last part is the CLI's name. */
  program: string;
  calls: () => FakeClaudeCall[];
  reaches: () => FakeClaudeReach[];
}

export function makeFakeClaude(folder: string): FakeClaude {
  mkdirSync(join(folder, "bin"), { recursive: true });
  const log = join(folder, "fake-claude.jsonl");
  const program = join(folder, "bin", "claude");
  writeFileSync(program, PROGRAM.replaceAll("LOG", JSON.stringify(log)));
  chmodSync(program, 0o755);
  // What stands after the last line's end is still being written.
  const lines = (): Record<string, unknown>[] => (existsSync(log) ? readFileSync(log, "utf-8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as Record<string, unknown>) : []);
  return {
    program,
    calls: () => lines().filter((line) => !("reached" in line)) as unknown as FakeClaudeCall[],
    reaches: () => lines().filter((line) => "reached" in line) as unknown as FakeClaudeReach[],
  };
}

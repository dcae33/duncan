import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A program named like the Claude CLI that starts no model. It prints a first event that names the
 * source of its credential as the CLI does, then a result, and logs what it was given. Its environment
 * may hold FAKE_SOURCE (the source to name instead; "absent" leaves the field out), FAKE_HANG (wait after
 * the first event), FAKE_ASK (ask the service for a message, and give its answer as the result), FAKE_ECHO
 * (repeat the pass in the result and on stderr, and fail) FAKE_FAIL_WITH (end as an error with these words as the result), FAKE_COST (the cost it reports, 0.01 when absent) and FAKE_FIND (a word in hexadecimal to look for
 * in all it was given).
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
const found = word === undefined ? [] : Object.keys(given).filter((name) => given[name].includes(word));
fs.appendFileSync(LOG, JSON.stringify({ pid: process.pid, argv, environment: kept, started: environment.DUNCAN_STARTED_SESSION ?? null, noProxy: [environment.NO_PROXY, environment.no_proxy], settings, settingsPath: at >= 0 ? argv[at + 1] : null, found }) + "\\n");
const source = environment.FAKE_SOURCE ?? (environment.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none");
const say = (event) => console.log(JSON.stringify({ session_id: "fake-" + process.pid, ...event }));
say({ type: "system", subtype: "hook_started" });
say({ type: "system", subtype: "init", ...(source === "absent" ? {} : { apiKeySource: source }) });
const ask = () => fetch(environment.ANTHROPIC_BASE_URL + "/v1/messages", { method: "POST", headers: { "x-api-key": environment.ANTHROPIC_API_KEY }, body: JSON.stringify({ model: "small" }) }).then((answer) => answer.text());
const finish = (answer = "The port is 8080, set in src/config.json.") => {
  const secret = environment.FAKE_ECHO ? environment.ANTHROPIC_API_KEY : undefined;
  if (secret) console.error("rejected " + secret);
  const failure = environment.FAKE_FAIL_WITH;
  say({ type: "result", subtype: "success", is_error: Boolean(secret) || Boolean(failure), result: secret ? "bad credential " + secret : failure ?? answer, total_cost_usd: environment.FAKE_COST ? Number(environment.FAKE_COST) : 0.01, num_turns: 1, usage: { input_tokens: 10, output_tokens: 5 } });
  process.exitCode = secret || failure ? 1 : 0;
};
const answered = environment.FAKE_ASK ? ask() : Promise.resolve(undefined);
answered.then((answer) => setTimeout(() => finish(answer), environment.FAKE_HANG ? 600000 : 0));
`;

export interface FakeClaudeCall {
  pid: number;
  argv: string[];
  environment: Record<string, string>;
  /** The value of the variable that marks a session Duncan started, or null when it is not set. */
  started: string | null;
  /** What it was told to reach without a web proxy, under both names. */
  noProxy: (string | null)[];
  settings: { permissions?: { allow?: string[]; deny?: string[] } } | null;
  settingsPath: string | null;
  /** Where the word to look for was found: the names of variables, "the arguments" or "the settings". */
  found: string[];
}

export interface FakeClaude {
  /** The program's path, whose last part is the CLI's name. */
  program: string;
  calls: () => FakeClaudeCall[];
}

export function makeFakeClaude(folder: string): FakeClaude {
  mkdirSync(join(folder, "bin"), { recursive: true });
  const log = join(folder, "fake-claude.jsonl");
  const program = join(folder, "bin", "claude");
  writeFileSync(program, PROGRAM.replace("LOG", JSON.stringify(log)));
  chmodSync(program, 0o755);
  return { program, calls: () => (existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n").map((line) => JSON.parse(line) as FakeClaudeCall) : []) };
}

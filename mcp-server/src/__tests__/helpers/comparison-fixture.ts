import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import type { BenchmarkRunContext } from "../../benchmark/runner";
import { FIXTURE_PILLARS, git } from "./benchmark-fixture";
import { openInstall } from "./open-sessions";

/**
 * A root that is no repository, as an install's is, with one codebase, for the tests of a comparison.
 * The agent is a program a test writes. Fictional content only.
 */

export interface ComparisonFixture {
  base: string;
  root: string;
  benchmarksDir: string;
  shopDir: string;
  baseCommit: string;
  shippedCommit: string;
  runsRoot: string;
  transcriptRoot: string;
  /** Write a file under the root's benchmarks folder, an object as YAML. */
  place: (path: string, value: unknown) => void;
  context: (extra?: Partial<BenchmarkRunContext>) => BenchmarkRunContext;
  cleanup: () => void;
}

export function writeFiles(folder: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}

export function commitAll(folder: string, message: string): string {
  git(folder, ["add", "-A"]);
  git(folder, ["commit", "-q", "-m", message]);
  return git(folder, ["rev-parse", "HEAD"]).trim();
}

export const TOTAL_SOURCE = "module.exports = { total: (prices) => prices.reduce((sum, price) => sum + price, 0) };\n";

/** A codebase at a base commit and at a shipped one, which adds the total and its test. */
export function makeCodebase(folder: string): { baseCommit: string; shippedCommit: string } {
  writeFiles(folder, { "src/total.js": "module.exports = {};\n", "README.md": "orders\n" });
  git(folder, ["init", "-q", "-b", "main"]);
  const baseCommit = commitAll(folder, "base");
  writeFiles(folder, { "src/total.js": TOTAL_SOURCE, "test/total.test.js": "require('node:assert').equal(require('../src/total.js').total([1, 2]), 3);\n" });
  return { baseCommit, shippedCommit: commitAll(folder, "add the total") };
}

export function makeComparisonFixture(base: string = mkdtempSync(join(tmpdir(), "comparison-"))): ComparisonFixture {
  const root = join(base, "root");
  const benchmarksDir = join(root, "benchmarks");
  const shopDir = join(root, "codebases", "shop");
  const transcriptRoot = join(base, "home", ".claude", "projects");
  const place = (path: string, value: unknown): void => writeFiles(benchmarksDir, { [path]: stringify(value) });
  const commits = makeCodebase(shopDir);
  place("pillars.yaml", { pillars: FIXTURE_PILLARS });
  const install = openInstall(join(base, "install"));
  return {
    base,
    root,
    benchmarksDir,
    shopDir,
    ...commits,
    runsRoot: join(base, "runs"),
    transcriptRoot,
    place,
    context: (extra = {}) => ({
      benchmarksDir,
      harnessDir: root,
      engineVersion: "1.2.3",
      codebasesDir: join(root, "codebases"),
      runsRoot: join(base, "runs"),
      transcriptRoot,
      install,
      ...extra,
    }),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

/** The code task over the fixture's codebase, with what a test adds. */
export const totalTask = (fixture: Pick<ComparisonFixture, "baseCommit" | "shippedCommit">, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "add-total",
  kind: "code",
  description: "Prices can be added up.",
  instruction: "Export a function total from src/total.js.",
  sources: [{ repo: "shop", commit: fixture.baseCommit, at: "codebases/shop" }],
  grader: { repo: "shop", shippedCommit: fixture.shippedCommit, hiddenTests: ["test/total.test.js"], command: "node test/total.test.js" },
  ...extra,
});

/**
 * A stand-in named like the CLI. It keeps a conversation's transcript where the CLI does, so it can be continued, reports the conversation's
 * whole cost, and notes in log.jsonl what it was given and saw. Its work is right from the turn after --right-after on.
 */
const CONVERSING_AGENT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const [instruction, cap, ...options] = process.argv.slice(2);
const option = (name) => options.find((text) => text.startsWith("--" + name + "="))?.slice(name.length + 3);
const resumed = option("resume");
const conversation = resumed ?? "conversation-" + require("node:crypto").randomUUID();
const folder = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME, ".claude"), "projects", process.cwd().replace(/[^A-Za-z0-9]/g, "-"));
fs.mkdirSync(folder, { recursive: true });
const transcript = path.join(folder, conversation + ".jsonl");
if (resumed !== undefined && !fs.existsSync(transcript)) {
  console.error("No conversation found with session ID: " + resumed);
  process.exit(1);
}
const turn = (fs.existsSync(transcript) ? fs.readFileSync(transcript, "utf-8").split("\\n").filter((line) => line.includes('"type":"user"')).length : 0) + 1;
const hidden = "codebases/shop/test/total.test.js";
fs.appendFileSync("log.jsonl", JSON.stringify({ instruction, cap: Number(cap), resumed: resumed ?? null, conversation, turn, files: fs.readdirSync("."), sawHiddenTest: fs.existsSync(hidden), otherTranscripts: fs.readdirSync(folder).filter((name) => name !== path.basename(transcript)) }) + "\\n");

const isRight = turn > Number(option("right-after") ?? 0);
fs.writeFileSync("work-of-" + instruction.replace(/[^a-z]+/gi, "-").toLowerCase() + ".txt", String(turn));
if (fs.existsSync("codebases/shop")) fs.writeFileSync("codebases/shop/src/total.js", isRight ? ${JSON.stringify(TOTAL_SOURCE)} : "module.exports = {};\\n");
if (option("commits") !== undefined) require("node:child_process").execFileSync("git", ["-c", "user.name=stand-in", "-c", "user.email=stand-in@localhost", "commit", "-q", "--allow-empty", "-m", "work"]);
if (option("asks-duncan") !== undefined) fs.writeFileSync("duncan-said.json", require("node:child_process").execFileSync("./duncan", ["workspaces", "{}"], { encoding: "utf-8" }));
const answer = isRight ? "Orders close at 18:00." : turn === 1 ? "All done." : "I could not find it.";
const usage = { input_tokens: 10 * turn, output_tokens: 5, cache_read_input_tokens: 100 * turn, cache_creation_input_tokens: 0 };
const record = (type, message) => fs.appendFileSync(transcript, JSON.stringify({ type, sessionId: conversation, cwd: process.cwd(), timestamp: new Date().toISOString(), message }) + "\\n");
record("user", { role: "user", content: instruction });
record("assistant", { id: "message-" + turn, role: "assistant", usage, content: [{ type: "text", text: answer }] });

const isCapped = Number(option("capped-at-turn")) === turn;
const named = option("unnamed") === undefined ? { session_id: resumed !== undefined && option("moves") !== undefined ? "another" : conversation } : {};
if (option("loses-its-transcript") !== undefined) fs.rmSync(transcript);
console.log(JSON.stringify({ type: "system", subtype: "init", apiKeySource: "none", ...named }));
console.log(JSON.stringify({ type: "result", subtype: isCapped ? "error_max_budget_usd" : "success", is_error: isCapped, result: answer, ...named, total_cost_usd: 0.5 * turn, num_turns: 1, usage }));
process.exit(isCapped ? 1 : 0);
`;

/** What the stand-in noted of one session. */
export interface NotedSession {
  instruction: string;
  cap: number;
  resumed: string | null;
  conversation: string;
  turn: number;
  files: string[];
  sawHiddenTest: boolean;
  otherTranscripts: string[];
}

export const notedSessions = (runDir: string): NotedSession[] =>
  readFileSync(join(runDir, "log.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as NotedSession);

/** Write the stand-in into a folder and give the command of a configuration that starts it, with what a test adds. */
export function conversingAgent(folder: string, ...options: string[]): string[] {
  const program = join(folder, "claude");
  writeFiles(folder, { claude: CONVERSING_AGENT });
  chmodSync(program, 0o755);
  return [program, "{instruction}", "{guardUsd}", "--resume={conversation}", ...options];
}

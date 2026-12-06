#!/usr/bin/env node
// Stands in for the claude CLI in tests. It never starts a model: it prints a fixture JSON result and,
// unless told not to, writes a fixture transcript for its session under STUB_TRANSCRIPT_ROOT.
// Behaviour comes from the environment: STUB_MODE (normal, fail, hang, spawn-child, capped), STUB_ANSWER,
// STUB_TRANSCRIPT_ROOT, STUB_NO_TRANSCRIPT and STUB_RECORD_ARGV (a file the received argv is written to) and STUB_RECORD_ROOT (a file the received DUNCAN_ROOT is written to).
// A stream-json agent is stood in for by STUB_STREAM (normal, none, warning, rejected, overage): it prints one
// JSON object per line, with a rate_limit_event except for none. STUB_FIVE and STUB_SEVEN set the utilizations
// (default 0.2 and 0.1), STUB_FIVE_RESETS and STUB_SEVEN_RESETS the reset times in epoch seconds, STUB_DELAY_MS
// a pause before the output. STUB_USAGE_SEQUENCE names a JSON file holding a list of such settings
// ({ stream, five, seven, fiveResets, sevenResets }), one entry per invocation in order, the last one repeating.
// A code task's agent is stood in for by STUB_WRITES (a JSON object of relative path to file content,
// written into the working directory) and STUB_PROBE_PATHS (a JSON list of relative paths) with
// STUB_PROBE_LOG (a file the paths' existence, as seen while the agent runs, is written to as JSON).
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const mode = process.env.STUB_MODE ?? "normal";
const answer = process.env.STUB_ANSWER ?? "The port is 8080, set in src/config.json.";
const runDirectory = process.cwd();
const sessionId = `stub-${basename(runDirectory)}`;
const tokenUsage = { input_tokens: 10, output_tokens: 40, cache_read_input_tokens: 500, cache_creation_input_tokens: 100 };

if (process.env.STUB_RECORD_ARGV) appendFileSync(process.env.STUB_RECORD_ARGV, `${JSON.stringify(process.argv.slice(2))}\n`);
if (process.env.STUB_RECORD_ROOT) writeFileSync(process.env.STUB_RECORD_ROOT, JSON.stringify({ root: process.env.DUNCAN_ROOT ?? null }));

if (process.env.STUB_PROBE_LOG) {
  const paths = JSON.parse(process.env.STUB_PROBE_PATHS ?? "[]");
  writeFileSync(process.env.STUB_PROBE_LOG, JSON.stringify(Object.fromEntries(paths.map((path) => [path, existsSync(join(runDirectory, path))]))));
}
for (const [path, content] of Object.entries(JSON.parse(process.env.STUB_WRITES ?? "{}"))) {
  mkdirSync(dirname(join(runDirectory, path)), { recursive: true });
  writeFileSync(join(runDirectory, path), content);
}

/** The settings of this invocation from STUB_USAGE_SEQUENCE, counting invocations in a file beside it. */
function streamSettings() {
  const file = process.env.STUB_USAGE_SEQUENCE;
  if (!file) return {};
  const entries = JSON.parse(readFileSync(file, "utf-8"));
  const counter = `${file}.count`;
  const index = existsSync(counter) ? Number(readFileSync(counter, "utf-8")) : 0;
  writeFileSync(counter, String(index + 1));
  return entries[Math.min(index, entries.length - 1)];
}

if (mode === "spawn-child") {
  // A child in the agent's own process group that would outlive it, as a test runner an agent started would.
  const child = spawn("sleep", ["600"], { stdio: "ignore" });
  if (process.env.STUB_CHILD_PID) writeFileSync(process.env.STUB_CHILD_PID, String(child.pid));
}

if (mode === "hang" || mode === "spawn-child") setTimeout(() => {}, 600000);
else if (mode === "fail") {
  process.stderr.write("stub agent failing on purpose\n");
  process.exit(3);
} else {
  if (process.env.STUB_TRANSCRIPT_ROOT && !process.env.STUB_NO_TRANSCRIPT) {
    const directory = join(process.env.STUB_TRANSCRIPT_ROOT, runDirectory.replace(/[^a-zA-Z0-9]/g, "-"));
    mkdirSync(directory, { recursive: true });
    const anchors = { sessionId, cwd: runDirectory, isSidechain: false };
    const records = [
      { ...anchors, type: "user", timestamp: "2026-10-01T09:00:00.000Z", uuid: "u1", message: { role: "user", content: "question" } },
      {
        ...anchors,
        type: "assistant",
        timestamp: "2026-10-01T09:00:02.000Z",
        uuid: "u2",
        requestId: "req-1",
        message: { id: "msg_1", role: "assistant", usage: tokenUsage, content: [{ type: "text", text: answer }] },
      },
    ];
    writeFileSync(join(directory, `${sessionId}.jsonl`), `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
  }
  const settings = streamSettings();
  const stream = settings.stream ?? process.env.STUB_STREAM;
  const delay = Number(process.env.STUB_DELAY_MS ?? 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  const rejected = stream === "rejected";
  const capped = mode === "capped";
  const failed = capped || rejected;
  const resultLine = {
    type: "result",
    subtype: capped ? "error_max_budget_usd" : rejected ? "error_rate_limited" : "success",
    is_error: failed,
    duration_ms: 2000,
    num_turns: 2,
    result: answer,
    session_id: sessionId,
    total_cost_usd: 0.0123,
    usage: tokenUsage,
  };
  const lines = [resultLine];
  if (stream !== undefined) {
    const five = Number(settings.five ?? process.env.STUB_FIVE ?? 0.2);
    const seven = Number(settings.seven ?? process.env.STUB_SEVEN ?? 0.1);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const event = {
      type: "rate_limit_event",
      rate_limit_info: {
        status: stream === "rejected" ? "rejected" : stream === "warning" ? "allowed_warning" : "allowed",
        isUsingOverage: stream === "overage",
        overageStatus: "rejected",
        unifiedWindows: {
          five_hour: { utilization: five, resetsAt: Number(settings.fiveResets ?? process.env.STUB_FIVE_RESETS ?? nowSeconds + 3 * 3600) },
          seven_day: { utilization: seven, resetsAt: Number(settings.sevenResets ?? process.env.STUB_SEVEN_RESETS ?? nowSeconds + 4 * 86400) },
        },
      },
      session_id: sessionId,
    };
    lines.unshift({ type: "system", subtype: "init", session_id: sessionId });
    if (stream !== "none") {
      lines.splice(1, 0, event);
      lines.splice(2, 0, { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: answer }] } });
      // A second, earlier event proves the last one is the reading.
      lines.splice(1, 0, { ...event, rate_limit_info: { ...event.rate_limit_info, status: "allowed", isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: 1 }, seven_day: { utilization: 0.01, resetsAt: 1 } } } });
    }
  }
  process.stdout.write(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  process.exit(failed ? 1 : 0);
}

#!/usr/bin/env node
// PostToolUse entry: after each tool call, warn once per crossing of the context soft cap.
//
// Deliberately thin, like turn-marker.mjs and recall-graph.mjs beside it: the behaviour lives in
// the tested module at src/governor/claude-sensor.ts, and the cap and the warning setting come
// through config.ts (contextSoftCap and contextBudgetWarning in config.json, AI_CONTEXT_SOFT_CAP
// and AI_CONTEXT_BUDGET_WARNING for one session; the warning is off by default). This file is
// checked in so a fresh clone has the entry before its first build. Below the cap, or with the
// warning off, it prints nothing; every failure it can have — an unbuilt dist, unreadable stdin, an
// unreadable transcript — prints nothing too, at exit zero.
let output = "";
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { config } = await import("../dist/config.js");
  const { runContextBudget } = await import("../dist/governor/claude-sensor.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }

  const rootDir = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../../", import.meta.url));
  output = await runContextBudget(input, {
    rootDir,
    cap: config.contextSoftCap,
    warning: config.contextBudgetWarning,
  });
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

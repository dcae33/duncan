#!/usr/bin/env node
// PreToolUse entry: deny a write into the host's session scratchpad and give .ai/scratch/ instead.
//
// Deliberately thin, like heavy-guard.mjs beside it: the decision lives in the tested module at
// src/scratchpad/guard.ts, and the durable folder it names is the project's own .ai/scratch/ by
// absolute path, the project folder being the root and not the engine's. It imports nothing else
// from dist, so it stays fast on every call. This file is checked in so a fresh clone has the entry
// before its first build. Every failure it can have (an unbuilt dist, unreadable stdin, input it
// cannot parse) prints nothing at exit zero, which allows the call.
let output = "";
try {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { runScratchpadGuard } = await import("../dist/scratchpad/guard.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  const rootDir = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../../", import.meta.url));
  output = runScratchpadGuard(input, join(rootDir, ".ai", "scratch"));
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

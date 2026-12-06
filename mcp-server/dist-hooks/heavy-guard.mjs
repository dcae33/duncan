#!/usr/bin/env node
// PreToolUse entry: deny a bare heavy job on the shell tool and give the heavy-run form instead.
//
// Deliberately thin, like context-budget.mjs beside it: the decision lives in the tested module at
// src/heavy/guard.ts, and the wrapped command names this install's own CLI by absolute path. It
// imports nothing else from dist, so it stays fast on every shell call. This file is checked in so a
// fresh clone has the entry before its first build. Every failure it can have (an unbuilt dist,
// unreadable stdin, input it cannot parse) prints nothing at exit zero, which allows the command.
let output = "";
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { runHeavyGuard } = await import("../dist/heavy/guard.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  output = runHeavyGuard(input, fileURLToPath(new URL("../dist/cli.js", import.meta.url)));
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

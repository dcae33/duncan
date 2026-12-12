#!/usr/bin/env node
// PreToolUse entry: deny a shell command that names a file of the list of secrets files.
//
// Deliberately thin, like scratchpad-guard.mjs beside it: the decision lives in the tested module at
// src/secrets/guard.ts, and the command the reason names to read a file's names is the built one beside
// this entry. It imports nothing else from dist, so it stays fast on every shell call. This file is
// checked in so a fresh clone has the entry before its first build. Every failure it can have (an
// unbuilt dist, unreadable stdin, input it cannot parse) prints nothing at exit zero, which allows the call.
let output = "";
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { runSecretsGuard } = await import("../dist/secrets/guard.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  output = runSecretsGuard(input, { cliPath: fileURLToPath(new URL("../dist/cli.js", import.meta.url)) });
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

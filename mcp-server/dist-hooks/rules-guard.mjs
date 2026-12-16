#!/usr/bin/env node
// PreToolUse entry: hold the checked rules of the product and of each workspace before a step.
//
// Deliberately thin, like scratchpad-guard.mjs beside it: the decision lives in the tested module at
// src/rules/decide.ts. The root is the project folder the host names, the engine the folder two up
// from here. This file is checked in so a fresh clone has the entry before its first build. Every
// failure it can have (an unbuilt dist, unreadable stdin, input it cannot parse) prints nothing at exit
// zero, which allows the step.
let output = "";
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { runRulesGuard } = await import("../dist/rules/decide.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  const engineDir = fileURLToPath(new URL("../../", import.meta.url));
  output = runRulesGuard(input, { rootDir: process.env.CLAUDE_PROJECT_DIR || engineDir, engineDir });
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

#!/usr/bin/env node
// UserPromptSubmit entry: say the rules that apply at the person's prompt.
//
// Deliberately thin, like heavy-guard.mjs beside it: the logic lives in the tested module at
// src/memory/reminder.ts. This file is checked in so a fresh clone has the entry before its first
// build. Every failure it can have (an unbuilt dist, unreadable stdin, input it cannot parse) prints
// nothing at exit zero, which leaves the host's event untouched.
let output = "";
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { runMemoryReminder } = await import("../dist/memory/reminder.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  const engineDir = fileURLToPath(new URL("../../", import.meta.url));
  output = runMemoryReminder(input, { root: process.env.CLAUDE_PROJECT_DIR || process.cwd(), now: Date.now(), engineDir });
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

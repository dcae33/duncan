#!/usr/bin/env node
// Stop, SubagentStop and SubagentStart entry: send an agent back to its failing tests once, or let its turn end.
//
// Deliberately thin, like scratchpad-guard.mjs beside it: the decision lives in the tested module at
// src/tests-for/send-back.ts. This file is checked in so a fresh clone has the entry before its
// first build. It exits 2 with the failures on stderr to send the agent back, and exits 0 for every
// other answer and for every failure it can have itself (an unbuilt dist, unreadable stdin, a run
// that throws), which lets the turn end.
let answer = { exit: 0, message: "" };
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { sendBackFromHook } = await import("../dist/tests-for/send-back.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  answer = await sendBackFromHook(input, process.env, fileURLToPath(new URL("../dist/cli.js", import.meta.url)));
} catch {
  answer = { exit: 0, message: "" };
}

if (answer.exit === 2) {
  process.stderr.write(`${answer.message}\n`);
  process.exit(2);
}
if (answer.message !== "") process.stdout.write(`${answer.message}\n`);
process.exit(0);

#!/usr/bin/env node
// Status line entry: the session's context against the soft cap, after every assistant message.
//
// Deliberately thin, like the hook entries beside it: the behaviour lives in the tested module at
// src/governor/statusline.ts, and the cap comes through config.ts (contextSoftCap in config.json,
// AI_CONTEXT_SOFT_CAP for one session). This file is checked in so a fresh clone has the entry
// before its first build. Every failure it can have — an unbuilt dist, unreadable stdin — prints
// `ctx ?`, at exit zero, so the host never shows an error in its place.
let line = "ctx ?";
try {
  const { readFileSync } = await import("node:fs");
  const { config } = await import("../dist/config.js");
  const { statusLineOf } = await import("../dist/governor/statusline.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }

  line = statusLineOf(input, { cap: config.contextSoftCap, color: !process.env.NO_COLOR });
} catch {
  line = "ctx ?";
}

process.stdout.write(`${line}\n`);
process.exit(0);

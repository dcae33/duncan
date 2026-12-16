#!/usr/bin/env node
// PostToolUse entry on Bash: tell the agent a forbidden sign a shell step wrote into a file it named.
//
// Deliberately thin, like rules-guard.mjs beside it: the look lives in the tested module at
// src/rules/after.ts. It ends before it loads anything when the step left no note. This file is
// checked in so a fresh clone has the entry before its first build. Every failure it can have prints
// nothing at exit zero, which leaves the step as it is.
let output = "";
try {
  const { existsSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");

  const input = readFileSync(0, "utf-8");
  const toolUseId = JSON.parse(input)?.tool_use_id;
  const rootDir = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../../", import.meta.url));
  // The same name the guard gave the note before the step.
  const note = typeof toolUseId === "string" ? join(rootDir, "assistant", "rules", "after", `${toolUseId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120)}.json`) : "";
  if (note !== "" && existsSync(note)) {
    try {
      (await import("node:module")).enableCompileCache?.();
    } catch {
      // Without the cache the look is slower, never off.
    }
    const { runAfterLook } = await import("../dist/rules/after.js");
    output = runAfterLook(input, rootDir);
  }
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

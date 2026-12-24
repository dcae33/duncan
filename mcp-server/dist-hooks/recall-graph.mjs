#!/usr/bin/env node
// UserPromptSubmit entry: read the harness's JSON from stdin, write the hook's JSON to stdout.
//
// Deliberately thin. All the behaviour lives in the tested module at src/find/message.ts, which gives
// what the records say on the message; the file keeps its first name, since installs name it. This file
// exists because the harness invokes a script, not a function. It is checked in (unlike dist/, which
// is not) so a fresh clone has the entry point even before the first build, and every failure it can
// have — an unbuilt dist, an unreadable stdin, anything — produces the same valid empty output the
// module produces, at exit zero.
const EMPTY = JSON.stringify({
  hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "" },
});

let output = EMPTY;
try {
  try {
    (await import("node:module")).enableCompileCache?.();
  } catch {
    // Without the cache the hook is slower, never off.
  }
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { runMessageHook } = await import("../dist/find/message.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }

  // The repo root as the harness knows it, falling back to this file's own location so the hook
  // works when invoked directly.
  const rootDir = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../../", import.meta.url));
  output = await runMessageHook(input, { rootDir });
} catch {
  output = EMPTY;
}

process.stdout.write(output);
process.exit(0);

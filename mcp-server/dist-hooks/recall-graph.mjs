#!/usr/bin/env node
// UserPromptSubmit entry: read the harness's JSON from stdin, write the hook's JSON to stdout.
//
// Deliberately thin. All the behaviour lives in the tested module at src/graph/hook.ts; this file
// exists because the harness invokes a script, not a function. It is checked in (unlike dist/, which
// is not) so a fresh clone has the entry point even before the first build, and every failure it can
// have — an unbuilt dist, an unreadable stdin, anything — produces the same valid empty output the
// module produces, at exit zero.
const EMPTY = JSON.stringify({
  hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "" },
});

let output = EMPTY;
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { runHook } = await import("../dist/graph/hook.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }

  // The repo root as the harness knows it, falling back to this file's own location so the hook
  // works when invoked directly.
  const rootDir = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../../", import.meta.url));
  output = runHook(input, { rootDir });
} catch {
  output = EMPTY;
}

process.stdout.write(output);
process.exit(0);

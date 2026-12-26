#!/usr/bin/env node
// PreToolUse entry: hold the checked rules of the product and of each workspace before a step, and
// say beside a step let through, a file read among them, the rules its moment calls.
//
// Deliberately thin, like scratchpad-guard.mjs beside it: the decision lives in the tested module at
// src/rules/decide.ts. The root is the project folder the host names, the engine the folder two up
// from here. This file is checked in so a fresh clone has the entry before its first build. Every
// failure it can have (an unbuilt dist, unreadable stdin, input it cannot parse) prints nothing at exit
// zero, which allows the step.
let output = "";
try {
  // The rules' packages take most of each start; node keeps their compiled code where it can (22.1 and later).
  try {
    (await import("node:module")).enableCompileCache?.();
  } catch {
    // Without the cache the guard is slower, never off.
  }
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }
  const engineDir = fileURLToPath(new URL("../../", import.meta.url));
  const rootDir = process.env.CLAUDE_PROJECT_DIR || engineDir;
  let tool;
  try {
    tool = JSON.parse(input)?.tool_name;
  } catch {
    tool = undefined;
  }
  // A read is only said to, so a root whose rules speak of no read is let through before the rules load, unless the file is one no session reads.
  if (tool === "Read" && !(await import("../dist/rules/read-filter.js")).anyRuleOnReads(rootDir, engineDir)) {
    const { secretFolderReached } = await import("../dist/secrets/install-folders.js");
    const step = JSON.parse(input);
    if (secretFolderReached(String(step.tool_input?.file_path ?? ""), step.cwd || rootDir, rootDir) === undefined) process.exit(0);
  }
  const { runRulesGuard } = await import("../dist/rules/decide.js");
  output = runRulesGuard(input, { rootDir, engineDir });
} catch {
  output = "";
}

if (output !== "") process.stdout.write(output);
process.exit(0);

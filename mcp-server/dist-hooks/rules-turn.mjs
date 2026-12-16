#!/usr/bin/env node
// Stop entry: look at what the agent wrote to the person in the turn that just ended.
//
// Deliberately thin, like rules-guard.mjs beside it: the look lives in the tested module at
// src/rules/turn.ts. It ends before it loads anything when no rule's head names the conversation. This
// file is checked in so a fresh clone has the entry before its first build. It prints nothing and
// always ends at exit zero, so the turn ends whatever it found.
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");

  const input = readFileSync(0, "utf-8");
  const engineDir = fileURLToPath(new URL("../../", import.meta.url));
  const rootDir = process.env.CLAUDE_PROJECT_DIR || engineDir;
  if ((await import("../dist/rules/read-filter.js")).anyRuleOnConversation(rootDir, engineDir)) {
    try {
      (await import("node:module")).enableCompileCache?.();
    } catch {
      // Without the cache the look is slower, never off.
    }
    await (await import("../dist/rules/turn.js")).runTurnLook(input, { rootDir, engineDir });
  }
} catch {
  // A look that fails leaves the turn as it is.
}
process.exit(0);

#!/usr/bin/env node
// Turn-marker entry: append one waiting-clock marker for the hook that invoked it.
//
// argv[2] names the moment: "start" (UserPromptSubmit — the operator acted) or "end" (Stop — the
// agent went quiet). Deliberately thin, like recall-graph.mjs beside it: the behaviour lives in the
// tested module at src/activity/turn-marker.ts, and this file is checked in so a fresh clone has
// the entry before its first build. Every failure it can have — an unbuilt dist, unreadable stdin,
// a missing store — misses one marker and nothing else, at exit zero.
try {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { emitTurnMarker } = await import("../dist/activity/turn-marker.js");

  let input = "";
  try {
    input = readFileSync(0, "utf-8");
  } catch {
    input = "";
  }

  const kind = process.argv[2] === "end" ? "turn-end" : "turn-start";
  const rootDir = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL("../../", import.meta.url));
  await emitTurnMarker(kind, input, { rootDir });
} catch {
  // A marker that cannot be written is a marker missed, never a failed hook.
}
process.exit(0);

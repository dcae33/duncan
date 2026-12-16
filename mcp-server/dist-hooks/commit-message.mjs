#!/usr/bin/env node
// Started by the commit-msg hook Duncan puts into a repository on the person's word: the install's root
// and the file git hands the hook, which holds the message.
//
// Deliberately thin, like rules-guard.mjs beside it: the check lives in the tested module at
// src/rules/repo-hook.ts. This file is checked in so a fresh clone has the entry before its first build.
// It ends at 1 with the refusals on stderr, which makes git give the commit up. A check that cannot run
// says so in one line and lets the commit through.
let refused = "";
try {
  try {
    (await import("node:module")).enableCompileCache?.();
  } catch {
    // Without the cache the check is slower, never off.
  }
  const { fileURLToPath } = await import("node:url");
  const [rootDir, messageFile] = process.argv.slice(2);
  const { refuseCommitMessage } = await import("../dist/rules/repo-hook.js");
  refused = refuseCommitMessage(messageFile, { rootDir, engineDir: fileURLToPath(new URL("../../", import.meta.url)) });
} catch (error) {
  process.stderr.write(`Duncan: nothing checked this commit message (${String(error?.code ?? error?.message ?? error).split("\n")[0]}).\n`);
}

if (refused !== "") {
  process.stderr.write(`${refused}\nNo commit was made.\n`);
  process.exit(1);
}
process.exit(0);

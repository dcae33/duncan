# Act 0 — Foundation

**Goal:** the clone builds and one read-only command runs, so the engine is proven working.
**Teaches:** the CLI is the engine; the LLM is a loader on top of it.
**Zero-state guarantee:** nothing here reads project state; a bare clone is enough.

## The first push-back invitation lands here

Open by telling the user, in your own words: *"I'll walk you through setup, but tell me the moment any step doesn't match what you see, or if you'd do it differently — correct me freely. That's how this repo is meant to be used, and later I'll turn your corrections into memory your assistant keeps."* Mean it: invite disagreement now and at every act.

## Beats

1. **Confirm the toolchain.** Node ≥ 22.5 (the store features need it). If it's older, say so plainly and point to an upgrade — don't proceed on a version that will fail later.
2. **Build the engine:**
   ```
   cd mcp-server && npm install && npm run build
   ```
   An install arrives built, with its packages, in its engine folder: where the root has an `engine/` folder and the launcher `duncan`, pass this step over and say so. If the build fails, read the error with the user conversationally — a missing dependency or an old Node is the usual cause. Don't paper over it.
3. **Smoke-check with a read-only command:**
   ```
   node mcp-server/dist/cli.js milestones '{"project":"any"}'
   ```
   An empty or "project not found" result is success here — the point is the binary runs and answers. (Read-only commands, and everything the tutorial needs, are exempt from the setup gate, so this works before setup completes.)
4. **Say once whether the install is full or a trial.** Read `install` in the answer of:
   ```
   node mcp-server/dist/cli.js setup '{"action":"status"}'
   ```
   On a full install, say in one sentence that the sessions Duncan starts by itself run in a sandbox. On a trial, say that it is a trial, why, what it has and lacks and what makes it full, in the answer's own words, and go on: the workflow is whole on a trial, so every act of this setup works. Say it here and not again in the later acts.
5. **Name what just happened:** the CLI is the workflow engine; your LLM calls it. Swap the LLM later and the engine — and everything it stored — stays.

## Stamp

```
node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-0"}'
```

Then move to `act-1-profile.md`.

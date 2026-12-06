# Intermission — you're set up

**Goal:** an honest checkpoint. The environment is complete and the gate is lifted; nothing after this is required.

## Flip completion — the gate lifts here

Acts 0–4 are done: the engine runs, the profile is theirs, their tools are wired, they've steered memory and used a skill. Mark setup complete:

```
node mcp-server/dist/cli.js setup '{"action":"complete"}'
```

This flips the setup gate — the project-workflow commands (`create-spec`, `create-plan`, `claim-task`, `update-status`, `complete`, `init`) now work. Confirm with:

```
node mcp-server/dist/cli.js setup '{"action":"status"}'
```

`gated: false` means they're ready.

## The honest checkpoint

Tell the user plainly: *"You're set up. You can stop here and bring your own real work — the environment is ready. Or, if you'd like to see the full spec → plan → build loop once with guardrails, there's an optional Act 5 on a throwaway project."*

Do not oversell Act 5. Setup — the thing they needed — is done.

## If they stop here

Point them at the core loop for when they start real work: describe a feature, and you'll take it through `create-spec` → `create-plan` → `/plan-review` → execute → `complete`. That's the spine; they've already met the pieces around it.

## If they continue

Move to `act-5-first-project.md`.

---
name: start-here
description: The first-run initialization journey — set up this repo for your LLM(s), configured and personalized, while learning how it works by using it
argument-hint: "[act]"
classification: judgement
classification-reason: Drives a first-run setup conversation, adapting the path to what the operator answers.
---

# /start-here — the initialization journey

You (the LLM) narrate and drive a new user from a fresh clone to a working, personalized setup. This is **the** journey every install must complete; finishing Acts 0–4 flips the setup gate and unlocks the project-workflow commands.

Read this index, then load and run **one act at a time** from the files beside it — a tutorial is read incrementally. Stamp each act into the setup gate as you finish it (`node mcp-server/dist/cli.js setup '{"action":"stamp","act":"act-0"}'`), and flip completion at the intermission.

## The through-line: push back

From the very first step, tell the user — repeatedly — that challenging you is the point: *"If you'd do any of this differently, say so. Correcting me is how this repo is meant to be used, and I'll remember what you tell me."* The corrections and preferences they voice in Acts 0–2 are the **real material** Act 3 proposes back as steered memory. Never fabricate a signal to demo with; if they pushed back on nothing, Act 1's stated preferences alone carry Act 3.

## The acts

| Act | File | Goal |
|---|---|---|
| 0 | `act-0-foundation.md` | Clone builds and runs; first push-back invitation |
| 1 | `act-1-profile.md` | Workspaces created (`workspace-init`, so `instance.yaml` exists), then the profile in `workspaces/{ws}/profile.md` written *with* the user |
| 2 | `act-2-wire-up.md` | The user's LLM(s) configured; swappable-loader proven |
| 3 | `act-3-steered-memory.md` | Steered memory lived: approve / edit / reject |
| 4 | `act-4-skills-tour.md` | The skills surface, zero-state-safe |
| — | `intermission.md` | Setup complete — honest checkpoint (gate flips here) |
| 5 (opt) | `act-5-first-project.md` | First core-loop arc on the learn-log project |

## Re-run safety

Before each act, check `setup status` (`node mcp-server/dist/cli.js setup '{"action":"status"}'`). If an act is already stamped, or a step's output already exists (workspaces listed by `workspaces '{}'`, profile present, init files current), offer **skip or redo** — never a destructive reset. On a grandfathered install (no state file) this playbook is optional guidance, not a gate.

## Zero-state

Nothing here needs a project folder or prior repo history. Every act carries a **zero-state guarantee**; keep them honest — if a beat would need accumulated state, it doesn't belong in the tutorial.

## Non-Claude clients

Every step quotes its CLI command inline, so any LLM can drive this with no MCP dependency. The universal skill fallback — taught in Act 2 — is: *ask your LLM to read `domains/it/playbooks/{name}/SKILL.md` and follow it.*

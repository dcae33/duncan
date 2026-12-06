# Inbox

This directory is the inbox of the legacy layout, used only while an install has no `instance.yaml`. With workspaces mounted the inbox is `workspaces/{ws}/inbox/`.

It holds **raw, unprocessed input** awaiting triage by the `/inbox` skill — meeting notes, brain dumps, voice-memo transcripts, tablet exports, anything the operator hasn't yet sorted into projects, decisions, or tasks.

Only this `README.md` is tracked. Everything else here is gitignored.

## How it works

1. Drop raw notes into this directory in any format — markdown, plain text, exported images. Filename convention: `YYYY-MM-DD-{short-topic}.md`.
2. Run `/inbox` (or read `.claude/skills/inbox/SKILL.md` for the prompt logic) — it classifies each item as task / idea / decision / question / research / learning and routes it to the right place under the project's folder (`workspaces/{ws}/projects/{project}/`) or the workspace's own folders.
3. After processing, you usually delete the raw file (the structured output lives in the routed destinations).

## Conventions

- One topic per file when possible. The `/inbox` skill handles multi-topic dumps but routes more cleanly when input is pre-segmented.
- Don't worry about formatting raw notes — they're a scratch surface, not a deliverable.
- If you use a tablet or similar device, set its export to drop into this directory directly.

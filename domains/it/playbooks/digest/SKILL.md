---
name: digest
description: Generate a daily digest of work activity and priorities across all projects, including a cross-project priority signal that surfaces stalled/neglected projects. File-based (no database).
argument-hint: "[yesterday|today|YYYY-MM-DD]"
model-tier: light
classification: recall
classification-reason: Derives activity and priority figures from file-canonical state and lists them.
---

# Daily Digest

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

State is **file-based YAML** (the database was removed at v0.5.2): milestone/task state lives in `workspaces/{ws}/projects/{name}/state/meta.yaml` and `state/milestones/*.yaml`. Activity by date comes from git. The digest covers every mounted workspace (`node mcp-server/dist/cli.js workspaces '{}'` lists them) and groups its output by workspace when there is more than one.

## Input

`$ARGUMENTS` may specify a date or mode:
- `yesterday` or no argument — summarize yesterday's activity, suggest today's priorities
- `today` — summarize today's activity so far
- `YYYY-MM-DD` — summarize a specific date

## Process

### 1. Gather activity data (file-based)

Read state using the canonical patterns in **`domains/it/reading-project-state.md`** — for the digest, gather:
- **Git activity** for the target date (the source of dated activity — no per-task timestamps).
- **Currently in-progress / blocked tasks** across all projects' milestone YAMLs, in every workspace.
- **Unprocessed inbox items**: `ls workspaces/*/inbox/*.md 2>/dev/null`.

### 2. Compute the cross-project priority signal

Use the **Staleness / priority signal** pattern from `domains/it/reading-project-state.md`: per project, combine staleness (days since `meta.yaml > lastUpdated` and/or last commit) with the blocked-task count. A project that hasn't moved in many days **and** has blocked tasks **ranks** higher (more neglected). Weighting is a tunable — start simple (e.g. staleness-days + 2×blocked-count) and adjust after the first run. **Rank** projects and **surface** the most neglected. Read-only; adds no tracking fields.

### 3. Generate digest

Write the digest to `workspaces/{ws}/journal/YYYY-MM-DD.md`. `{ws}` is the default workspace, because a digest that spans workspaces would otherwise carry a never-leaves workspace's project names into a may-sync one. A digest that covers the projects of one workspace only goes to that workspace's journal:

```markdown
# Daily Digest — YYYY-MM-DD

## Accomplished
- [project] what was done (from git activity), under a workspace heading when there is more than one workspace

## In Progress
- [project] what's being worked on (from in_progress tasks)

## Needs Attention
- [blocked tasks, unprocessed inbox]

## Stalled / Neglected (priority signal)
- [project] — stalled {N}d, {B} blocked tasks   ← ranked, most neglected first
- ...

## Suggested Priorities
Based on the priority signal and profile goals:
1. ...
2. ...
```

### 4. Output

Display the digest. Keep it scannable — bullets, not paragraphs. Skip projects with no activity and a healthy priority signal (don't pad). Explicitly name stalled projects (e.g. "project X stalled 8d, 3 blocked") so neglect surfaces without per-project checking.

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first.
- File-based only — no database queries.
- Adjust date arithmetic for the requested date.
- If no git activity or task changes found, say so briefly — don't pad.
- Priorities factor in: the cross-project priority signal, active in-progress tasks, unprocessed inbox items, and growth goals from `workspaces/{ws}/growth/goals.md`.
- If a previous digest exists for the same date, append updates rather than overwriting.
- The priority score reads existing state only; it adds no new tracking fields.

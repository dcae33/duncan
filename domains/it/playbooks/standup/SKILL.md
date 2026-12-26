---
name: standup
description: Use for a short standup update from recent activity
argument-hint: "[project] [timeframe]"
model-tier: light
classification: recall
classification-reason: Reads recent activity and task state and states it concisely.
---

# Standup Prep

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

`$ARGUMENTS` may include:
- A project name to scope the standup (e.g., `my-app`, `api-service`)
- A timeframe (e.g., `week`, `3d`) — defaults to last 24h
- Both (e.g., `my-app week`)

If no project specified, generate a cross-project standup that covers every mounted workspace (`node mcp-server/dist/cli.js workspaces '{}'`) and groups by workspace when there is more than one.

## Process

### 1. Gather Data

Read the operator's name and email from the profile in `workspaces/{ws}/profile.md` (the project's workspace, else the default workspace) and use them as `{operator_name}` / `{operator_email}` below.

**Recent commits** (scoped to project if specified):
```bash
# For specific project:
git -C codebases/{project}/{repo} log --all --author="{operator_name}" --since="24 hours ago" --oneline
# For all projects:
for dir in codebases/*/; do ... done
```

**Task state** — read per the **Task-status** and **In-progress / blocked** patterns in `domains/it/reading-project-state.md` (each project's `state/milestones/*.yaml` gives current `status`/`assignee`). Recent *completed* work is dated via `summary.md` + the commits above — milestone YAMLs have no per-task timestamps, so cross-reference commits to attribute "done since last standup".

In a project with `now.md`, older closings have left `summary.md`: search the month files `history/YYYY-MM.md` too for their `**Completed**` lines, so that none is missed.

**Check for blockers**: any `workspaces/{ws}/inbox/questions.md` items tagged as blocking, in each workspace.

**Check journal**: read `workspaces/{ws}/journal/` for the most recent entry if it exists.

### 2. Generate Standup

Output format — 3 sections, max 3 bullets each:

```
**Done** (since last standup):
- [project] what was completed
- ...

**Doing** (working on now):
- [project] what's in progress
- ...

**Blocked/Need** (if any):
- [project] what's stuck and what you need
```

### 3. Output Modes

**Default**: Display the standup in the terminal, ready to read aloud or paste into chat.

**If `$ARGUMENTS` contains `save`**: Also write to `workspaces/{ws}/reports/standup-YYYY-MM-DD.md` (the workspace of the project in hand, else the default workspace; a cross-workspace standup goes to the default).

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Keep it tight — this is for verbal delivery, not a report
- If nothing happened (weekend, day off), say "no updates" rather than inventing content
- Group by project when cross-project, skip projects with no activity
- Don't include internal tooling work (Duncan changes) unless explicitly relevant
- If the journal has relevant context, use it rather than re-querying everything

---
name: changelog
description: Use to put together a readable changelog from completed milestones; read-only
argument-hint: "[project] [since-date]"
classification: recall
classification-reason: Assembles entries from completed milestones' task names and summary.md; nothing is decided, only gathered and ordered.
---

# Changelog

You are assembling a human-readable changelog from a project's **completed** milestones. Read the workspace profiles (`workspaces/{ws}/profile.md`) first if acting in the broader assistant context.

## Input

`$ARGUMENTS`:
- **Project** — project under `workspaces/{ws}/projects/` (any mounted workspace; `where` finds it). Infer from context if omitted.
- **Since date** (optional, `YYYY-MM-DD`) — only include milestones completed on or after this date.

## Source

- **`summary.md`** — the milestone history (completion entries, notes, task lists). In a project with `now.md`, older closings have left `summary.md`: search the month files `history/YYYY-MM.md` too for their `**Completed**` lines, so that none is missed.
- **`state/milestones/*.yaml`** — to confirm a milestone is **completed** (all tasks `done`) and to read task names.

## Process

1. Identify **completed** milestones — those with a completion entry in `summary.md` (and/or all tasks `done` in their milestone YAML). **Exclude** any in-progress, pending, or blocked milestone — only finished work appears in a changelog.
2. Order them **newest-first** (by completion date).
3. For each, derive bullet points from the task **names** and the `summary.md` notes — phrased for a human reader (what shipped), not raw task ids.

## Output

```markdown
# Changelog — {project}

## {milestone} — {completion date}
- {task-name-derived bullet}
- {task-name-derived bullet}

## {earlier milestone} — {date}
- ...
```

Show it to the operator. Read-only — don't write it into project files or commit unless asked (if asked, a `CHANGELOG.md` under the project or `docs/` is the natural home).

## Rules

- **Completed milestones only** — never list in-progress/pending/blocked work.
- **Newest-first.**
- Derive bullets from real task names and summary entries — don't invent shipped features.
- Read-only by default; the operator decides where it lives.

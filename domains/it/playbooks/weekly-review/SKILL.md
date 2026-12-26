---
name: weekly-review
description: Use at the end of the week to review projects, clear the inbox and set priorities
argument-hint: "[week-of-YYYY-MM-DD]"
classification: judgement
classification-reason: Prioritises across projects and decides what the coming week should carry.
---

# Weekly Review

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

`$ARGUMENTS` may specify a week start date. Defaults to the current week (Monday–Sunday).

## Process

### 1. Aggregate Week's Activity

File-based state has **no per-task timestamps**, so dated "this week" activity comes from git and the dated entries in each project's `summary.md`. Current task status comes from the milestone YAMLs. The review covers every mounted workspace (`node mcp-server/dist/cli.js workspaces '{}'`) and groups by workspace when there is more than one.

**Milestones completed this week** — scan each project's `summary.md` for completion entries dated within `{monday}`–`{next_monday}` (the `complete` command stamps these). Cross-check with milestone YAMLs where all tasks are `done`.

In a project with `now.md`, older closings have left `summary.md`: search the month files `history/YYYY-MM.md` too for their `**Completed**` lines, so that none is missed.

**Work completed this week** — derive from git commits in the window (below) plus the milestones whose summary entries fall in the window; attribute by project.

**Git activity across all codebases**:
```bash
for dir in codebases/*/; do
  name=$(basename "$dir")
  count=$(git -C "$dir" log --all --author="$(git config user.name)" --since="{monday}" --until="{next_monday}" --oneline 2>/dev/null | wc -l)
  if [ "$count" -gt 0 ]; then
    echo "$name: $count commits"
  fi
done
```

**Daily journal entries** — read `workspaces/{ws}/journal/` (each workspace) for entries within the week.

### 2. Cross-Project Status

**Active milestones health** — per the **Active milestones** and **Task-status tally** patterns in `domains/it/reading-project-state.md`: for each project, `meta.yaml > activeMilestones`, then tally each milestone YAML's task `status`.

**Stale projects** — use the **Staleness / priority signal** pattern from the same reference (staleness days + blocked-task count). Flag projects stale > 14 days. Read-only; adds no tracking fields.

### 3. Inbox & Growth Review

- Check `workspaces/{ws}/inbox/` (each workspace) for unprocessed items — list them, flag items older than 7 days
- Read `workspaces/{ws}/growth/goals.md` (if it exists) — was any progress made this week?
- Check `workspaces/{ws}/decisions/` for decisions logged this week
- Scan `workspaces/*/projects/*/watching.md` (where present) for stale watch items — entries older than 14 days without visible movement in `summary.md`/git. Flag these for the operator to either nudge the owner or drop the item.

### 4. Generate Weekly Review

Write to `workspaces/{ws}/journal/{YYYY}-W{NN}-review.md`, where `{ws}` is the default workspace (a review that spans workspaces would otherwise carry a never-leaves workspace's project names into a may-sync one; a review that covers one workspace only goes to that workspace's journal):

```markdown
# Weekly Review — W{NN} ({monday} to {friday})

## Accomplished
By project, what was completed this week:
- [project] milestone/tasks completed, key outcomes
- ...

## Cross-Project Health
| Project | Active Milestone | Progress | Last Activity |
|---------|-----------------|----------|---------------|
| my-app  | auth-rework      | 10/13 done | 2026-03-25 |
| ...     | ...             | ...      | ...           |

## Stale / Needs Attention
- Projects or milestones with no recent activity
- Inbox items sitting too long

## Growth
- Progress on learning goals (if any)
- Skills exercised this week (architecture reviews, presentations, etc.)

## Decisions Made
- Decisions logged this week with brief context

## Next Week Priorities
Based on project state, stale items, inbox, and profile goals:
1. ...
2. ...
3. ...
```

### 5. Output

Display the review and write to journal. Keep the tone reflective but actionable — this is for you to understand where you are and where to focus.

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Be honest about stale projects — don't hide inactivity
- Priorities should balance urgent delivery with growth goals
- If nothing happened on a project, say so in one line, don't elaborate
- Flag any inbox items that have been unprocessed for more than 7 days

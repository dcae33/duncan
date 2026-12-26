---
name: catchup
description: Use to get caught up on a project not touched recently
argument-hint: <project> [timeframe]
model-tier: light
classification: recall
classification-reason: Reads meta.yaml, milestone state, summary.md and the memory index and reports what it found.
---

# Context Catch-Up

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

`$ARGUMENTS` must include a project name. Optionally a timeframe (e.g., `2 weeks`, `month`, `since march`). If no timeframe, the assistant determines it from the last activity date.

Examples:
- `/catchup my-app` — catch up on `my-app` since last activity
- `/catchup api-service 2 weeks` — `api-service` activity in the last 2 weeks
- `/catchup web-frontend since february` — everything since February

## Process

### 0. Resume First

If the project has an active milestone (`state/meta.yaml > activeMilestones`) with a working-notes file (`state/notes/{milestone}.md`), run `resume` on it before anything else:

```bash
node mcp-server/dist/cli.js resume '{"project":"{project}","milestone":"{milestone}"}'
```

Report its `nextAction` (and the task in progress, if any) first, then read the notes file it names. When `notesBehind` is true, say the agent-written part of the notes may be behind the state. Then continue with the steps below.

**In a project with a page of now** (`now.md` in its folder), read `now.md` and `todos.md` first: they say what is true and what is open. Ask for the past with `node mcp-server/dist/cli.js find '{"question":"...","project":"{project}"}'` rather than reading `summary.md` or the files in `history/` whole. In a project without `now.md`, read as the steps below say.

### 1. Determine Timeframe

If no timeframe given, infer the last activity date from git and `summary.md` (file-based state has no per-task timestamps): the last commit date in `codebases/{project}` and the most recent dated entry in `workspaces/{ws}/projects/{project}/summary.md` (`{ws}` is the project's workspace: `node mcp-server/dist/cli.js where '{"project":"{project}"}'`, or the glob `workspaces/*/projects/{project}/`). Use the earlier-but-most-relevant of those as the start; if neither exists, fall back to `state/meta.yaml > lastUpdated`.

### 2. Gather Context

**Project overview** — read `workspaces/{ws}/projects/{project}/project.md` for vision/stack context.

**Milestones completed since last touch** — read `workspaces/{ws}/projects/{project}/summary.md` for dated completion entries on or after `{since}` (the `complete` command stamps milestone, plan, and date here).

**Current state** — active milestones and their progress, per the **Active milestones** and **Task-status tally** patterns in `domains/it/reading-project-state.md`: `meta.yaml > activeMilestones`, then tally each milestone YAML's task `status`. The milestone YAML also gives each task's `status`/`assignee` (no timestamps — use git + summary.md for dated activity).

**Git activity**:
```bash
git -C codebases/{project}/*/ log --all --author="$(git config user.name)" --since="{since}" --oneline 2>/dev/null
```

**Recent summary entries** — read `workspaces/{ws}/projects/{project}/summary.md` for narrative on completed milestones.

**Decisions** — check `workspaces/{ws}/decisions/` (the project's workspace) for entries tagged to this project.

**Todos** — read `workspaces/{ws}/projects/{project}/todos.md` for current backlog.

**Watching** — if `workspaces/{ws}/projects/{project}/watching.md` exists, read it. Items assigned to teammates often explain *why* you stepped away (waiting on their work) or what's about to land on your plate. Surface any watch items whose owner activity or milestone progress suggests they may have moved since last noted.

### 3. Synthesize

Output a conversational catch-up, structured as:

```
## {Project} — Catch-Up (since {date})

### What Happened
Narrative of what was built/completed, organized chronologically.
Focus on outcomes, not task IDs. Reference key technical decisions.

### Where Things Stand Now
- Active milestones and their progress
- What's in-progress right now
- What's blocked or stale

### Open Items
- Unresolved decisions
- Backlog priorities
- Anything that needs your attention

### Key Decisions Made
- Decisions logged during this period and their rationale

### Suggested Next Steps
Based on current state, what should you focus on when you return to this project.
```

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- On a milestone with a notes file, `resume`'s next action comes before anything else in the report
- Write in a conversational tone — this is a colleague briefing you
- Focus on *why* things happened, not just *what* — read plans and summaries for context
- Don't list every task — synthesize into a narrative
- Highlight anything surprising or that changed direction from the original plan
- If other team members contributed (check assignee), mention their work
- If the project has had no activity in the timeframe, say so clearly and suggest whether that's a problem

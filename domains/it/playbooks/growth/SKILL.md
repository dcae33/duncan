---
name: growth
description: Use to review and update personal growth goals and skill progress
argument-hint: "[add|review|log] [details]"
classification: judgement
classification-reason: Weighs progress against stated goals and decides what the next one should be.
---

# Growth Tracking

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

`$ARGUMENTS` determines the action:
- **No args or `review`** — review current goals and progress
- **`add <goal description>`** — add a new growth goal
- **`log <what you did>`** — log progress toward a goal

Examples:
- `/growth` — review all goals
- `/growth add "Get comfortable presenting architecture decisions to non-technical stakeholders"`
- `/growth log "Presented our project at the team review — got good questions, need to work on simplifying the explanation"`

## Goals File

Goals live in `workspaces/{ws}/growth/goals.md`, one file per workspace. Create it if it doesn't exist. A new goal or progress entry goes to the workspace of the project it is about, else the default workspace (`node mcp-server/dist/cli.js workspaces '{}'` names it). A goal about a never-leaves workspace's projects is never written into a may-sync workspace.

Format:
```markdown
# Growth Goals

## Active

### {Goal Title}
**Added**: YYYY-MM-DD
**Category**: technical | communication | leadership | domain-knowledge
**Why**: Why this matters to you (linked to profile goals)
**Progress**:
- YYYY-MM-DD: what you did
- YYYY-MM-DD: what you did

### ...

## Completed

### {Goal Title}
**Added**: YYYY-MM-DD
**Completed**: YYYY-MM-DD
**Outcome**: What changed as a result
```

## Actions

### `review` (default)

1. Read `workspaces/{ws}/growth/goals.md` for every mounted workspace
2. Read the workspace profiles (`workspaces/{ws}/profile.md`) for context on long-term goals
3. Cross-reference with recent work:
   - Read recently completed milestones from each project's `summary.md` (and `git log` across `codebases/*`) — did any exercise relevant skills? In a project with `now.md`, older closings have left `summary.md`: search the month files `history/YYYY-MM.md` too for their `**Completed**` lines, so that none is missed.
   - Check `workspaces/{ws}/decisions/` — were decisions logged that relate to goals?
   - Check `workspaces/{ws}/journal/` — any mentions of skill practice?

4. Output:
```markdown
## Growth Review

### Active Goals ({count})

**{Goal}** — {category}
- Last progress: {date} — {what}
- Connection to recent work: {how recent project work relates}
- Suggested next step: {specific, actionable suggestion}

### Insights
- Skills you've been exercising without tracking: {inferred from work}
- Goals with no progress in 30+ days: {flag them}
- Suggested new goal based on your work pattern: {if applicable}
```

### `add`

1. Parse the goal description from arguments
2. Ask clarifying questions if needed:
   - What category? (technical, communication, leadership, domain-knowledge)
   - Why does this matter to you?
   - Any concrete milestone that would signal progress?
3. Append to `workspaces/{ws}/growth/goals.md` (the workspace chosen as above) under Active
4. Confirm what was added

### `log`

1. Parse the progress entry from arguments
2. Identify which goal it relates to (ask if ambiguous)
3. Append the log entry with today's date under the relevant goal's Progress section
4. Provide brief feedback:
   - Acknowledge the progress
   - Suggest how to build on it
   - Connect to upcoming opportunities (meetings, projects, etc.)

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Growth goals are personal — treat them with respect, not like project tasks
- Don't be preachy or generic. Be specific and practical.
- When suggesting next steps, connect them to real upcoming work or meetings
- If a goal has had no progress in 30+ days, gently flag it — but don't nag. Ask if it's still relevant.
- When inferring skills from work, look at what types of milestones were completed (architecture, frontend, DevOps, documentation, team coordination)
- Keep the tone encouraging but honest

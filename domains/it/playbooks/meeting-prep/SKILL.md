---
name: meeting-prep
description: Use before a meeting, for talking points and context
argument-hint: <project|topic> [meeting-type]
classification: recall
classification-reason: Gathers the project context and open questions a meeting will need and lays them out.
---

# Meeting Prep

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

`$ARGUMENTS` should include:
- **Project or topic**: a project name (e.g., `my-app`) or a topic/meeting description (e.g., `quarterly sync`, `architecture review`)
- **Meeting type** (optional): `technical`, `stakeholder`, `planning`, `demo`. Defaults to `technical`.

Examples:
- `/meeting-prep my-app` — prep for a technical meeting on `my-app`
- `/meeting-prep my-app stakeholder` — prep for a stakeholder meeting on `my-app`
- `/meeting-prep "quarterly review" planning` — cross-project quarterly planning

## Process

### 1. Load Context

**In a project with a page of now** (`now.md` in its folder), read `now.md` and `todos.md` for where it stands and what is open, and ask for the past with `node mcp-server/dist/cli.js find '{"question":"...","project":"{project}"}'` rather than reading `summary.md` or the files in `history/` whole. In a project without `now.md`, read as below.

**If project-scoped**:
- Read `workspaces/{ws}/projects/{project}/project.md` — vision, stack, team context (`{ws}` is the project's workspace: `node mcp-server/dist/cli.js where '{"project":"{project}"}'`)
- Read `workspaces/{ws}/projects/{project}/summary.md` — recent milestone outcomes

**Active milestones and progress** — per the **Active milestones** and **Task-status tally** patterns in `domains/it/reading-project-state.md`: `meta.yaml > activeMilestones`, then tally each milestone YAML's task `status` (done / in_progress / pending / blocked).

**Recent activity** (last 14 days) — per the **Dated activity** pattern: `git log` for `codebases/{project}` plus the most recent dated entries in `summary.md` (no per-task timestamps).

**Decisions** — check `workspaces/{ws}/decisions/` (the project's workspace) for entries related to this project.

**Todos/blockers** — read `workspaces/{ws}/projects/{project}/todos.md` for open items.

**Watching** — for `technical` and `planning` meetings, load `workspaces/{ws}/projects/{project}/watching.md` if it exists. It lists teammate-owned work the operator depends on; useful for raising dependency questions, dependency risks, or surfacing handoffs. Skip for `stakeholder` and `demo` meetings — the audience doesn't need team-internal tracking detail.

**If topic/cross-project**: gather the above across all relevant projects.

### 2. Generate Prep

Tailor the output to meeting type:

**`technical`**:
```markdown
## Meeting Prep — {Project} (Technical)

### Current State
- Active milestone: {name} — {done}/{total} tasks done
- In progress: what's being worked on
- Recently completed: key outcomes

### Talking Points
1. Progress update with specifics
2. Technical decisions made and rationale
3. Blockers or dependencies to raise

### Open Questions
- Things that need input or decisions from others

### Risks
- Anything that could derail progress
```

**`stakeholder`**:
```markdown
## Meeting Prep — {Project} (Stakeholder)

### Key Messages
- Outcome-focused progress (no technical jargon)
- Impact and value delivered

### Status Summary
- What shipped, who benefits
- What's coming next

### Questions to Expect
- Likely stakeholder concerns and prepared responses

### Asks
- Anything you need from them (decisions, resources, priorities)
```

**`planning`**:
```markdown
## Meeting Prep — {Project} (Planning)

### Where We Are
- Milestone progress across projects
- What's on track, what's behind

### Priorities to Propose
Based on project state, backlog, and profile goals:
1. ...
2. ...

### Decisions Needed
- Open questions that need resolution

### Resources
- Any capacity or tooling gaps
```

**`demo`**:
```markdown
## Meeting Prep — {Project} (Demo)

### What to Show
- Features completed, in order of impact
- Key technical highlights worth demonstrating

### Flow
1. Start with: ...
2. Then show: ...
3. End with: ...

### Anticipated Questions
- Likely questions and prepared answers

### What's Not Ready
- Things to avoid showing or caveats to mention upfront
```

### 3. Growth Coaching (if applicable)

Check `workspaces/{ws}/growth/goals.md` (the project's workspace). If any goals relate to meeting skills (presenting, stakeholder communication, architectural articulation), add a brief coaching note:
```
### Coaching Note
Based on your growth goal "{goal}":
- Suggestion for how to practice this skill in this meeting
```

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Be specific — use real data from the project, not generic advice
- For stakeholder meetings, translate all technical work into business language
- For demos, suggest a narrative flow, not just a feature list
- Keep talking points to 3-5 max — meetings lose focus with more
- Flag anything the operator should avoid bringing up (incomplete work, known bugs, sensitive decisions)

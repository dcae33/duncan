---
name: report
description: Use to write a project report for a given audience and period
argument-hint: <project|all> <timeframe> [audience] [mine]
classification: recall
classification-reason: Selects and formats state already recorded, for an audience and a timeframe.
---

# Report Generation

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

## Input

`$ARGUMENTS` should include:
- **Project**: a project name (e.g., `my-app`, `api-service`) or `all` for cross-project
- **Timeframe**: `week`, `month`, `quarter`, `YYYY-MM-DD..YYYY-MM-DD`, or a natural description like `last 2 weeks`, `march`, `q1`
- **Audience** (optional): `standup`, `team`, `quarterly`, `stakeholder`. Defaults to `team`.
- **`mine`** (optional): filter to only the operator's tasks (assignee from `profile.md`). Without this flag, all contributors are included.

Examples:
- `/report my-app quarter` — quarterly report for `my-app` (all contributors)
- `/report all last 2 weeks stakeholder` — cross-project stakeholder summary
- `/report api-service 2026-02-01..2026-02-28` — `api-service` February report
- `/report all quarter mine` — only my work across all projects this quarter

## Process

### 1. Resolve Timeframe

Convert the timeframe to start/end ISO dates. For relative terms:
- `week` → last 7 days
- `month` → last 30 days
- `quarter` → last 90 days
- `q1`, `q2`, etc. → calendar quarter boundaries
- Named months → that month's boundaries in 2026

### 2. Gather Data

**In a project with a page of now** (`now.md` in its folder), read `now.md` and `todos.md` for what is next, and ask for the past with `node mcp-server/dist/cli.js find '{"question":"...","project":"{project}"}'` rather than reading whole files. Older closings have left `summary.md`: search the month files `history/YYYY-MM.md` of the timeframe for their `**Completed**` lines, so that none is missed. In a project without `now.md`, read as below.

**Milestones completed in range** (file-based) — scan each in-scope project's `summary.md` for completion entries dated within `{start}`–`{end}` (the `complete` command stamps the date, milestone, and plan into `summary.md`). These dated entries are the source of "what milestones closed in this window."

**Task-level detail** — read the relevant `state/milestones/{milestone}.yaml` for the task list and `status`/`assignee` of a completed milestone. Note: file-based state has **no per-task timestamps**, so per-task "completed on date X" is not available — attribute dated work via the milestone's `summary.md` date and the git commits below.

When `mine` is specified, read the operator's email from the profile (`workspaces/{ws}/profile.md`) and keep only milestones/tasks whose `assignee` matches.

**Git activity across ALL codebases** (required — captures work that wasn't tracked as a milestone task):
```bash
for repo in codebases/*/*/ codebases/*/.git/..; do
  [ -d "$repo/.git" ] || continue
  echo "=== $repo ==="
  git -C "$repo" log --all --author="$(git config user.name)" --since="{start}" --until="{end}" --oneline
done
```

For each commit returned, classify it as one of:
- **Tied to a closed milestone** — already represented in the summary.md completions above; do not double-count
- **Tied to an active (open) milestone** — counts as in-progress work
- **Ad-hoc / no plan** — work the operator did that never went through the spec→plan cycle (hotfixes, small features, infra tweaks). These MUST appear in the report under an "Other work" subsection per project, otherwise the report under-represents what the operator actually did.

**Uncommitted working-tree changes modified during the window** (required — `git log` does NOT see uncommitted work, and the operator regularly leaves real work in the working tree). Filter strictly by file mtime: only include files whose mtime falls within `{start}..{end}`. This excludes stale uncommitted edits from before the window.

```bash
START_EPOCH=$(date -d "{start}" +%s)
END_EPOCH=$(date -d "{end} 23:59:59" +%s)
for repo in . codebases/*/*/ codebases/*/.git/..; do
  [ -d "$repo/.git" ] || continue
  changed=""
  while IFS= read -r line; do
    # status format: XY <path>  (X=index, Y=worktree); for renames take the new path
    path="${line:3}"
    case "$line" in
      R*|C*) path="${path#* -> }";;
    esac
    # Strip surrounding quotes that git uses for paths with spaces
    path="${path%\"}"; path="${path#\"}"
    full="$repo/$path"
    [ -e "$full" ] || continue   # skip deletions
    mtime=$(stat -c %Y "$full" 2>/dev/null) || continue
    if [ "$mtime" -ge "$START_EPOCH" ] && [ "$mtime" -le "$END_EPOCH" ]; then
      changed="${changed}${path}\n"
    fi
  done < <(git -C "$repo" status --porcelain)
  if [ -n "$changed" ]; then
    echo "=== $repo (uncommitted, mtime in window) ==="
    printf "%b" "$changed"
  fi
done
```

Treat each in-window uncommitted file as in-progress work for its project. Group files by feature area and surface under "In progress" — same codebase→project mapping rules as above (path-based, not branch-based). Files modified before `{start}` (stale dirt) MUST be excluded.

**Codebase → project mapping** (canonical rules; do not infer from branch names alone):

The default mapping is one codebase = one project (e.g. `codebases/{name}/*` → project `{name}`). Two cases need extra care:

1. **Shared codebases** that host more than one project. Some repos contain multiple loosely-coupled modules that have separate spec/milestone tracking under `workspaces/{ws}/projects/`. Attribute by the file paths actually touched in each commit, not by the codebase root or the branch name. Read the diff when in doubt: `git show --stat {sha}`. A branch named after one project can still carry changes for another.
2. **Shared-infrastructure repos** (e.g. an internal `shared-api`, `email-api`). Attribute commits to the project the change actually serves, again based on file paths or commit content.

If you maintain a project-specific override list, keep it under `workspaces/{ws}/projects/{project}/project.md` so the mapping lives next to the project context. Branch names are NOT authoritative.

**Project summaries** — read `workspaces/{ws}/projects/{name}/summary.md` for narrative context on completed milestones.

### 3. Generate Report

Format varies by audience:

**`standup`** — 3-5 bullets, technical, what shipped
```
- [project] Completed X: brief description
- [project] In progress: Y
```

**`team`** — project-scoped, what shipped + what's next + decisions made
```markdown
## {Project} — {Timeframe}

### Completed
- Milestone: description, key outcomes

### In Progress
- What's being worked on (open milestones, dirty branches with intent)

### Other work (ad-hoc, no plan)
- One-off commits, hotfixes, small features, infra tweaks not tied to a milestone.
- Cite commit hash and 1-line description so the lead can drill in if needed.
- Omit this section ONLY if there is genuinely no ad-hoc activity for the project in the window.

### Key Decisions
- Decision: rationale

### Next
- What's planned
```

**`quarterly`** — impact-focused, metrics where possible, strategic framing
```markdown
## {Project} — Q{N} 2026

### Highlights
- X milestones completed, Y tasks delivered
- Key achievement with impact

### Detailed Progress
- Milestone-by-milestone narrative

### Challenges & Decisions
- What was hard, what was decided

### Next Quarter
- What's planned, what's at risk
```

**`stakeholder`** — non-technical, outcomes over implementation
```markdown
## {Project} Update — {Timeframe}

### What Was Delivered
- Outcome-focused descriptions (no technical details)

### Impact
- Who benefits, what changed

### Next Steps
- What's coming, any blockers needing attention
```

### 4. Output

Display the report in the terminal. If the user wants it saved, write to `workspaces/{ws}/reports/report-{project}-{date}.md` (the project's workspace; a report that covers several workspaces goes to the default workspace).

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Read relevant project summaries for narrative context — don't just list task IDs
- For stakeholder reports, translate technical work into business outcomes
- If a milestone has a plan file, read it for context on what was actually built
- Group by milestone, not by individual tasks (unless standup format)
- Include other team members' contributions if they appear in the data (check assignee field)

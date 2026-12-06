# Reading Project State (file-based)

Canonical reference for any skill that reads project / milestone / task state. State is **file-based YAML** (no database, post-v0.5.2). Skills should point here rather than re-embedding these patterns — when the state model changes, this is the one file to update.

> **Key caveat:** file-based state has **no per-task timestamps** — there is no `updated_at`, `completed_at`, or `created_at`. Dated activity comes from **git** (`git log` across `codebases/*`) and the **dated completion entries in `summary.md`** (stamped by the `complete` command). Never rely on per-task timestamps.

## Where state lives

Projects live in workspaces: `workspaces/{ws}/projects/{name}/`. A project name is unique across the mounted workspaces, so `{ws}` is found from the name (`node mcp-server/dist/cli.js where '{"project":"{name}"}'`, or the glob `workspaces/*/projects/{name}/`). The mounted workspaces, with their boundary and project counts, come from `node mcp-server/dist/cli.js workspaces '{}'`. A skill or report that covers "all projects" covers every mounted workspace, and with more than one workspace it groups its output by workspace.

| Data | Source |
|---|---|
| Workspace list | `node mcp-server/dist/cli.js workspaces '{}'` |
| Project list | `ls workspaces/*/projects/` (one folder per workspace; the workspaces command gives each count) |
| Project context (vision, stack, conventions) | `workspaces/{ws}/projects/{name}/project.md` |
| Active milestones + project last-touched date | `workspaces/{ws}/projects/{name}/state/meta.yaml` → `activeMilestones`, `lastUpdated` |
| Per-milestone task state | `workspaces/{ws}/projects/{name}/state/milestones/{milestone}.yaml` → `{ milestone, plan, tasks: { <id>: { status, assignee, blocker? } } }` |
| Dated milestone history | `workspaces/{ws}/projects/{name}/summary.md` (the `complete` command appends dated entries) |
| Backlog | `workspaces/{ws}/projects/{name}/todos.md` |
| Profile, tasks, growth goals (personal files) | `workspaces/{ws}/profile.md`, `workspaces/{ws}/tasks.md`, `workspaces/{ws}/growth/goals.md`: read them per workspace |
| Memory, decisions, inbox, journal, reports (personal folders) | `workspaces/{ws}/{memory,decisions,inbox,journal,reports}/`: read them per workspace |

Task `status` values: `pending`, `in_progress`, `blocked`, `done`.

Operational data (the activity log, metrics, the graph index) is not in a workspace. It stays under `assistant/` and is read through its commands.

A workspace marked `never-leaves` keeps what it holds on this machine. When a report or journal entry is written for a `may-sync` workspace, it names no project of a `never-leaves` workspace and quotes nothing from one.

## Patterns

**Active milestones (one project):** read `state/meta.yaml > activeMilestones`.

**Every project in every workspace:**
```bash
for dir in workspaces/*/projects/*/; do echo "$dir"; done
```
The workspace is the second path segment. Each project's `state/meta.yaml` and `summary.md` are read from its own folder.

**Task-status tally for a milestone:**
```bash
grep -oE "status: \w+" workspaces/{ws}/projects/{project}/state/milestones/{milestone}.yaml | sort | uniq -c
```

**In-progress / blocked tasks across a project:**
```bash
grep -rEn "status: (in_progress|blocked)|blocker:" workspaces/{ws}/projects/{project}/state/milestones/ 2>/dev/null
```

**Dated activity in a window** (use git + summary.md — no per-task timestamps):
```bash
for dir in codebases/*/; do
  name=$(basename "$dir")
  log=$(git -C "$dir" log --all --author="$(git config user.name)" --since="{start}" --until="{end}" --oneline 2>/dev/null)
  [ -n "$log" ] && { echo "=== $name ==="; echo "$log"; }
done
```
plus the dated completion entries in each project's `summary.md` within the window.

**Completed milestones in a date range:** scan each project's `summary.md` for completion entries dated within the range (cross-check with milestone YAMLs whose tasks are all `done`).

**Staleness / priority signal** (surfaces neglected projects): per project, `staleness = days since state/meta.yaml > lastUpdated` (and/or the last commit date in its codebase), combined with the count of `blocked` tasks across its milestone YAMLs. Rank most-neglected first. Read-only — adds no tracking fields. (This is the signal `/digest` computes.)

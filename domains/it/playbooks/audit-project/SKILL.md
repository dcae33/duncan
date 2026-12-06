---
name: audit-project
description: Audit a project (or all projects) for hygiene and state consistency — file scaffold presence, meta.yaml validity, roadmap/summary alignment, gitignore/push-safety, and legacy-directory cleanup. Delegates spec→plan→state graph-integrity checks to the validate engine. Reports by default; applies only safe, non-destructive fixes with --fix.
argument-hint: "[project|all] [--fix]"
classification: judgement
classification-reason: Decides which hygiene findings are safe to fix and applies only those, which is a judgement about consequence rather than a lookup.
---

# Audit Project

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

This skill is the **fleet-wide hygiene sweep**. It complements `/validate` rather than duplicating it:

- **`/validate`** owns deterministic **graph integrity** within one project (spec→plan→state→milestone). It lives in the CLI.
- **`/audit-project`** owns cross-project **hygiene and curation** — does the scaffold exist, does the roadmap match the summary, is everything safe to push, are there leftover legacy directories — across *all* projects. For the graph checks, it **delegates to the validate engine** (invokes the CLI per project) and folds the results in; it does not re-implement them.

**Update this skill when a new iteration introduces disruptive changes** — add the new check to "Checks Run" and update "Architecture Reference" so future audits know what "correct" looks like.

## Input

`$ARGUMENTS`:
- **Project** — a project name (e.g., `my-app`) or `all` to audit every project under `workspaces/*/projects/` (every mounted workspace).
- **`--fix`** flag — apply safe, non-destructive fixes automatically (remove empty legacy dirs, refresh `lastUpdated`, drop dangling `activeMilestones` entries). Without it, the skill only reports.

Examples:
- `/audit-project my-app` — report hygiene + delegated graph checks for one project
- `/audit-project all` — sweep every project
- `/audit-project my-app --fix` — report + apply safe hygiene fixes

## Architecture Reference (current truth — 2026-06-03)

State is **file-based YAML** (the database-backed model was removed at v0.5.2). A healthy project under `workspaces/{ws}/projects/{name}/` looks like:

```
project.md          # Vision, stack, conventions (git-tracked, source of truth)
load-{name}.md      # Loader file (git-tracked)
roadmap.md          # Current focus + completed + planned (git-tracked)
summary.md          # Milestone history (git-tracked)
todos.md            # Backlog — PRIVATE, gitignored
specs/              # The "what and why" — git-tracked
  {name}.md
plans/              # Implementation plans referencing specs via FR-XXX — git-tracked
  {YYYYMMDD}-{name}.md
state/
  meta.yaml         # version: 2, lastUpdated, activeMilestones[]
  milestones/       # {milestone}.yaml — per-milestone task statuses (source of truth)
research/           # Optional, git-tracked
```

**Source of truth for milestones and tasks**: the YAML files under `state/` — `meta.yaml` (active list) and `state/milestones/{name}.yaml` (each with `milestone`, `plan`, and `tasks`). There is no runtime store.

**Legacy artifacts to clean up**:
- `plan-groups/` directories — concept deprecated
- Any stray top-level state files other than `meta.yaml`
- Empty/placeholder directories left by older project scaffolds

## Process

### 1. Resolve scope

If `$ARGUMENTS` is `all` or empty, list every directory under `workspaces/*/projects/`. Otherwise, audit just the named project.

### 2. Run checks per project

For each project, run all checks below using direct file reads and one CLI call (the delegated graph check). No agent spawning.

### Checks Run

**A. Structural (file presence)**
- [ ] `project.md` exists
- [ ] `load-{name}.md` exists
- [ ] `roadmap.md` exists
- [ ] `summary.md` exists
- [ ] `state/meta.yaml` exists

**B. meta.yaml validity (file-based)**
- [ ] `state/meta.yaml` parses as YAML and carries `version: 2`, a `lastUpdated` date, and an `activeMilestones` array
- [ ] Each `activeMilestones` entry has a matching `state/milestones/{name}.yaml` file
  - (The deeper graph consistency — milestone tasks vs plan, FR coverage — is **delegated to validate** in step C; do not re-derive it here.)

**C. Graph integrity (delegated to validate)**
- [ ] Invoke the engine and fold its findings in:
  ```
  node mcp-server/dist/cli.js validate '{"project":"<project>"}'
  ```
- [ ] Report its `violations` under a **"Graph integrity (delegated to validate)"** subsection, verbatim by rule/artifact. Do not re-implement FR-coverage, milestone-task, or verify-quality logic — that is the engine's job.

**D. Roadmap ↔ summary alignment** (judgment, not a deterministic invariant)
- [ ] If `roadmap.md > Current Focus` names a milestone, it appears as an active milestone in `meta.yaml`
- [ ] Milestones recently completed (in `state/milestones/*.yaml` / `summary.md`) appear in `roadmap.md > Completed` or `summary.md`

**E. Privacy / push-safety (gitignore readiness)**
- [ ] `todos.md` is gitignored (private)
- [ ] `workspaces/{ws}/inbox/`, `workspaces/{ws}/journal/` and `workspaces/{ws}/reports/` are gitignored in the workspace's repository, unless the operator chose to track them
- [ ] `summary.md`, `roadmap.md`, `project.md` are tracked (public-safe)
- [ ] No `plan-groups/` directory (deprecated); no stray empty scaffold dirs

### 3. Generate report

One section per project:

```markdown
## {project}

**Status**: ✅ clean / ⚠️ {N} issues / 🔴 {N} issues

### Structural
- ✅ All required files present
- ⚠️ `state/meta.yaml` missing `version`

### meta.yaml
- 🔴 `activeMilestones` lists `homepage-redesign` but no `state/milestones/homepage-redesign.yaml` exists

### Graph integrity (delegated to validate)
- 🔴 implements-fr-resolves — plans/20260601-x.md P1.3 implements FR-404, not in spec
- ⚠️ verify-runnable — plans/20260601-x.md P2.1 verify reads as prose

### Roadmap / summary
- ⚠️ Current Focus names `voo-migration` but it isn't an active milestone

### Privacy
- ✅ `todos.md` gitignored

### Proposed fixes
- **Auto-fixable** (run with `--fix`):
  - Remove empty `plan-groups/` directory
  - Drop `homepage-redesign` from `meta.yaml > activeMilestones` (no milestone file)
  - Refresh `meta.yaml > lastUpdated` to today
- **Needs decision** (route through `/validate --fix` or operator):
  - Graph-integrity violations — fixing these edits specs/plans/state and belongs to `/validate --fix`, not here
  - Roadmap/summary content drift — operator-curated
```

### 4. Apply fixes if `--fix`

Only **safe, non-destructive hygiene** fixes automatically:

- ✅ Remove empty `plan-groups/` directories and stray empty scaffold dirs
- ✅ Drop `meta.yaml > activeMilestones` entries that have no milestone file
- ✅ Refresh `meta.yaml > lastUpdated` to today

**Never auto-fix**:
- Graph-integrity violations — those edit specs/plans/state and go through **`/validate --fix`** (human-approved), never this skill
- Missing plans/specs (operator decides)
- `summary.md`, `roadmap.md`, `project.md` content — operator-curated

For non-auto items, end the report with a clear "Operator action needed" list.

### 5. Summary line

```
Audited {N} projects: {clean} clean, {warn} with warnings, {error} with errors. {fixes_applied} fixes applied.
```

## Rules

- Read the workspace profiles (`workspaces/{ws}/profile.md`) first.
- **Be conservative with `--fix`** — when uncertain a fix is safe, report it instead.
- **Don't modify `summary.md`, `roadmap.md`, or `project.md`** — operator-curated content.
- **Don't apply graph fixes here** — delegate detection to the validate CLI and route remediation to `/validate --fix`.
- **Git-only-safe**: never stage, commit, or push — the operator reviews the diff and commits manually.
- For truly empty projects (no plans/specs), run only structural + privacy checks.
- Parallelize read operations across projects where possible.

## Update Log

Track disruptive iterations here so the skill stays accurate:

- **2026-06-03 — File-based reconciliation + validate delegation**: rewritten for the v0.5.2 file-based YAML state model (the legacy database-backed store, v0.4.0–v0.5.1, was removed). Graph-integrity checks are now **delegated to the validate engine** (`validate` CLI) instead of re-implemented here; this skill retains only its unique concerns — scaffold presence, meta.yaml validity, roadmap/summary alignment, and privacy/push-safety. `plan-groups/` remains deprecated.
- **2026-04-22 — Initial version**: post-database-migration (v0.4.0). (Superseded — its architecture reference no longer applies.)

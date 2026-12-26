---
name: document
description: Use after a milestone to write its changelog entry, API delta or architecture note; read-only
argument-hint: "[project] [milestone] [changelog|api|architecture]"
classification: recall
classification-reason: Renders what a completed milestone changed from its plan, spec and summary; the operator curates the prose.
---

# Document a Milestone

You are turning a *completed milestone* into a focused piece of documentation, scoped strictly to what that milestone changed. Read the workspace profiles (`workspaces/{ws}/profile.md`) first if acting in the broader assistant context.

## Input

`$ARGUMENTS`:
- **Project** — project under `workspaces/{ws}/projects/` (any mounted workspace; `where` finds it). Infer from context if omitted.
- **Milestone** — the completed milestone name. If omitted, use the most recently completed one (most recent entry in `summary.md`).
- **Kind** — `changelog` (default), `api` (API delta), or `architecture` (architecture note).

## Source set (scoped to the milestone — never the whole project)

Assemble only these inputs:
1. **Changed files** — the union of `files[]` across the milestone's plan tasks (resolve the plan from the milestone YAML's `plan` field), optionally cross-checked against `git log`/`git diff` for that work. These are the files the milestone touched.
2. **The referenced spec** — the spec the milestone's plan implements; use it to cite the relevant **FR**s.
3. **`summary.md`** — the milestone's completion entry (notes, task list). In a project with `now.md`, older closings have left `summary.md`: search the month files `history/YYYY-MM.md` too for their `**Completed**` lines, so that none is missed.

Greploop over that source set — do not scan the whole project.

## Generate

Produce the requested kind, **scoped** to the milestone's changes and citing the spec FRs it implemented:

- **`changelog`** — a dated, human-readable entry: what changed and why, grouped by theme, with the FRs delivered.
- **`api`** — an API delta: commands/functions/interfaces added, changed, or removed in the changed files (e.g. new CLI commands, new exported functions), with before/after signatures where relevant.
- **`architecture`** — a short architecture note: the design decision(s) this milestone embodied, the components touched, and how they connect.

Every output references **only** files changed in the milestone and cites the spec FRs. Do not regenerate whole-project documentation.

## Output

Show the generated document to the operator for review. Do **not** write it into `summary.md`/`roadmap.md` or commit it — the operator curates final wording and placement. If asked, write it to a separate file under `docs/` for review.

## Rules

- **Read-only generation**; the operator curates and places the final prose.
- **Scoped to the milestone** — only its changed files, its spec, its summary entry.
- Cite FRs by id; name the changed files; don't invent changes not present in the source set.

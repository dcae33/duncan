# Execute Plan

**Purpose**: Work through a plan's YAML tasks with state tracking, claiming, pause/resume, and milestone completion.

---

## Entry: Load Context

Load once at session start:
- `domains/it/conventions.md` (shared coding standards)
- `workspaces/{ws}/projects/{project}/project.md` (vision, stack, conventions)
- `workspaces/{ws}/projects/{project}/state/meta.yaml` (active milestones)
- Relevant milestone YAML file(s) from `state/milestones/`
- Plan file(s) referenced by active milestones

Determine session owner: `git config user.email`

---

## Entry: Identify Position

Read `state/meta.yaml` for active milestones.

- **Multiple active**: list milestones with status + active task, ask which to work on
- **One active**: proceed directly
- **Resuming (paused)**: show last activity + active task + remaining count, confirm, add `resumed` timeLog event, set `status: in_progress`
- **None active**: direct to `start-milestone.md` or `create-plan.md`
- **Missing plan file**: warn, ask to verify plan reference

---

## Task Execution Loop

For each YAML task in the plan:

### 1. Claim Check

Before executing, check the task's `assignee` field in the plan file:
- **null or missing**: auto-claim — set `assignee` to current user email, update plan file
- **current user**: proceed
- **someone else**: skip task, warn: "Task {id} assigned to {assignee}, skipping"

### 2. Check blockedBy

If any task IDs not in milestone's `completedTasks`, skip/wait.

### 3. Implement

Follow the task's `action` instructions.

### 4. Verify

Run `verify` command. If fails: debug, fix, re-verify. If unfixable: record blocker.

### 5. Update Milestone YAML

After each completed task:
1. Move task ID from `remainingTasks` to `completedTasks`
2. Set `activeTask` to next task
3. Update `latestChanges`
4. Update `meta.yaml` lastUpdated
5. Ask user for decisions to record

Check if this unblocks other milestones (scan for `blockedBy` references).

---

## Phase Transitions

After last task in a phase: summarize completed tasks, ask for phase-level decisions, note transition in latestChanges, move to next phase.

---

## Handling Issues

**Verification fails**: show command, expected, actual. Options: debug/fix, adjust verification, record blocker (`status: blocked`).

**Plan needs adjustment**: describe issue + suggested fix, ask to update plan file.

---

## Milestone Completion

When all tasks done: announce completion, load `complete-milestone.md` for full flow. Quick fallback: gather summary, update summary.md + roadmap.md, remove milestone YAML + meta.yaml entry, check unblocking, update project.md/todos.md.

---

## Agent Team Awareness

If running as a teammate: work only on your milestone file, respect permission mode, follow hard rules (never push, never commit to main, never DB ops without lead).

---

## Pause Handling

On pause request: add `paused` event to timeLog, set `status: paused`, update meta.yaml, confirm with session summary (completed tasks, active task, remaining count).

---

## Quality Checks

- [ ] Assignee checked/set before each task execution
- [ ] Project context loaded at start
- [ ] Milestone YAML reflects current position at all times
- [ ] Each task verified before moving on
- [ ] Decisions recorded when made
- [ ] Session can be resumed cleanly from state/

---

**Version**: 5.0
**Created**: 2026-01-25
**Updated**: 2026-03-24 — assignee claiming, token optimization

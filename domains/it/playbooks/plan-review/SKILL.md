---
name: plan-review
description: "Use before a drafted plan is worked on: finds weak proofs, gaps and conflicts; read-only"
argument-hint: "[project] [plan-file]"
classification: judgement
classification-reason: Judges whether a draft plan's proofs can fail and show what done means, and whether its actions are free of prescribed code.
---

# Plan Review

You are reviewing a **draft plan** before it's finalized — the last check before a plan becomes the contract an implementing agent works from. Read-only: you produce findings or a `ready` verdict and write nothing.

## Input

`$ARGUMENTS`:
- **Project** — project name under `workspaces/{ws}/projects/` (any mounted workspace; `where` finds it). Infer from context if omitted.
- **Plan file** — the plan filename in `plans/` (e.g. `20260601-validate-engine.md`). If omitted, use the most recently created plan in the project, or ask which.

The plan's referenced spec (its `## Spec` line) is part of the review context.

## Pipeline

Run these in order; collect findings.

### 0. Substrate grounding (read the code the plan describes)

Plans are drafted against the operator's and the agent's model of the codebase, not against the codebase. Claims drift. Before the CLI checks, verify the plan against what is actually there:

- **Declared files resolve.** Every path in each task's `files` either exists, or its parent directory does (a task creating a new file in an existing folder is fine; a task creating a file in a folder that does not exist is a missing task).
- **Claims about existing content hold.** Where an `action` asserts something about a file that already exists — 'the header says five stores', 'this constant is declared here', 'the module currently registers X' — open the file and confirm it. Quote the offending line in the finding when it does not.
- **Counts and ordinals match reality.** 'Add the sixth store', 'the third interceptor', 'extend the four existing cases' are checkable and are exactly the kind of claim that rots between drafting and execution.
- **Blast radius is declared.** When a task changes a shared type, signature or required field, grep for its consumers. Consumers that must change and are absent from any task's `files` are a finding: the implementing agent will have to edit them anyway, outside the plan's contract.

Report these as `substrate-drift` findings with the file and the specific claim. They are advisory rather than blocking — a plan can be right about intent and wrong about a line number — but an unflagged wrong claim costs the implementing agent a detour, and a missing consumer costs it an unplanned edit.

<!-- substrate-grounding step added 2026-08-05 (session-retrospective; evidence: shop auth-v1 plan 20260804-auth.md, tasks P1.1/P1.2/P2.1). Restored 2026-08-07 after the applied patch clobbered the playbook body. -->

### 1. Deterministic draft-quality checks (CLI)
Invoke the engine — don't eyeball these:
```
node mcp-server/dist/cli.js review-plan '{"project":"<project>","plan":"<plan-file>"}'
```
It returns `{ plan, findings: [{ rule, taskId?, message }], advisories, ready }`; only findings hold the plan back. When the plan gives a reason for its posture, shows a sign of what it touches, or stands at another level than standard, the answer also holds a `posture` entry: `level`, `from` (`plan`, `project` or `default`), `reason` when there is one, and `signs`, each a Contracts section or a task's file of a data shape or a risky boundary. The checks cover:
- **`verify-runnable`**: a task `verify`, or an invariant, cannot fail: it is prose, only prints, or swallows its failure (a pipe into a program that always ends well, an alternative that is always true). The finding gives the reason and how to write it so that it can fail.
- **`verify-unread`** and **`verify-looks-only`** (remarks): a part of the verify the reader could not read, so it was let through; and a task that changes program code whose verify only looks for a word or a file.
- **`describe-not-prescribe`** — a task `action` contains a fenced **code block** or language-specific syntax. Plans describe *intent* in prose; the implementing agent chooses the code. Flag and quote the offending task.
- **`done-when-unseen`**: in a plan whose Done When says how its entries are seen, an entry with neither a `command` nor a `look` (`open` and `see`), a command that cannot fail, or a look whose `see` is vague. A plan from before, with outcomes alone, is never held back by it.
- **`done-when-vague`** and **`ui-done-unrendered`** (advisories) — a Done When entry names nothing observable, or a `ui`/`explore` plan's Done When names nothing rendered.
- **`posture-unreasoned`** (a remark): the plan shows a sign and stands at standard or autopilot with no Posture reason line. It names the level, where it comes from and the signs.
- **`one-proof-two-tasks`** (a remark): two tasks in a row have the same verify and nothing else waits for the first, so they may be one task. It holds nothing back. The size of a task is no finding: a task is cut where a part is proven by itself and something builds on it, or where the operator decides in between, never by its count of files.

**Success criteria and Done When.** A new plan carries a Done When section whose entries meet the spec's success criteria (create-plan enforces presence and tracing). Check that the entries are what the operator will actually judge by; if the operator never said, propose a criterion and ask rather than accept the draft's guess.

**The proofs (judgment).** The CLI reads the shape of a proof; whether it proves the right thing is yours to read. For each task and each entry of Done When:
- Does this command show this outcome? A test file that exists before the work, or a word the work does not add, passes without it.
- What could be broken while it still passes? Name it as a finding when it is likely.
- Which work keeps behaviour? A refactor, a clean-up or the update of a package says `behaviour: keeps` (or `both` with new work), with its `aim` and `aimSeen`: a command that tells old from new, or `second reader`. A task that changes code and says nothing is new behaviour; where it mends a fault it says `behaviour: fix`, so that its verify is run on the code from before and has to fail there. Where it plainly keeps behaviour or mends a fault and does not say so, say so as a finding.
- Is each look something only the person can judge, with what to open and what to see there? A look that a command could prove is a finding.

### 2. Structural integrity (delegated to validate)
Don't re-derive graph integrity here — delegate it:
```
node mcp-server/dist/cli.js validate '{"project":"<project>"}'
```
Fold in any violations that name this plan — especially `implements-fr-resolves` (every task's `implements` resolves to a real FR in the referenced spec). This is the backward-coverage direction.

> Forward FR-**coverage** ("every spec FR is implemented") is **not** a per-plan check: a spec is routinely covered by several plans, so requiring one plan to cover all of its spec's FRs is a false positive. Coverage across all of a spec's plans is a project-level concern, not a draft review.

### 3. Posture (judgment)
Where the answer of `review-plan` holds a `posture` entry, read the reason against the signs. Say so, as a remark that holds nothing back, when the reason names none of the things the plan touches, or only says that standard is the usual choice. Where the answer holds `posture-unreasoned`, propose a level and a reason yourself, and mark them as your own, not the author's. A plan with no `posture` entry needs nothing here.

### 4. Consistency with past plans (judgment)
Compare the draft against existing plans in the project's `plans/` directory:
- Task-id scheme (`P{phase}.{task}`), owner roles, and file-path conventions match the project's norm.
- `verify` style is consistent with how sibling plans verify similar work.
Note deviations as findings; these are advisory.
- A task whose `verify` runs the whole suite is a finding unless it is the plan's last task: the whole suite runs once, in the last task, and every task before it names the tests that prove it. Where the project's test map runs the whole suite at night and at a release, no task runs it, the last neither: `review-plan` remarks it (`whole-suite-run`).

### 5. Verdict
- If there are no findings: report **`ready`**.
- Otherwise: list findings grouped by task, with the suggested fix for each, and end with the count. Do not write any changes — the operator edits the plan (or asks you to) and re-runs review.
- When the answer holds a `posture` entry, the question that puts the plan to the operator for his yes names, in this order: the posture and where it was declared; the author's reason in his words, or that there is none; what the plan touches, by its signs; and your recommendation, to keep the level or to take another, with one sentence of why. Where you recommend another level than the author, say both. You never change the plan and never set a posture: the operator's answer does, and the author then makes the plan again or the operator edits the line. A plan with no `posture` entry is put to him as before.

## Next step
A `ready` verdict makes the plan the contract an implementing agent works from. From here, execution runs through the CLI — there is no skill for the doing-the-work middle; that is the CLI's surface by design:
- `next-tasks` (command; the MCP tool `get_next_tasks` gives the same answer) — the next available task and any parallelism hints,
- `claim-task` → implement → `update-status` as you go,
- `complete` once the milestone's tasks are all done, then `/wrap-up` to capture the session.

If the verdict listed findings, the plan isn't ready: the operator edits it (or asks you to) and re-runs `/plan-review` until it's `ready` — only then begin execution.

## Rules

- **Read-only.** This skill never edits the plan, never stages or commits.
- Always drive the CLI for the deterministic checks; reserve your own judgment for consistency-with-past-plans.
- Plans **describe, never prescribe code** — enforce `describe-not-prescribe` strictly; a task action with a fenced code block or code syntax is a finding, even if everything else is clean.
- A remark (`one-proof-two-tasks`, `verify-unread`, `verify-looks-only`, `posture-unreasoned`) is shown and holds nothing back; the operator decides whether the plan changes.

---
name: validate
description: Detect cross-artifact drift in a project's spec→plan→state graph and optionally apply human-approved fixes. Wraps the deterministic `validate` CLI command — renders its violations as a readable report (detect mode, read-only), and on explicit request walks proposed fixes one violation at a time. Never writes without approval.
argument-hint: "[project] [--fix]"
classification: recall
classification-reason: Invokes the deterministic validate command and renders its findings; the engine decides, not the skill.
---

# Validate

You are checking a project's integrity graph for drift — the inconsistencies that appear *after* an artifact passed creation-time Zod validation and the world changed around it. The actual checking is done by a deterministic CLI command; your job is to invoke it, make the results legible, and (only when explicitly asked) drive remediation with the operator in the loop.

**The engine is the source of truth, not your own reading of the files.** Always run the CLI — never hand-scan specs/plans/state yourself. The CLI reads files in Node, outside the context window; that is the whole point (it keeps token cost flat regardless of project size).

## Input

`$ARGUMENTS`:
- **Project** — a project name under `workspaces/{ws}/projects/` (any mounted workspace). If omitted, infer the project from the current conversation/working context. If it's still ambiguous, run `ls workspaces/*/projects/` and ask which one — do not guess.
- **`--fix`** flag — enter fix mode (explicit-only, human-approved). Without it, this skill is **read-only detect**.

Examples:
- `/validate` — detect drift in the project in context
- `/validate duncan` — detect drift in a named project
- `/validate duncan --fix` — detect, then walk proposed fixes for approval

## Detect mode (default — read-only)

1. Resolve the project (see Input).
2. Invoke the engine:
   ```
   node mcp-server/dist/cli.js validate '{"project":"<project>"}'
   ```
3. Parse the JSON result: `{ project, violations: [{ rule, artifact, identifier, message }], exempted: [...], summary: { count, exempted } }`.
4. **Render the report**, grouped for scanning:
   - **Always state the withheld count**, in both the clean and the dirty case. `summary.exempted` is the number of findings suppressed as archived-plan history (see below). A clean report reads `✅ <project>: no drift — 0 violations (N withheld as archived history)`, never an unqualified all-clear. A count that fell because history was withheld is not work done, and a report that hides the distinction invites exactly that misreading.
   - If `count` is 0: print the clean result as above and stop.
   - Otherwise, **group violations by artifact** (then by rule within each artifact). Order groups by a rough **severity** so the worst surface first: load errors and missing spec/plan references (structural — break traceability) above verify-quality issues (quality — advisory). Each line carries the artifact reference, the rule, the offending `identifier`, and the message.
   - End with the total **count**, a one-line breakdown by rule, and the withheld count.
   - To inspect what was withheld, pass `includeArchived`: `node mcp-server/dist/cli.js validate '{"project":"<project>","includeArchived":true}'` returns the full unfiltered set. Mention this only when the withheld count is non-zero.

### Archived-plan exemption (why a count can be lower than the raw total)

Findings whose rule describes a plan's own prose are **withheld on plans whose work is done and recorded** — `verify-runnable`, the three `spec-drift-*` rules, and `plan-spec-ref-missing`. On a closed plan none of these can be resolved without rewriting the plan, which would falsify the record; left in, they re-fire on every run forever while the actionable set does not grow.

A plan counts as closed when a `history.yaml` entry with status `done` points at it, or when every milestone state file referencing it is ledgered and none is active. A ledger entry that is **not** done never closes its plan, an active milestone always returns a plan to live, and a plan nothing references stays live — unstarted work has actionable findings.

Rules **never** withheld, on any plan: `implements-fr-resolves` (a broken graph link), `milestone-task-in-plan`, `ledger-completeness`, `active-milestone-has-file`, `milestone-plan-ref-missing` and `load-error`. Those describe state that stays real and fixable after a milestone closes.

If a project shows a large withheld count and you suspect the work was never actually finished, that is a **ledger** problem, not an exemption problem: check `sync-history` rather than reaching for `includeArchived`.
5. **Offer fix mode, never apply it.** After a report with violations, you may surface a threshold prompt — e.g. *"7 violations found — want me to walk proposed fixes? (`/validate <project> --fix`)"*. This is an **offer only**. In detect mode you **never** write anything, and you **never** enter fix mode without the `--fix` flag or the operator's explicit confirmation of that prompt.

### Rule reference (what each violation means)

| Rule | Meaning |
|---|---|
| `implements-fr-resolves` | A task `implements` an FR not defined in the plan's referenced spec |
| `plan-spec-ref-missing` | A plan references a spec that doesn't exist (or has no parseable Spec line) |
| `active-milestone-has-file` | `meta.yaml` lists an active milestone with no `state/milestones/*.yaml` |
| `milestone-task-in-plan` | A milestone tracks a task id absent from its plan |
| `milestone-plan-ref-missing` | A milestone tracks tasks but references no/an unknown plan |
| `verify-runnable` | A task `verify` reads as prose, not a runnable command |
| `spec-drift-fr-added` | The spec gained an FR after the plan was authored (review whether the plan should cover it) |
| `spec-drift-fr-removed` | The spec dropped an FR the plan was authored against |
| `spec-drift-content` | The spec's wording/acceptance changed since authoring, though its FR set is unchanged (advisory) |
| `knowledge-frontmatter-invalid` | A knowledge page's frontmatter does not parse, lacks `topic` or `title`, or its topic is not the file name |
| `knowledge-section-missing` | A knowledge page lacks one of the five required sections |
| `knowledge-index-missing` | A project has knowledge pages but no `knowledge/INDEX.md` |
| `knowledge-index-entry-without-page` | The knowledge index lists a topic with no page |
| `knowledge-page-not-indexed` | A knowledge page is missing from the index |
| `knowledge-source-missing` | A page's source path is not in its repository's working tree (checked only when that tree is on the default branch) |
| `knowledge-repository-missing` | A page's source repository is not its own git repository under `codebases/` |
| `knowledge-stamp-invalid` | A page's verification stamp is missing, names an unlisted repository, or has a malformed date or commit |
| `load-error` | An artifact could not be read/parsed |

> Task IDs (`P{phase}.{task}`) are plan-scoped by design; there is intentionally **no** cross-plan duplicate-ID check — it would flag every healthy multi-plan project.

## Fix mode (`--fix` only — explicit, human-approved)

Reached **only** via `--fix` or an explicitly confirmed threshold prompt. Run detect first to get the current violations, then:

1. **Propose a fix per violation.** For each one, describe in prose the concrete change — which file, what edit, and why — without applying anything yet. Use the rule to shape the proposal:

   | Rule | Proposed fix (operator picks) |
   |---|---|
   | `implements-fr-resolves` | Correct the FR id on the task **or** add the FR to the spec **or** drop the stray `implements` entry |
   | `plan-spec-ref-missing` | Fix the plan's Spec reference **or** create the missing spec |
   | `active-milestone-has-file` | Remove the entry from `meta.yaml > activeMilestones` **or** create the milestone file |
   | `milestone-task-in-plan` | Remove the stray task from the milestone **or** add it to the plan |
   | `milestone-plan-ref-missing` | Set/correct the milestone's `plan` ref (resolvable from its name) **or** create the plan |
   | `verify-runnable` | Rewrite the prose verify as a runnable command (needs the operator's intent for *what* verifies it) |
   | `load-error` | **Not auto-fixable** — surface the file for manual repair |

   When a fix is ambiguous or needs human intent (e.g. `verify-runnable`, `load-error`), say so and present the options rather than guessing.

2. **Approve → apply → re-scan loop.** Present the proposed fixes for approval — the operator approves or skips each one. **Apply only the approved fixes.** Then re-run detect (`validate` again) to confirm the approved violations are resolved, and report anything still outstanding. Repeat only if the operator asks.

3. Never apply a fix the operator didn't approve. Never apply the whole set silently.

## In-task quality gate (advisory, pre-done)

Before a task is marked **done**, scan that task's files for the anti-patterns the project declares in its `project.md` Conventions section:
```
node mcp-server/dist/cli.js quality-gate '{"project":"<project>","files":["<task file>", ...]}'
```
- Pass exactly the task's `files[]` — the scan is **scoped to the task's files**, never a global project scan.
- It returns `{ scanned, findings: [{ file, line, token, description, excerpt }] }`, matching the declared anti-pattern tokens with file:line.
- This is **advisory**: it surfaces candidate anti-patterns for human judgement (e.g. a legitimate `console.log` in CLI output is fine). It does not block; the operator decides. Run it as a pre-done check, not as part of read-only detect.

## Triggers

- **Detect** is cheap and read-only and may run automatically — on session start, after `update-status`/`complete` (which already append a `detect` summary), and as a `create-plan` gate. This skill is the **interactive** entry point for detect.
- **Fix mode is never automatic.** No hook, no workflow step, and no other skill may enter `--fix`. Only an explicit human request does.

## Rules

- **Detect is read-only**; it writes nothing, ever.
- **Fix mode is explicit-only and human-approved** — propose, wait for approval per item, apply only what's approved, then re-scan.
- **No git operations.** This skill never stages, commits, merges, or pushes. After applying approved fixes, the operator reviews the diff and commits.
- Always drive the CLI engine; never substitute your own file scan for its result.
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first only if acting in the broader assistant context; for a pure `/validate` run it is not required.

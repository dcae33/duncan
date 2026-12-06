# MCP Server — Code Review & Test Plan

> **Heads up — historic snapshot.** This document was written when the MCP server registered ~14 tools. In current `main`, only `get_next_tasks` and `sync_conventions` are MCP-registered; the others moved to the CLI (`create-spec`, `create-plan`, `claim-task`, `update-status`, `complete`, `init`, `search`, `sync-conv`). The structural notes about `db/`, `validation/`, `tools/state.ts`, and the integration-test harness are still accurate. The tool inventory section is not — see [`../../mcp-server/TOOLS.md`](../../mcp-server/TOOLS.md) for the current surface.

---

## Test Plan

### Setup

```bash
cd mcp-server && npm install && npm run build
# Then start a new Claude Code session to reload the MCP server
```

---

### Discovery

| Test | Prompt | Expect |
|------|--------|--------|
| List all | "list projects" | 10 projects, all `hasCodebase: false`, my-app has empty milestones |
| Basic context | "get context for api-service" | project.md + meta only |
| Full context | "get context for my-app, include roadmap and specs" | All sections, missing optionals = null |
| Workflows | "list workflows" | 4 categories, all tools listed |
| Persona | "get persona architect" | Markdown content returned |
| Bad persona | "get persona nonexistent" | Error with available persona list |

### Creation

| Test | Prompt | Expect |
|------|--------|--------|
| Init project | "init project mcp-test, vision 'Test project', stack 'TypeScript'" | Full dir structure, Focus Areas has escalation line |
| Create spec | "create spec for mcp-test about auth" (go through Q&A) | File at `specs/auth.md`, sequential FR IDs |
| Bad FR IDs | During spec Q&A, use FR-001 then FR-003 | Validation error: non-sequential |
| Create plan | "create plan for mcp-test referencing auth spec" | Plan with date prefix, spec validated |
| Bad spec ref | Reference a spec that doesn't exist | NOT_FOUND error |

### Execution Hints

| Test | Prompt | Key checks |
|------|--------|------------|
| Next tasks | "get next tasks for duncan, milestone repo-restructure-privacy" | `hints.parallelGroups`, `hints.suggestedApproach`, `hints.taskCount` |
| Claim task | "claim P1.1 for duncan milestone repo-restructure-privacy" | `relatedTasks[].canRunInParallel`, `contextHints[]` |
| Double claim | Claim same task again with different assignee | STATE_CONFLICT with current assignee |

### Context Hints (requires my-app with Context Hints section)

| Test | Task files | Expected hint |
|------|-----------|---------------|
| Frontend certain | `my-app/src/projects/company/src/app/foo.ts` | `ui-library.md`, confidence: certain |
| Backend skip | `my-app-api/src/modules/auth/auth.service.ts` | Empty (skip rule) |
| Service likely | `my-app/src/projects/company/src/app/services/auth.service.ts` | `ui-library.md`, confidence: likely |
| Credentials certain | `my-app-api/src/modules/payments/charge.ts` | `resources/payments-data-model.md`, confidence: certain |

### State & Lifecycle

| Test | Prompt | Expect |
|------|--------|--------|
| Active milestones | "get active milestones for duncan" | List from meta.yaml |
| Update status | "update task P1.1 to done for duncan" | State file updated, meta.yaml lastUpdated changed |
| Complete milestone | Mark all tasks done, then complete | `conventionReviewNeeded`, `conventionTriggers[]`, summary.md updated |
| Sync conventions | "sync conventions for my-app" (if codebase cloned) | `currentConventions` + `codebaseFingerprint` |

### Legacy Gate

| Test | Prompt | Expect |
|------|--------|--------|
| YAML plan | "get next tasks for duncan, milestone mcp-workflow-engine" | Works (positive detection finds `- task: P1.1`) |
| No YAML markers | A plan file without `- task:` format | Flagged as legacy |

### Automated

```bash
cd mcp-server && npm test
# Expected: 46 passed
```

---

## Code Review

### File Map

```
src/
  index.ts .............. 39 lines ... Server entry, registers all 14 tools
  config.ts ............. 78 lines ... Auto-detects repo root, resolves paths

  tools/
    get-next-tasks.ts ... 339 lines .. Plan parser + available task filter + hints
    claim-task.ts ....... ~220 lines . Claim validation + relatedTasks + contextHints
    complete-milestone.ts 253 lines .. Completion validation + summary + convention triggers
    create-spec.ts ...... 178 lines .. Spec validation + template rendering
    create-plan.ts ...... ~200 lines . Plan validation + legacy gate + template rendering
    state.ts ............ 260 lines .. 3 tools: get milestones, get state, update status
    init-project.ts ..... ~193 lines . Project scaffolding + convention suggestions
    sync-conventions.ts . 177 lines .. Codebase fingerprinting for convention diff
    get-project-context.ts ~150 lines  Context loading with optional sections
    list-projects.ts .... ~100 lines . Directory scan + metadata
    list-workflows.ts ... ~50 lines .. Hardcoded tool catalog
    get-persona.ts ...... ~80 lines .. Persona file reader

  utils/
    task-hints.ts ....... 153 lines .. Pure functions: parallel groups, execution hints
    context-hints.ts .... 165 lines .. Pattern parsing + directory matching
    files.ts ............ 74 lines ... Atomic I/O, path resolution
    errors.ts ........... 65 lines ... ToolError class, error codes

  validation/
    schemas.ts .......... 221 lines .. Zod schemas: spec, plan, state
    legacy-gate.ts ...... 42 lines ... Positive format detection

  templates/
    spec.ts ............. 117 lines .. renderSpec() — deterministic markdown
    plan.ts ............. ~150 lines . renderPlan() — YAML task blocks
    project.ts .......... ~115 lines . renderProjectMd() + getProjectStructure()
```

---

### Findings by File

#### `get-next-tasks.ts` — Plan Parser

> The most complex and fragile piece of the server.

| Line | Issue | Severity | Fix |
|------|-------|----------|-----|
| 75 | Field regex `^\s{2}` requires exactly 2-space indent | Medium | Change to `^\s+` |
| 87 | Multiline content requires 4+ space indent | Medium | Match relative to field indent |
| 95 | Inline array `[P1.1, P1.2]` only — no multi-line arrays | Low | OK for our format |
| 116 | `assignee === "null"` string comparison for YAML null | Low | Works but fragile |
| 174 | Partial filename match in `findPlanFile` — "auth" matches "oauth-migration" | Medium | Prefer exact suffix match first |

**Broader concern**: This is a custom YAML-ish parser. The `yaml` package is already in our deps. We could use it for field parsing while keeping the markdown task-block detection custom.

---

#### `claim-task.ts`, `complete-milestone.ts`, `state.ts` — Duplication

> Three files define the same types and duplicate `findPlanFile`.

| What | Duplicated in |
|------|--------------|
| `MilestoneState` type | get-next-tasks, claim-task, complete-milestone, state |
| `TaskState` type | get-next-tasks, claim-task, complete-milestone, state |
| `MetaYaml` type | complete-milestone, state |
| `findPlanFile()` | get-next-tasks, claim-task, complete-milestone |

**Fix**: Extract to `src/utils/plan-utils.ts`. One definition, import everywhere.

---

#### `complete-milestone.ts` — Specific Issues

| Line | Issue | Severity | Fix |
|------|-------|----------|-----|
| 73-85 | `stat.birthtime` unreliable on Linux/WSL | High | Store `startedAt` in milestone YAML on first claim |
| 167-169 | `f.includes("package.json")` matches substrings | Low | Match on filename segment after last `/` |
| 210 | Appends without checking trailing newline | Low | Ensure `\n` before `---` separator |

---

#### `state.ts` — update_task_status

| Line | Issue | Severity | Fix |
|------|-------|----------|-----|
| 200-205 | No validation that taskId exists in plan | Low | Optional: warn if task not in plan |
| 213 | `lastUpdated` format inconsistent (date vs ISO datetime) | Low | Standardize to ISO date string |
| — | No concurrency protection on writes | Low (stdio) | Add file locking for future HTTP mode |

---

#### `task-hints.ts` — Minor

| Line | Issue | Severity | Fix |
|------|-------|----------|-----|
| 64 | `tasks.find()` scans full list per group | Low | Use Map for O(1) lookup |
| 88 | `_allTasks` param unused | Low | Remove until needed |

---

#### `validation/schemas.ts`

| Line | Issue | Severity | Fix |
|------|-------|----------|-----|
| 38-49 | Strict sequential FR IDs — gaps not allowed | Design | Intentional for traceability, but painful on edits |
| 63 | `parallel: z.boolean()` is required, no default | Low | Add `.default(false)` to reduce LLM friction |

---

#### Everything Else

| File | Status | Notes |
|------|--------|-------|
| `config.ts` | Clean | Silent JSON parse error in overrides — could log to stderr |
| `context-hints.ts` | Clean | Solid pattern matching, dedup logic correct |
| `legacy-gate.ts` | Clean | Positive detection approach is reliable |
| `errors.ts` | Clean | Well-structured, all errors have suggestions |
| `files.ts` | Clean | Atomic writes correct, `readYaml` trusts content (OK for internal files) |
| `templates/*.ts` | Clean | Deterministic, consistent pattern |

---

## Top Improvements

### Quick Wins (< 1 hour each)

| # | What | Impact |
|---|------|--------|
| 1 | Extract shared types + `findPlanFile` to `plan-utils.ts` | Eliminates 4-file duplication |
| 2 | Flexible indent in `parsePlanTasks` (`^\s+` not `^\s{2}`) | Prevents parsing failures |
| 3 | Remove unused `_allTasks` param from `computeHints` | Dead code cleanup |
| 4 | Add `.default(false)` to `parallel` in plan schema | Reduces LLM validation errors |
| 5 | Ensure trailing newline before appending to summary.md | Prevents formatting glitches |

### Worth Doing Soon

| # | What | Impact |
|---|------|--------|
| 6 | Store `startedAt` in milestone YAML on first claim | Reliable duration tracking (vs unreliable `birthtime`) |
| 7 | Convention trigger: match filename segment, not substring | Prevents false matches on paths containing config names |
| 8 | Standardize date format across all state files | Consistency for tooling and reports |

### Consider Later

| # | What | Impact |
|---|------|--------|
| 9 | Use `yaml` package in `parsePlanTasks` for field parsing | More robust but larger change |
| 10 | File locking for write operations | Required for HTTP transport mode |
| 11 | Validate taskId against plan in `update_task_status` | Catches typos but adds I/O per call |

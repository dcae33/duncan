# Duncan — Entry-Point Template

> Source-of-truth template for per-client entry-point files (`CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md`). Every client file should be a thin specialization of this — drop sections that don't apply to that client (e.g. drop "MCP Tools" for Copilot since it can't call them), keep wording aligned for everything else. Re-sync the per-client files when this changes.

---

# Duncan

Token-optimized context management with workflow CLI + MCP server. Project codebases live in `codebases/` (gitignored); project context in `workspaces/*/projects/`.

## Personal Assistant
`assistant/` is the operator's external brain (profile, decisions, growth, inbox, journal, reports). Empty in fresh clone. Layout: `assistant/README.md`.

## Workflow CLI (preferred — zero schema overhead)
```
node mcp-server/dist/cli.js <cmd> '<json>'
```
- `init` — name, vision, stack
- `create-spec` — project, name, objective, actors[], requirements[], constraints[], interfaces
- `create-plan` — project, name, specRef, overview, phases[]
- `claim-task` — project, milestone, taskId, assignee
- `update-status` — project, milestone, taskId, status
- `complete` — project, milestone, summaryNotes?
- `search` — query, project?
- `sync-conv` — project

Exit 0 = success (JSON stdout). Exit 1 = error (JSON stderr).

## MCP Tools (only where structured output earns its keep)
- `get_next_tasks` — available tasks + parallelism hints
- `sync_conventions` — codebase fingerprint vs stored conventions

Full reference: `mcp-server/TOOLS.md`. Fallback for non-MCP clients: `domains/it/prompts/archive/`.

## Direct File Reads
- Projects: `ls workspaces/*/projects/`
- Project context: `workspaces/{ws}/projects/{name}/project.md`
- State: `workspaces/{ws}/projects/{name}/state/{meta.yaml,milestones/}` (legacy; SQLite is source of truth)
- Personas: `domains/it/personas/{name}.md` (empty in fresh clone — see `domains/it/personas/README.md`)
- Roadmap/summary/todos/specs/plans: `workspaces/{ws}/projects/{name}/{...}`

Spec-first cycle: `create-spec` → `create-plan` → `get_next_tasks` (MCP) → `claim-task` → execute → `update-status` → `complete`.

## State Database
SQLite at `state/duncan.db` (gitignored, runtime). Auto-created; migrates pre-existing YAML state.

## Conventions
- Spec-first; every plan ties to a spec; every task implements an FR-XXX.
- Lists > prose; load incrementally; reference, don't repeat.
- YAML tasks: `task`, `name`, `files`, `owner`, `parallel`, `blockedBy`, `implements`, `action`, `verify`, `done`.

## Hard Rules
- **Git: no commits, no pushes, nothing destructive.** Agents may run anything that sets up or carries out the work: fetch, create branches and worktrees (from `origin/main` with `--no-track`), switch branches in their own worktree, stash, stage, apply patches. They never `commit`, `push`, `merge`, `rebase`, `reset`, `cherry-pick` or `revert`, never delete a branch, worktree, stash or tag, and never discard uncommitted work (`restore`, `clean`, `checkout -- <path>`, forced switches). Surface a suggested commit message; the user commits and pushes.
- Never push to `origin`. Never commit to `main`/`master`. Never create/drop/migrate databases without explicit approval.
- Parallel work in `codebases/{name}/.worktrees/teammate-N`. Port: `base + (worktree_index * 10)`.

## Agent Economy
Sub-agent spawns cost 15–30k tokens of overhead before any work. Default to direct tool calls (Read/Edit/Grep/Glob) and batch independent calls in one message. Spawn only when the task requires multi-step reasoning across many files that can't be a tool sequence. Brief minimally; have agents write results to files, not bring them back through return values.

## Permission Modes
| Mode | Edits | Creates | Local Commits | Push | DB Ops |
|---|---|---|---|---|---|
| Default | Yes | Yes | Branch | Never | Ask lead |
| Supervised | Ask | Ask | Branch | Never | Ask lead |
| Research | No | No | No | Never | No |

## Client-specific tail
Each per-client file ends with a short `## <Client>-specific` section noting client-only details (where to put custom agents, how to register MCP, what the client doesn't support). See the live files for current text.

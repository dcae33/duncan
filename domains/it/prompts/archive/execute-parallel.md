# Execute Parallel Prompt

**Purpose**: Lead agent orchestrates teammates for parallel milestone execution. Handles both ai-integrations work and project codebases with worktree isolation.

---

## Prerequisites

- Plan group or multiple plans with dependency graph
- `state/` directory initialized with milestones
- Agent teams enabled (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`)

---

## Key Concept: Monorepo Layout

**ai-integrations** is the monorepo root — context, state, and plans live here in `workspaces/*/projects/`.

**Codebases** are cloned into `codebases/{name}/` (gitignored) — where code changes happen.

Worktree isolation must happen inside each codebase directory. Claude Code's built-in `isolation: worktree` only isolates ai-integrations itself — useless when the real work is in a codebase.

---

## Step 1: Analyze Parallelism

Read `state/meta.yaml` and all milestone files. Read all referenced plans.

Identify:
- **Target repo(s)**: Read each project's `project.md` Location field to determine where code lives
- **Runnable now**: Milestones with no blockers
- **Parallel tasks**: Tasks with `parallel: true` within each plan
- **Critical path**: Longest chain of dependent tasks
- **Shared file conflicts**: Warn if parallel tasks touch same files

Present analysis:
> "Parallelism analysis:
> - Target repo: {path} (branch: {current branch})
> - {N} milestones can run now: {list}
> - {N} blocked: {list with blockers}
> - Critical path: {task chain}
> - Conflicts: {any shared file warnings}
>
> Ready to configure teammates?"

---

## Step 2: Configure Teammates

For each workstream, ask permission mode:

> "Permission mode for {milestone/workstream}?
> 1. **Default** — edit/create freely, local commits (recommended)
> 2. **Supervised** — ask before each edit
> 3. **Research** — read-only exploration"

Natural language triggers:
- Default: "go ahead", "just do it", "full access"
- Supervised: "needs review", "hand-hold", "step by step"
- Research: "just research", "explore only", "read-only"

---

## Step 3: Create Worktrees

**Before spawning teammates**, the lead creates worktrees in the target repo.

### For codebase work (most common):

```bash
# Determine codebase from project.md Location
CODEBASE="codebases/my-app/api"
BASE_BRANCH=$(cd "$CODEBASE" && git branch --show-current)

# Create one worktree per teammate
cd "$CODEBASE"
git worktree add .worktrees/teammate-1 -b parallel/teammate-1 "$BASE_BRANCH"
git worktree add .worktrees/teammate-2 -b parallel/teammate-2 "$BASE_BRANCH"
```

Each teammate gets:
- **Worktree path**: `codebases/{name}/.worktrees/teammate-{N}`
- **Branch**: `parallel/teammate-{N}` (from current branch)
- **Port**: base_port + (N × 10)

### For ai-integrations work only:

Use Claude Code's built-in `isolation: worktree` parameter — it handles worktree creation/cleanup automatically.

---

## Step 4: Spawn Teammates

For each teammate, launch an Agent with:

- **NO** `isolation: worktree` (we manage worktrees ourselves for codebases)
- **Context**: ai-integrations project.md + plan + milestone YAML paths
- **Working directory**: the worktree path in the codebase

Instructions template:

> You are a teammate working on milestone: {name}
>
> **Your working directory**: `codebases/{name}/.worktrees/teammate-{N}`
> ALL code changes go in this directory. Do NOT modify `codebases/{name}` directly.
>
> **Context (read from ai-integrations, do NOT modify)**:
> - {ai-integrations}/workspaces/{ws}/projects/{project}/project.md
> - {ai-integrations}/workspaces/{ws}/projects/{project}/plans/{plan}.md
>
> **State (update after each task)**:
> - {ai-integrations}/workspaces/{ws}/projects/{project}/state/milestones/{milestone}.yaml
>
> **Port**: {assigned_port}
>
> HARD RULES:
> - Never push to origin
> - Never commit to main/master
> - Never create/drop/migrate databases without asking lead
> - Use port {assigned_port} for any servers
> - Work ONLY in your worktree: `{worktree_path}`
> - Follow your permission mode: {mode}
> - cd to your worktree before running any project commands
>
> Execute tasks using the execute-plan.md task execution loop (YAML format).
> After each task: update your milestone YAML (completedTasks, remainingTasks, activeTask).
> Report completion via task list.
>
> If verification fails or you encounter blockers, follow execute-plan.md's
> "Handling Issues" section. Do NOT skip failed verifications.

Permission reference:

| Mode | Edits | Creates | Local Commits | Push | DB Ops |
|------|-------|---------|---------------|------|--------|
| Default | Yes | Yes | Yes (branch) | Never | Ask lead |
| Supervised | Ask | Ask | Yes (branch) | Never | Ask lead |
| Research | No | No | No | Never | No |

---

## Step 5: Monitor

While teammates are working:

1. **Check task list** for completions
2. **Handle unblocking**: When a milestone completes a phase that unblocks another:
   - Update the blocked milestone's status
   - Notify or spawn teammate for newly available work
3. **Relay messages**: Handle permission requests from supervised teammates
4. **Track progress**: Note completed tasks across all workstreams

---

## Step 5b: Handle Failures

When a teammate reports a failure or blocker:

1. **Verification failure**: Review the error. If it's a test/command issue, instruct the teammate to debug. If it's a dependency issue, check if another teammate needs to finish first.

2. **Teammate crash/stop**: Check task list for the last completed task. Resume by spawning a new teammate with the same context, pointing it to the same worktree path and milestone YAML (which shows progress via completedTasks/remainingTasks).

3. **Shared file conflict discovered mid-run**: Pause the conflicting teammates. Decide which one proceeds first, then the other resumes after merge. Update `parallel: false` in the plan for future reference.

4. **Permission escalation**: Supervised teammates will ask before edits. Default teammates will ask for DB operations. Respond promptly to avoid blocking the critical path.

> "Teammate {name} is blocked:
> - Issue: {description}
> - Options:
>   1. Debug and continue
>   2. Reassign to different teammate
>   3. Mark as blocker and proceed with other work"

---

## Step 6: Integration

When all teammates finish:

> "All teammates finished. Integration steps:"

### For codebase work:

```bash
cd "$CODEBASE"

# 1. Review each worktree branch
git diff "$BASE_BRANCH"...parallel/teammate-1
git diff "$BASE_BRANCH"...parallel/teammate-2

# 2. Merge into feature branch (create one if needed)
git checkout -b feature/parallel-integration "$BASE_BRANCH"
git merge parallel/teammate-1
git merge parallel/teammate-2  # resolve conflicts if any

# 3. Run tests
npm run test
npm run build

# 4. Clean up worktrees and branches
git worktree remove .worktrees/teammate-1
git worktree remove .worktrees/teammate-2
git branch -d parallel/teammate-1
git branch -d parallel/teammate-2
```

### For ai-integrations work:

Worktrees managed by Claude Code's `isolation: worktree` are cleaned up automatically. Copy results into main tree if needed.

### After merge:

- Update state/ — mark milestones complete or update progress
- Update summary.md with completed milestones
- Run complete-milestone.md if all tasks done

---

## Quality Gates

- [ ] All teammates worked in isolated worktrees (not the main checkout)
- [ ] No teammate pushed to origin
- [ ] No commits to main/master
- [ ] Port assignments don't conflict
- [ ] All milestone YAMLs updated in ai-integrations
- [ ] Integration tests pass after merge
- [ ] Worktrees cleaned up
- [ ] State/ directory consistent

---

**Version**: 2.0
**Created**: 2026-03-10
**Updated**: 2026-04-02 - Monorepo structure with codebases/ directory

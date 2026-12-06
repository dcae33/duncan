# Loading Strategies & Best Practices

Reference for context-loading patterns. Read [`../.ai/README.md`](../../.ai/README.md) (Tier 0) first; this is the deeper companion.

## Usage Patterns

### Pattern 1: Project work
```
Load project: workspaces/main/projects/my-app/load-my-app.md
[Work on feature / bug / refactor]
```

### Pattern 2: Specialized task with a persona
```
Load persona: domains/it/personas/architect.md
Load project: workspaces/main/projects/my-app/load-my-app.md
[Design new feature with architect lens]
```

### Pattern 3: Spec-first development (CLI workflow)
```
node mcp-server/dist/cli.js create-spec '{ "project": "my-app", "name": "auth-v1", ... }'
node mcp-server/dist/cli.js create-plan '{ "project": "my-app", "name": "auth-v1", "specRef": "auth-v1.md", ... }'

node mcp-server/dist/cli.js next-tasks '{ "project": "my-app", "milestone": "auth-v1" }'
# With the optional MCP server registered, ask instead: "Use get_next_tasks for project=my-app, milestone=auth-v1"
# Then for each task:
node mcp-server/dist/cli.js claim-task '{...}'
# work...
node mcp-server/dist/cli.js update-status '{... "status": "done"}'

# When the milestone is finished:
node mcp-server/dist/cli.js complete '{"project": "my-app", "milestone": "auth-v1"}'
```

### Pattern 4: Plan execution from a session
```
Load project: workspaces/main/projects/my-app/load-my-app.md
Load plan: workspaces/main/projects/my-app/plans/<dated-plan>.md
# Then drive task pickup with the next-tasks command (the MCP tool get_next_tasks
# gives the same answer) and the CLI claim-task / update-status commands.
```

### Pattern 5: Operator workflow via skills (Claude Code)
```
/catchup my-app           # what changed since I last touched this
/standup                  # 3-bullet did/doing/blocked
/digest                   # daily activity across all projects
/wrap-up                  # close current session: update DB, summary, decisions, growth
/inbox                    # process raw notes into routed actions
/report my-app Q1 standup # generate audience-shaped report
```

## General Guidelines

1. **Load context at session start** — load the project loader once, reference throughout.
2. **Load persona only when the lens changes** — architect for design, code-reviewer for review, etc.
3. **Prefer the CLI for state changes** — same Zod validation as MCP, no schema cost in the session.
4. **Treat MCP as an optional second surface** — the command line covers every step; once registered (see the setup guide), the server offers `next-tasks` (parallelism hints) and `sync-conv` (codebase fingerprint) as the tools `get_next_tasks` and `sync_conventions`.
5. **Do not auto-load `docs/`** — it's reference material for humans.
6. **Cross-reference, don't repeat** — "as defined in project context" is cheaper than re-stating.

## Tool-specific notes

### Claude Code
- Auto-loads `CLAUDE.md`. Skills under `.claude/skills/` register as slash commands.
- Explicit file references: "Read `domains/it/personas/architect.md`"
- Custom agents in `.claude/agents/` (personal by default — gitignored).

### Cursor
- Auto-loads `.cursorrules`.
- `@`-reference paths: `@workspaces/main/projects/my-app/load-my-app.md`.
- Configure MCP in `.cursor/mcp.json` (template in `mcp-server/configs/cursor.md`).

### GitHub Copilot
- Auto-loads `.github/copilot-instructions.md`.
- No MCP support. Use the CLI directly.

### Gemini
- Auto-loads `GEMINI.md`. Custom agents under `.gemini/agents/`.

## Best Practices

**Do**:
- Load only what's needed for the current task
- Reference loaded context instead of repeating it
- Use personas for specialized work
- Spec-first: define FRs before writing a plan
- Run plan creation through `create-plan` — never enter free-form plan mode

**Don't**:
- Load the entire repository at once
- Repeat information already in loaded context
- Auto-load `docs/`
- Mix multiple personas simultaneously (use sequentially)
- Create plans without a spec reference

## Adding resources

**New project**

```bash
node mcp-server/dist/cli.js init '{
  "name": "my-app",
  "vision": "...",
  "stack": "..."
}'
```

This scaffolds `workspaces/main/projects/my-app/`. Add `"hasCodebase": true` to also create the `codebases/my-app/` placeholder.

**New persona**

1. Read `domains/it/personas/README.md` for the canonical structure.
2. Create `domains/{domain}/personas/{name}.md` (~30–80 lines).
3. Reference it when starting a session that needs that lens.

**New domain**

1. Create `domains/{domain}/`.
2. Add `personas/`, `projects/`, optionally `prompts/archive/` for fallback prompts.
3. Reference it in `config.json` at the root, beside `instance.yaml` (`domain` field), if you want the workflow server to scan it. The file in `mcp-server/` only counts where the engine is the root.

## Token-efficiency tips

1. **Structured format** — lists and sections compress better than prose.
2. **Abbreviations** — consistent short forms (auth/authz, config, repo).
3. **No redundancy** — define once, reference elsewhere.
4. **Incremental loading** — base + specifics on demand.
5. **Clear sections** — helps the AI locate relevant material quickly.

## Fallback: when MCP is not available

If your client doesn't speak MCP and you don't want to use the CLI, the original workflow prompts live under `domains/it/prompts/archive/`:

- `execute-plan.md`, `execute-parallel.md` — driving plan execution by hand
- `review-pr.md`, `review-project.md` — review workflows
- `implement-feature.md`, `refactor-code.md`, `generate-tests.md` — task prompts
- `create-plan-group.md`, `create-research.md`, `update-roadmap.md` — workflow helpers
- `migrate-project.md`, `explain-code.md`, `generate-task-report.md` — utilities

The spec/plan/task lifecycle (`init`, `create-spec`, `create-plan`, `claim-task`, `update-status`, `complete`) lives only in the CLI — those prompts were retired when the engine moved to validated commands.

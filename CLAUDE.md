<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->

@AGENTS.md

## Claude Code specifics

- Skills: the workflow playbooks are exposed as slash-command skills under `.claude/skills/` (generated thin wrappers over `domains/it/playbooks/`). Invoke them by name (e.g. `/wrap-up`, `/plan-review`, `/catchup`); regenerate wrappers with `node mcp-server/dist/cli.js sync-wrappers`.
- Memory on session start: a SessionStart hook (`.claude/hooks/load-memory.sh`) injects the titles from each workspace's memory index. It surfaces the relevance-gated global core; project-scoped memories load on demand via `node mcp-server/dist/cli.js recall {project}`.
- Memory home: the memory override above holds against Claude Code's own memory store, so nothing goes to a `~/.claude/.../memory/` directory.
- Scratchpad: the scratch override above holds against Claude Code's own session scratchpad. The `scratchpad-guard` PreToolUse hook denies a Write, Edit or NotebookEdit into the scratchpad, or a shell command that names it, and gives the folder to use instead.

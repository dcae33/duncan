<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->

@AGENTS.md

@.ai/rules.md

## Claude Code specifics

- Skills: the workflow playbooks are exposed as slash-command skills under `.claude/skills/` (generated thin wrappers over `domains/it/playbooks/`). Invoke them by name (e.g. `/wrap-up`, `/plan-review`, `/catchup`); regenerate wrappers with `node mcp-server/dist/cli.js sync-wrappers`.
- Rules always present: the sheet `.ai/rules.md` is loaded with this file, whole, through its import line above. The start of a session gives the rules for the main session alone, which are not in the sheet, and speaks of the sheet only when something is wrong: a sheet behind the rules, a rule file that cannot be read, or rules that hold nothing here.
- Memory on session start: a SessionStart hook (`.claude/hooks/load-memory.sh`) injects the titles from each workspace's memory index. It surfaces the relevance-gated global core; project-scoped memories load on demand via `node mcp-server/dist/cli.js recall {project}`.
- Memory home: the memory override above holds against Claude Code's own memory store, so nothing goes to a `~/.claude/.../memory/` directory.
- Scratchpad: the scratch override above holds against Claude Code's own session scratchpad. The `scratchpad-guard` PreToolUse hook denies a Write, Edit or NotebookEdit into the scratchpad, or a shell command that names it, and gives the folder to use instead.

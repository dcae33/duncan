<!-- GENERATED — do not edit; source: domains/it/init-source.md. Regenerate via `node mcp-server/dist/cli.js gen-init-files`. -->

@AGENTS.md

@.ai/rules.md

## Claude Code specifics

- Skills are slash commands under `.claude/skills/` (generated thin wrappers over `domains/it/playbooks/`).
- The start of a session gives the rules for the main session alone, which are not in the sheet, and speaks of the sheet only when something is wrong.
- The overrides hold against Claude Code's own memory store (`~/.claude/`) and its session scratchpad.

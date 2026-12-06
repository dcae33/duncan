<!-- GENERATED — do not edit. Source of truth: the playbook it points to. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->

# audit-project

Audit a project (or all projects) for hygiene and state consistency — file scaffold presence, meta.yaml validity, roadmap/summary alignment, gitignore/push-safety, and legacy-directory cleanup. Delegates spec→plan→state graph-integrity checks to the validate engine. Reports by default; applies only safe, non-destructive fixes with --fix.

Read `domains/it/playbooks/audit-project/SKILL.md` and follow it as the instructions for this command. Treat `domains/it/playbooks/audit-project/` as the base directory. Any text after the command is the argument.

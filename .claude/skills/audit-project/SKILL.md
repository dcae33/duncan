---
name: audit-project
description: Audit a project (or all projects) for hygiene and state consistency
  — file scaffold presence, meta.yaml validity, roadmap/summary alignment,
  gitignore/push-safety, and legacy-directory cleanup. Delegates spec→plan→state
  graph-integrity checks to the validate engine. Reports by default; applies
  only safe, non-destructive fixes with --fix.
argument-hint: "[project|all] [--fix]"
source: domains/it/playbooks/audit-project/SKILL.md
---
<!-- GENERATED — do not edit. Source of truth: the playbook below. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->

This skill's instructions live in `domains/it/playbooks/audit-project/SKILL.md`. Read that file and follow it; treat `domains/it/playbooks/audit-project/` as the skill's base directory.

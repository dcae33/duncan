---
name: validate
description: Detect cross-artifact drift in a project's spec→plan→state graph
  and optionally apply human-approved fixes. Wraps the deterministic `validate`
  CLI command — renders its violations as a readable report (detect mode,
  read-only), and on explicit request walks proposed fixes one violation at a
  time. Never writes without approval.
argument-hint: "[project] [--fix]"
source: domains/it/playbooks/validate/SKILL.md
---
<!-- GENERATED — do not edit. Source of truth: the playbook below. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->

This skill's instructions live in `domains/it/playbooks/validate/SKILL.md`. Read that file and follow it; treat `domains/it/playbooks/validate/` as the skill's base directory.

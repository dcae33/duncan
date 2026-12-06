---
name: upgrade
description: Take a product release into this instance. Tells a root that
  carries the engine from an install by what is on disk. For the first, checks
  the working tree is clean, shows the fetch and merge commands for the product
  remote and waits, reports engine drift, runs upgrade as a dry run, walks the
  upgrade notes, applies the migrations on the operator's word and ends with the
  commit message to use. For an install, gets the new version into its own
  engine folder, checks that folder, runs the dry run with the new version's
  command, walks the notes, applies on the operator's word, checks again and
  asks for a new session. Never commits, merges, pushes or removes an engine
  folder.
argument-hint: "[product ref, default product/next]"
source: domains/it/playbooks/upgrade/SKILL.md
---
<!-- GENERATED — do not edit. Source of truth: the playbook below. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->

This skill's instructions live in `domains/it/playbooks/upgrade/SKILL.md`. Read that file and follow it; treat `domains/it/playbooks/upgrade/` as the skill's base directory.

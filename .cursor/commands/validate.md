<!-- GENERATED — do not edit. Source of truth: the playbook it points to. Regenerate via `node mcp-server/dist/cli.js sync-wrappers`. -->

# validate

Detect cross-artifact drift in a project's spec→plan→state graph and optionally apply human-approved fixes. Wraps the deterministic `validate` CLI command — renders its violations as a readable report (detect mode, read-only), and on explicit request walks proposed fixes one violation at a time. Never writes without approval.

Read `domains/it/playbooks/validate/SKILL.md` and follow it as the instructions for this command. Treat `domains/it/playbooks/validate/` as the base directory. Any text after the command is the argument.

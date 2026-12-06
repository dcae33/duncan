## AGENTS.md

This is the cross-tool / OpenAI-Codex neutral init file (the `AGENTS.md` standard). Any agent without a more specific init file should read this one.

**Universal skill invocation:** any workflow skill runs by reading its canonical playbook at `domains/it/playbooks/{name}/SKILL.md` and following it — the pointer path needs no custom-command support, so it works on every tool.

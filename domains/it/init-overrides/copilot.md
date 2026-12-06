## Copilot-specific

GitHub Copilot does not call MCP — the CLI is your primary surface. Where these instructions name an MCP tool such as `get_next_tasks`, use the command `next-tasks` (or read the plan file under `workspaces/{ws}/projects/{name}/plans/` and task status from `workspaces/{ws}/projects/{name}/state/milestones/{milestone}.yaml`; `workspaces/*/projects/{name}/` finds the project's workspace).

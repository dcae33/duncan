# Surfaces — running the workflow from your tool of choice

The host LLM is a **swappable loader** and the browser is a **swappable head**: every surface reaches the same file-canonical workflow. This guide maps each surface — terminal, IDEs, Claude Desktop, and the web companion — to the two core journeys, and tells you exactly how to run them there.

Reaching the workflow on any tool has three layers:

1. **Auto-load context.** Each tool reads a generated init file so it knows what the repo is and where things live — `AGENTS.md` (the neutral default), `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, or `.github/copilot-instructions.md`. All are generated from one neutral source (`domains/it/init-source.md`) by `gen-init-files`.
2. **Run the loop.** The spec → plan → execute → complete cycle runs through the **CLI** (`node mcp-server/dist/cli.js <cmd> '<json>'`), which every surface with a terminal can drive. The command line covers every step, `next-tasks` and `sync-conv` among them. The **MCP server** is an optional second surface that offers those two as the tools `get_next_tasks` and `sync_conventions` where the client speaks MCP, registered as the setup guide says.
3. **Invoke skills.** The session skills (`/plan-review`, `/wrap-up`, `/catchup`, …) are canonical playbooks at `domains/it/playbooks/{name}/SKILL.md`. Tools with custom-command support get **generated native commands**; every other tool uses the **universal pointer fallback** (below).

## The matrix

| Surface | Auto-loads | MCP tools | Skill commands | Setup template |
|---|---|---|---|---|
| **Terminal** (any shell) | `AGENTS.md` / your LLM's init file | — (CLI is direct) | pointer-invocation | — |
| **Claude Code** | `CLAUDE.md` | yes — `get_next_tasks`, `sync_conventions` | native `.claude/skills/*/SKILL.md` | `mcp-server/configs/claude-code.md` |
| **Cursor** | `.cursorrules` | yes — via `.cursor/mcp.json` | native `.cursor/commands/*.md` | `mcp-server/configs/cursor.md` |
| **Gemini CLI** | `GEMINI.md` | yes — stdio | native `.gemini/commands/*.toml` | `mcp-server/configs/generic-stdio.md` |
| **VS Code + Copilot** | `.github/copilot-instructions.md` | server connects; Copilot itself does not call tools | pointer-invocation | `mcp-server/configs/vscode.md` |
| **Claude Desktop** | — (MCP + manual context) | yes — `get_next_tasks`, `sync_conventions` | pointer-invocation | `mcp-server/configs/generic-stdio.md` |
| **Web companion** | — (renders file-canonical state) | — (validated write endpoints) | card UI (answer decision cards) | the `serve` command |

Everything in this table maps to a real, shipped artifact — see the last section.

## The two core journeys, on any surface

**First run** (fresh clone → first closed milestone):

1. Build the server: `cd mcp-server && npm install && npm run build`.
2. Run the setup journey: on Claude Code / Cursor / Gemini CLI use the native `/start-here` command; on any other tool, ask your LLM to read `domains/it/playbooks/start-here/SKILL.md` and follow it. Setup unlocks the project-workflow commands.
3. Create your first project: `node mcp-server/dist/cli.js init '{ "name": "my-app", "vision": "…", "stack": "…" }'`.
4. Spec → plan → execute → complete, through the CLI.

**Run the loop** (one milestone): `create-spec` → `create-plan` → `/plan-review` → `next-tasks` → `claim-task` → execute → `update-status` → `complete` → `/wrap-up`. The CLI drives every step; `next-tasks` is additionally the MCP tool `get_next_tasks` where the client has registered the server.

## Skill invocation, three ways

1. **Native custom command** — Claude Code, Cursor, and Gemini CLI each get a generated thin command per skill, so you type `/plan-review` (or `/wrap-up`, `/catchup`, …). Regenerate them any time with `node mcp-server/dist/cli.js sync-wrappers`.
2. **MCP-connected, no command file** — VS Code + Copilot and Claude Desktop connect the MCP server for the two tools but have no per-skill command file; use the pointer fallback for skills.
3. **Universal fallback (works on every tool):** ask your LLM to *read `domains/it/playbooks/{name}/SKILL.md` and follow it*. The pointer path needs no custom-command support and is always available — it is the floor under every surface, not a lesser path.

## Per-surface notes

- **Terminal** — the lowest common denominator and the primary work surface. Any shell drives the full CLI; skills run by pointer-invocation. No MCP needed.
- **Claude Code** — the most complete surface: native skills (`.claude/skills`), the two MCP tools, and the CLI for CRUD. Config: `configs/claude-code.md`.
- **Cursor** — auto-loads `.cursorrules`, connects MCP via `.cursor/mcp.json`, and now ships native slash-commands in `.cursor/commands`. CRUD through the CLI. Config: `configs/cursor.md`.
- **Gemini CLI** — auto-loads `GEMINI.md`, connects the stdio MCP server, and ships native TOML commands in `.gemini/commands`. CRUD through the CLI. Config: `configs/generic-stdio.md`.
- **VS Code + Copilot** — auto-loads `.github/copilot-instructions.md`. The MCP server can be registered (`configs/vscode.md`), but **Copilot itself does not call MCP tools** — drive the loop through the CLI and invoke skills by pointer.
- **Claude Desktop** — connects the MCP server for `get_next_tasks` / `sync_conventions`; it has no `.claude/skills` (that is Claude Code) and no shell, so **CRUD operations run in a terminal** and skills run by pointer-invocation against the playbooks.
- **Web companion** — a browser head over the same files (`node mcp-server/dist/cli.js serve`, or the static `gen-dashboard`). It renders the substrate live and lets you act — answer decision cards, claim/update/complete — through validated write endpoints on the shared command core; it never owns state.

## Every claim maps to a shipped artifact

Nothing here is aspirational — each capability above is backed by a file in the repo:

- **Init files** (auto-load): `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.cursorrules`, `.github/copilot-instructions.md` — generated by `gen-init-files` from `domains/it/init-source.md`.
- **MCP config templates**: `mcp-server/configs/{claude-code,cursor,vscode,generic-stdio}.md`.
- **Skill commands**: `.claude/skills/`, `.gemini/commands/`, `.cursor/commands/` — generated by `sync-wrappers`, each a pointer to its canonical playbook.
- **Skill playbooks** (the pointer-invocation targets and single source of truth): `domains/it/playbooks/{name}/SKILL.md`.
- **Web companion**: the `serve` and `gen-dashboard` commands (see `mcp-server/TOOLS.md`).

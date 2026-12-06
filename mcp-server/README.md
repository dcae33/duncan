# Duncan Workflow Server

This package ships **two ways** to drive the spec → plan → execute → complete workflow:

1. A **CLI** (`dist/cli.js`) — the preferred surface for any operation an AI agent can script. Zod-validated, JSON in / JSON out, zero schema overhead in the agent's context.
2. An optional **MCP server** (`dist/index.js`) — a second surface that, once registered, offers `next-tasks` and `sync-conv` as the tools `get_next_tasks` (parallelism hints) and `sync_conventions` (codebase fingerprint).

Every step is a command — `create-spec`, `create-plan`, `next-tasks`, `claim-task`, `update-status`, `complete`, `init`, `sync-conv` — and the server adds no operation of its own. See [TOOLS.md](TOOLS.md) for the full reference.

## Why split CLI and MCP?

MCP tools cost tokens. Every tool registered with the server exports its full Zod schema into the AI client's tool list, even when the tool isn't called. For straightforward CRUD-style operations (create a spec from a JSON blob, mark a task done) the schema cost outweighs the benefit. The CLI runs the same Zod validators with no schema cost at all — agents call it via Bash with a one-line example from `CLAUDE.md`.

The two operations the server offers are the ones where the structured response matters (each is also a command with the same answer):

- `get_next_tasks` returns parallelism hints (which task IDs can run together, which agents to spawn) — agents reason over that.
- `sync_conventions` returns a codebase fingerprint (parsed `package.json`, `tsconfig.json`, detected configs, folder structure) for the agent to diff against `project.md`.

## Build

```bash
cd mcp-server
npm install
npm run build
```

This produces `dist/cli.js` (CLI) and `dist/index.js` (MCP server). Both share the same Zod validators and template engine.

## CLI: how to use it

The agent's context already contains the command list (see `CLAUDE.md`). To run one yourself:

```bash
node mcp-server/dist/cli.js init '{
  "name": "my-app",
  "vision": "REST API for managing inventory.",
  "stack": "TypeScript, Node.js, Postgres"
}'
```

Exit 0 = success, JSON on stdout. Exit 1 = error, JSON envelope on stderr (`{ "success": false, "error": { "code", "message", "suggestion" } }`).

## MCP: register with your client

### Claude Code

```bash
claude mcp add duncan -- node "$PWD/dist/index.js"
```

Or in `.claude/settings.json`:

```json
{
  "mcpServers": {
    "duncan": {
      "command": "node",
      "args": ["mcp-server/dist/index.js"]
    }
  }
}
```

### Cursor

See `configs/cursor.md` for the `.cursor/mcp.json` template.

### VS Code

See `configs/vscode.md` for the settings template.

### Other stdio-capable clients

See `configs/generic-stdio.md`.

## State

Task status and milestone tracking live in YAML files under `workspaces/{ws}/projects/{name}/state/`:

- `state/meta.yaml` — active milestones list
- `state/milestones/{milestone}.yaml` — per-task status (`pending | in_progress | blocked | done`), assignee, blocker notes

Read directly or via the CLI commands (`update-status`, `claim-task`, `complete`).

## Development

```bash
npm run dev       # watch mode (tsx)
npm run build     # compile TypeScript
npm start         # run compiled MCP server
npm test          # integration tests
```

## Architecture

- `src/index.ts` — MCP server bootstrap (registers 2 tools)
- `src/cli.ts` — CLI entrypoint (7 commands)
- `src/tools/` — tool implementations (used by both layers)
- `src/validation/schemas.ts` — Zod schemas
- `src/templates/` — spec / plan / project markdown generators
- `src/utils/` — shared helpers (file IO, error envelopes, task hints, context hints)

For a deep dive on JSON-RPC, Zod, MCP transport, and how a tool call flows end-to-end, see [`../docs/guides/mcp-server-architecture.md`](../docs/guides/mcp-server-architecture.md).

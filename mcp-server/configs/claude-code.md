# Claude Code MCP Configuration

The MCP server is optional: the command line covers every step, and a registered server offers two of them as tools. Register it once, with the absolute path of your root. There are two cases, as in [`../../docs/guides/setup.md`](../../docs/guides/setup.md).

## In an install

The registration names the launcher at the root with the word `mcp`. It holds across upgrades, because the launcher reads the engine version `instance.yaml` records each time it starts.

```bash
claude mcp add duncan -- /absolute/path/to/root/duncan mcp
```

To remove it:

```bash
claude mcp remove duncan
```

## Where the engine is the root

The registration names the server entry, whose path holds no version.

```bash
claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js
```

To remove it:

```bash
claude mcp remove duncan
```

## Scopes and a new session

Both commands take `--scope local` (the default), `user` or `project`. Without `--scope`, `remove` takes the server out of whichever scope holds it. A new Claude Code session is needed for a registration or a removal to take effect.

## Verification

Start a new Claude Code session. The MCP server registers two tools: `get_next_tasks` and `sync_conventions`. Once you have at least one project with a milestone, ask:

> "Use `get_next_tasks` for project=&lt;name&gt;, milestone=&lt;name&gt;"

The client should invoke the tool and return a JSON envelope with available tasks plus parallelism hints. If the tool isn't recognized, the server isn't connected: check the registration with `claude mcp list` and restart the session.

Everything else, and the same two operations without the server, runs on the command line: `./duncan <cmd> '<json>'` in an install, `node mcp-server/dist/cli.js <cmd> '<json>'` where the engine is the root. See `../TOOLS.md`.

# Cursor MCP Configuration

The MCP server is optional: the command line covers every step, and a registered server offers two of them as tools. Cursor reads `.cursor/mcp.json` in the duncan directory (create the file if it does not exist). Use the absolute path of your root. There are two cases, as in [`../../docs/guides/setup.md`](../../docs/guides/setup.md).

## In an install

The entry names the launcher at the root with the word `mcp`. It holds across upgrades, because the launcher reads the engine version `instance.yaml` records each time it starts.

```json
{
  "mcpServers": {
    "duncan": {
      "command": "/absolute/path/to/root/duncan",
      "args": ["mcp"]
    }
  }
}
```

To remove it, delete the `duncan` entry from `.cursor/mcp.json`.

## Where the engine is the root

The entry names the server entry, whose path holds no version.

```json
{
  "mcpServers": {
    "duncan": {
      "command": "node",
      "args": ["/absolute/path/to/root/mcp-server/dist/index.js"]
    }
  }
}
```

To remove it, delete the `duncan` entry from `.cursor/mcp.json`.

## A new session

Restart Cursor or open a new chat for a registration or a removal to take effect.

## Verification

Open Cursor in the duncan directory. The MCP server should appear in Cursor's MCP panel. The server registers two tools: `get_next_tasks` and `sync_conventions`. Once you have a project with a milestone, ask the AI to invoke `get_next_tasks` and confirm a JSON response.

All other workflow operations, and the same two operations without the server, run on the command line: `./duncan <cmd> '<json>'` in an install, `node mcp-server/dist/cli.js <cmd> '<json>'` where the engine is the root. See `../TOOLS.md`.

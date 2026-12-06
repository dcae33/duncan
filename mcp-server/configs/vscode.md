# VS Code MCP Configuration

The MCP server is optional: the command line covers every step, and a registered server offers two of them as tools. VS Code reads a workspace's servers from `.mcp.json` at the workspace root. Use the absolute path of your root. There are two cases, as in [`../../docs/guides/setup.md`](../../docs/guides/setup.md).

## In an install

The entry names the launcher at the root with the word `mcp`. It holds across upgrades, because the launcher reads the engine version `instance.yaml` records each time it starts.

```json
{
  "mcpServers": {
    "duncan": {
      "type": "stdio",
      "command": "/absolute/path/to/root/duncan",
      "args": ["mcp"]
    }
  }
}
```

To remove it, delete the `duncan` entry from `.mcp.json`, or use Chat: Open Customizations, then MCP Servers, then Uninstall.

## Where the engine is the root

The entry names the server entry, whose path holds no version.

```json
{
  "mcpServers": {
    "duncan": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/root/mcp-server/dist/index.js"]
    }
  }
}
```

To remove it, delete the `duncan` entry from `.mcp.json`, or use Chat: Open Customizations, then MCP Servers, then Uninstall.

## A new session

Start a new chat session, or reload the window, for a registration or a removal to take effect.

## Verification

Open VS Code in the duncan directory with a Copilot Chat or compatible MCP extension. The server registers two tools: `get_next_tasks` and `sync_conventions`. Once you have a project with a milestone, invoke `get_next_tasks` to confirm connectivity.

GitHub Copilot itself does not call MCP tools. For Copilot, and for the same two operations without the server, use the command line: `./duncan <cmd> '<json>'` in an install, `node mcp-server/dist/cli.js <cmd> '<json>'` where the engine is the root. See `../TOOLS.md` for the full surface.

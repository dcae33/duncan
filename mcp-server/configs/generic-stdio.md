# Generic stdio MCP Connection

The MCP server is optional: the command line covers every step, and a registered server offers two of them as tools. A client is told one command to spawn, with the absolute path of your root. There are two cases, as in [`../../docs/guides/setup.md`](../../docs/guides/setup.md).

## In an install

The command is the launcher at the root with the word `mcp` alone. It holds across upgrades, because the launcher reads the engine version `instance.yaml` records each time it starts, and it writes nothing of its own to standard output.

```bash
/absolute/path/to/root/duncan mcp
```

To remove it, delete the entry for this command from the client's own configuration.

## Where the engine is the root

The command is the server entry, whose path holds no version.

```bash
node /absolute/path/to/root/mcp-server/dist/index.js
```

To remove it, delete the entry for this command from the client's own configuration.

A new session of the client is needed for a registration or a removal to take effect.

## Transport

The server uses **stdio transport** (stdin/stdout). This is the default MCP transport and works with any MCP-compliant client. The server reads JSON-RPC messages from stdin and writes responses to stdout. Diagnostic logs go to stderr.

## Environment Variables

No environment variables are required. The server auto-detects the repository root by walking up from its own location looking for `CLAUDE.md` or `.ai/`. To override:

- Edit `config.json` at the root, beside `instance.yaml`, and set `rootDir` to an absolute path (the file in `mcp-server/` only counts where the engine is the root).
- Set `domain` to change the active domain (default: `"it"`).

## Connecting Any MCP Client

Any MCP client that supports stdio transport can connect by spawning the command of the case above as a child process. The client must:

1. Spawn the command of the case above
2. Write JSON-RPC requests to the process's stdin
3. Read JSON-RPC responses from the process's stdout
4. Optionally capture stderr for diagnostics

## Build First

Where the engine is the root, ensure the server is built before running it (an install arrives built):

```bash
cd /absolute/path/to/root/mcp-server
npm install
npm run build
```

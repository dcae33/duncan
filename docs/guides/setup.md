# Setup Guide

## Start here

**New clone? Type `/start-here`.** Your LLM will walk you through the whole initialization — build the engine, write your profile, wire up your tool(s), and set you up — as a guided conversation, not a document you read alone. It's the recommended path, and it unlocks the project-workflow commands when you finish (a fresh clone is gated until setup completes; run `/start-here`, or read [the playbook](../../domains/it/playbooks/start-here/SKILL.md) directly on any LLM).

The manual install below is for when you'd rather do it by hand.

---

Quick install for the workflow server (CLI + MCP). For the full first-clone walkthrough — including operator profile, first project, first spec — see [`../getting-started.md`](../getting-started.md).

## Prerequisites

- Node.js 20 or later; the knowledge graph, and proposing, trying and keeping a rule or a note of the memory, need 22.13 or later
- npm
- Git; on Windows, Git for Windows, with the commands run in Git Bash

## 1. Clone the repository

```bash
git clone https://github.com/dcae33/duncan.git duncan
cd duncan
```

## 2. Build the workflow server

```bash
cd mcp-server
npm install
npm run build
cd ..
```

This produces:

- `mcp-server/dist/cli.js` — the workflow CLI (7 commands)
- `mcp-server/dist/index.js` — the MCP server (2 tools)

Both share the same Zod validators. Task state is stored as YAML under `workspaces/{ws}/projects/{name}/state/`.

## 3. Verify the CLI works

```bash
node mcp-server/dist/cli.js --help
```

You should see the command list. The CLI is enough for almost all workflow operations — you can stop here if you don't want to wire up MCP.

## 4. (Optional) Wire up MCP

The MCP server is optional. The command line covers every step, and a registered server only offers two of them as tools: `get_next_tasks` (the command `next-tasks`) and `sync_conventions` (the command `sync-conv`). See [`../../mcp-server/TOOLS.md`](../../mcp-server/TOOLS.md) for what they do.

There are two cases. Use the absolute path of your root, and register the server once: a registration is a host setting, and no Duncan command writes or removes it.

### In an install

The registration names the launcher at the root with the word `mcp`:

```bash
claude mcp add duncan -- /absolute/path/to/root/duncan mcp
```

You do this once. It holds across upgrades, because the launcher reads the engine version `instance.yaml` records each time it starts and hands over to the MCP server of that version. To remove it:

```bash
claude mcp remove duncan
```

Start a new session for either to take effect.

### Where the engine is the root

The registration names the server entry, whose path holds no version:

```bash
claude mcp add duncan -- node /absolute/path/to/root/mcp-server/dist/index.js
```

To remove it:

```bash
claude mcp remove duncan
```

Start a new session for either to take effect.

### Other hosts and other scopes

`claude mcp add` takes `--scope local` (the default, only you in this project), `user` (all your projects) or `project` (shared through `.mcp.json` in the project; an absolute path there is of no use to a colleague). `claude mcp remove duncan` removes it from whichever scope holds it, or from the one named with `--scope`.

For Cursor, VS Code and other stdio clients, see the host pages `mcp-server/configs/cursor.md`, `mcp-server/configs/vscode.md` and `mcp-server/configs/generic-stdio.md`. Each gives the same two cases with the host's own file and its removal.

## 5. Verify MCP is connected

1. Start a new session in your AI client
2. Ask: *"Use `get_next_tasks` for project=&lt;some-project&gt;, milestone=&lt;some-milestone&gt;"* (after you've created at least one), or list the client's tools: `get_next_tasks` and `sync_conventions` are there
3. The client should invoke the tool and return JSON

If the tool isn't recognized, MCP isn't connected. See Troubleshooting.

## 6. (Optional) Configure the domain

`config.json` at the root, beside `instance.yaml`, controls which domain the server scans (the file in `mcp-server/` only counts where the engine is the root):

```json
{
  "domain": "it",
  "rootDir": null
}
```

Set `domain` to whatever you keep your projects under in `domains/`. Leave `rootDir` as `null` to default to the repo root, or set it to an absolute path if you run the server from elsewhere.

## 7. (Optional) Populate codebases

```bash
git clone <project-repo-url> codebases/<project-name>
```

`codebases/` is gitignored — cloned repos don't pollute the meta-repo's git status. Directory names must match project context names in `workspaces/{ws}/projects/`. Codebases belong to no workspace and are cloned per machine.

## Troubleshooting

**Server / CLI won't start**

- `cd mcp-server && npm run build` — check for compile errors
- `node --version` — confirm Node 20+

**MCP tools not appearing in client**

- Restart the AI client session after adding MCP configuration
- Confirm the path to `mcp-server/dist/index.js` is correct and absolute

**Wrong project / domain**

- Check `config.json` at the root, beside `instance.yaml`: `domain` must match the directory under `domains/`
- If running the server from outside the repo, set `rootDir` explicitly

**Permission errors writing state**

- The server needs write access to `workspaces/{ws}/projects/{name}/state/` — check directory permissions

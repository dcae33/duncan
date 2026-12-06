# Prompts

Workflow prompts have been encoded as MCP tools. See `mcp-server/` for the tool implementations.

## Archive

The `archive/` directory contains the original prompt markdown files for reference. These are no longer actively loaded by entry point files.

## Manual Workflow (No MCP)

If your AI client does not support MCP, load prompts directly from `archive/`:

```
domains/it/prompts/archive/{prompt-name}.md
```

Available prompts: `claim-task`, `complete-milestone`, `create-plan`, `create-spec`, `execute-plan`, `init-project`, `review-project`, and others. See `archive/` for the full list.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { missingFrom } from "./layers.js";
import { registerGetNextTasksTool } from "./tools/get-next-tasks.js";
import { registerSyncConventionsTool } from "./tools/sync-conventions.js";

// Single source of truth for the version: package.json. Bump it there only.
const packageJsonPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
const { version } = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as { version: string };

const server = new McpServer({
  name: "duncan",
  version,
});

// Only complex-output tools remain as MCP — everything else uses CLI (see CLAUDE.md)
registerGetNextTasksTool(server);
registerSyncConventionsTool(server);

// Offered only to a session of the host, whose environment names the folders of its asking, by an engine that holds the host.
if (missingFrom(dirname(fileURLToPath(import.meta.url)), "host") === undefined) {
  const { askingFoldersFrom, registerApproveTool } = await import("./host/approve-tool.js");
  const askingFolders = askingFoldersFrom(process.env);
  if (askingFolders !== undefined) registerApproveTool(server, askingFolders);
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`duncan MCP server running on stdio (v${version}, file-based)`);

  process.on("SIGINT", () => { process.exit(0); });
  process.on("SIGTERM", () => { process.exit(0); });
}

main().catch((error: unknown) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

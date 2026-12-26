import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { askingFoldersFrom, registerApproveTool } from "./approve-tool.js";

/**
 * Duncan's server for a session that is not shown the install: it offers the tool the command line asks
 * the person with and nothing else. It reads no configuration, since there is none where it runs.
 */

const { version } = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json"), "utf-8")) as { version: string };

async function main(): Promise<void> {
  const folders = askingFoldersFrom(process.env);
  if (folders === undefined) throw new Error("the folders of the asking are not named");
  const server = new McpServer({ name: "duncan", version });
  registerApproveTool(server, folders);
  await server.connect(new StdioServerTransport());
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
}

main().catch((error: unknown) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

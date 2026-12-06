import { copyFileSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { builtCommand, hasBuiltCommand } from "./built-command";

const shippedHooks = join(__dirname, "..", "..", "..", "..", ".claude", "hooks");

/** The product's hook scripts, copied into a folder of a fixture; the hooks find the engine from where they sit, so a fixture root needs its own. */
export function installHooks(folder: string): string {
  const hooks = join(folder, ".claude", "hooks");
  mkdirSync(hooks, { recursive: true });
  for (const file of readdirSync(shippedHooks).filter((name) => name.endsWith(".sh"))) copyFileSync(join(shippedHooks, file), join(hooks, file));
  return hooks;
}

const shippedMcpServer = join(__dirname, "..", "..", "..");

/** Whether the worktree's build exists, which the hooks of an install run. */
export const hasBuild = hasBuiltCommand();

/** An install's engine folder under a fixture root: the hook scripts copied in, the built entries linked, as a host would run them. Returns the hooks folder. */
export function installEngineFolder(root: string, version = "1.0.0"): string {
  builtCommand();
  const engine = join(root, "engine", version);
  const hooks = installHooks(engine);
  symlinkSync(shippedMcpServer, join(engine, "mcp-server"));
  return hooks;
}

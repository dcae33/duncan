import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * The launcher at an install's root: a command whose path does not change with the engine version.
 * Standing jobs, the scheduled task and what a person types name it, where a path into engine/{version}/
 * would go stale at the next update. It reads the version from instance.yaml each time it runs.
 * The word mcp alone is the one line a host is told to start the MCP server, so a registration made once holds across updates.
 */

export const LAUNCHER_FILE = "duncan";

const LAUNCHER = `#!/bin/sh
# GENERATED, do not edit. Regenerate with gen-init-files.
# Starts the command of the engine version instance.yaml names, for this root, and passes the arguments and the exit code through.
# The one word night hands over to the night script of that version, which the scheduled task uses.
# The one word mcp hands over to the MCP server of that version, which a host registers once and which speaks on the standard streams.
root=$(cd "$(dirname "$0")" && pwd)
version=$(sed -n '/^engine:/,$ s/^[ ]*version:[ ]*//p' "$root/instance.yaml" 2>/dev/null | head -n 1 | tr -d "\\"'\\r")
engine="$root/engine/$version"
if [ -z "$version" ] || [ ! -d "$engine" ]; then
  echo "duncan: no engine folder for the version $root/instance.yaml names (\${version:-none}), expected $engine" >&2
  exit 1
fi
if [ "$1" = night ] && [ $# -eq 1 ]; then
  exec bash "$engine/scripts/night-shift.sh"
fi
if [ "$1" = mcp ] && [ $# -eq 1 ]; then
  exec node "$engine/mcp-server/dist/index.js"
fi
exec node "$engine/mcp-server/dist/cli.js" "$@"
`;

/** The path written, or null when the engine is the root, where no launcher is wanted, or the file is already as it should be. */
export async function generateLauncher(rootDir: string, engineDir: string): Promise<string | null> {
  if (rootDir === engineDir) return null;
  const path = join(rootDir, LAUNCHER_FILE);
  if (existsSync(path) && (await readFile(path, "utf-8")) === LAUNCHER) return null;
  await writeFile(path, LAUNCHER, "utf-8");
  await chmod(path, 0o755);
  return path;
}

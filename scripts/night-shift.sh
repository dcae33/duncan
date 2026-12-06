#!/usr/bin/env bash
# The night shift's launcher, started by the Windows Task Scheduler entry that night-shift-install prints.
# The scheduler caps a task's command at 261 characters, so the command is this one path and the work is here.
#
# The engine is the folder above this script. The root is found as the command itself finds it:
# DUNCAN_ROOT when it names a folder, else the folder above engine/{name}/ when that holds instance.yaml
# (an install), else the engine folder itself. It makes sure nights/ exists (a redirect into a missing
# directory would stop the run before it starts), and runs the engine's command with the root as the working
# folder, appending everything the runner prints to nights/runner-launch.log. NODE_OPTIONS is cleared for the
# reason statusline.sh gives: an editor debugger hook loaded there costs every run start-up time.
#
# nights/ is under the records root the runner uses, resolved in the same order as mcp-server's config:
# AI_NIGHT_SHIFT_DIR, then nightShiftDir in config.json at the root (relative to the root), then, where the
# engine is the root, in mcp-server/config.json, then assistant/night-shift. Without node, or with a config.json
# it cannot read, the environment variable or the default stands.
set -uo pipefail

engine="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
install="$(dirname "$(dirname "$engine")")"
if [[ -n "${DUNCAN_ROOT:-}" && -d "$DUNCAN_ROOT" ]]; then
  root="$(cd "$DUNCAN_ROOT" && pwd)"
elif [[ "$(basename "$(dirname "$engine")")" == engine && -f "$install/instance.yaml" ]]; then
  root="$install"
else
  root="$engine"
fi
cd "$root" || exit 1

records="$(NODE_OPTIONS= node -e '
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const usable = (value) => (typeof value === "string" && value.trim() !== "" ? resolve(value.trim()) : null);
const read = (path) => {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8"));
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};
const settings = { ...read("mcp-server/config.json"), ...read("config.json") };
process.stdout.write(usable(process.env.AI_NIGHT_SHIFT_DIR) ?? usable(settings.nightShiftDir) ?? join(process.cwd(), "assistant", "night-shift"));
' 2>/dev/null)" || records=""
[[ -n "$records" ]] || records="${AI_NIGHT_SHIFT_DIR:-$root/assistant/night-shift}"
nights="$records/nights"

mkdir -p "$nights" || exit 1
NODE_OPTIONS= DUNCAN_ROOT="$root" node "$engine"/mcp-server/dist/cli.js night-shift-run '{}' >> "$nights/runner-launch.log" 2>&1

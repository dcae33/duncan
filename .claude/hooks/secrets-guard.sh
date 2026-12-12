#!/usr/bin/env bash
# PreToolUse adapter on Bash: keep agents from naming a file of the list of secrets files in a shell command.
#
# A command that names one is denied with the reason and the command that answers with a file's names
# and never its values; every other command passes with no output.
#
# This runs before every shell call, so it is written to be impossible to trip over: an absent entry,
# an unbuilt dist, a missing node, input it cannot parse: every one exits zero and prints nothing,
# which allows the call.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/secrets-guard.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared: an editor debugger hook injected there loads into every node process and
# costs this per-call hook start-up time it cannot spare.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

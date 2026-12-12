#!/usr/bin/env bash
# Stop and SubagentStop adapter: send an agent back to the failing tests of its change, once.
#
# The decision is made for a sub-agent and for a session Duncan started, never for a person's own
# session. Exit code 2 sends the agent back with the failures on stderr; every other answer, and
# every failure of this adapter itself (an absent entry, an unbuilt dist, a missing node), exits
# zero, which lets the turn end.
set -uo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/send-back.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared: an editor debugger hook injected there would cost this hook start-up time.
code=0
NODE_OPTIONS= node "$entry" || code=$?
[[ "$code" -eq 2 ]] && exit 2
exit 0

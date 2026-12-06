#!/usr/bin/env bash
# PreToolUse adapter on Write, Edit, NotebookEdit and Bash: keep agents' files out of the session
# scratchpad.
#
# The host's session scratchpad lives in /tmp and is lost on a reboot or a WSL crash. A write tool
# whose path lies inside it, or a shell command that names it, is denied, and the reason gives the
# repo's .ai/scratch/ instead. Reads and anything else pass with no output.
#
# This runs before every write and shell call, so it is written to be impossible to trip over: an
# absent entry, an unbuilt dist, a missing node, input it cannot parse: every one exits zero and
# prints nothing, which allows the call.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/scratchpad-guard.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared: an editor debugger hook injected there loads into every node process and
# costs this per-call hook start-up time it cannot spare.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

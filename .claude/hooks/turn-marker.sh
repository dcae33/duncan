#!/usr/bin/env bash
# UserPromptSubmit/Stop adapter: append one waiting-clock turn marker.
#
# The waiting clock measures the span from the agent going quiet to the
# operator's next action, so effort figures can leave those spans out. This wrapper runs on every
# prompt and every stop, so it is written to be impossible to trip over: an absent entry, an
# unbuilt dist, a missing node — every one exits zero and disturbs nothing. Markers are best-effort
# by design; a missed one costs a little accuracy, a failed hook would cost the session.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/turn-marker.mjs"

[[ -f "$entry" ]] || exit 0

node "$entry" "${1:-start}" >/dev/null 2>&1 || exit 0

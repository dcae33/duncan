#!/usr/bin/env bash
# statusLine adapter: the context governor's status line (context against the soft cap, model,
# five-hour limit, branch), rendered by the host after every assistant message at no token cost.
#
# Claude Code shows the first line this prints, so every failure still prints one: an absent entry
# or a missing node gives `ctx ?` and exits zero. NODE_OPTIONS is cleared for the reason the
# context-budget wrapper gives: an editor debugger hook loaded there costs every run start-up time.
set -uo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || { echo "ctx ?"; exit 0; }
entry="$engine/mcp-server/dist-hooks/statusline.mjs"

if [[ -f "$entry" ]] && command -v node >/dev/null 2>&1; then
  NODE_OPTIONS= node "$entry" 2>/dev/null && exit 0
fi
echo "ctx ?"

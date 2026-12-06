#!/usr/bin/env bash
# PostToolUse adapter: the context governor's budget sensor.
#
# After each tool call this reads the latest context size from the session's transcript tail and,
# only when it has crossed the soft cap (300k by default; contextSoftCap in mcp-server/config.json,
# AI_CONTEXT_SOFT_CAP for one session) or a further 100k step not yet warned, injects one line
# telling the agent to checkpoint with handoff and give the operator the resume prompt. On every
# other call it prints nothing, so it costs no tokens below the cap.
#
# This runs after every tool call, so it is written to be impossible to trip over: an absent entry,
# an unbuilt dist, a missing node, an unreadable transcript — every one exits zero and prints
# nothing.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/context-budget.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared: an editor debugger hook injected there loads into every node process and
# costs this per-call hook start-up time it cannot spare.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

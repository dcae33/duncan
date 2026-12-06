#!/usr/bin/env bash
# PreToolUse adapter on the Bash tool: hold every agent, sub-agents included, to heavy-run.
#
# A test suite, build, type-check or lint typed bare is denied, and the reason gives the same command
# with each heavy part passed through heavy-run, which splits test suites to fit the memory left and
# makes builds wait their turn. Anything else, the wrapped form included, passes with no output.
#
# This runs before every shell call, so it is written to be impossible to trip over: an absent entry,
# an unbuilt dist, a missing node, input it cannot parse: every one exits zero and prints nothing,
# which allows the command.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/heavy-guard.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared: an editor debugger hook injected there loads into every node process and
# costs this per-call hook start-up time it cannot spare.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

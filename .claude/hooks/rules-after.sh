#!/usr/bin/env bash
# PostToolUse adapter on Bash: look at the files a shell step named, for a text a rule forbids.
#
# The rules guard notes before a shell step how often each forbidden sign stands in each file the line
# names; this counts again once the step is done and tells the agent what was added. A step that left
# no note ends here, before node starts. An absent entry, an unbuilt dist, a missing node, input it
# cannot parse: every one exits zero and prints nothing, and nothing is stopped.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/rules-after.mjs"

shopt -s nullglob
notes=("${CLAUDE_PROJECT_DIR:-$engine}/assistant/rules/after/"*.json)
(( ${#notes[@]} > 0 )) || exit 0
[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared for the reason rules-guard.sh gives.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

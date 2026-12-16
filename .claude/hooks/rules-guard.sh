#!/usr/bin/env bash
# PreToolUse adapter on Bash, the write tools and the start of an agent: hold the checked rules.
#
# The rules are the product's and each workspace's rule files. A step a rule refuses is denied with the
# rule, why and what to do instead; a step a rule leaves to the person waits for their yes. Every
# other step passes with no output.
#
# This runs before every step, so it is written to be impossible to trip over: an absent entry, an
# unbuilt dist, a missing node, input it cannot parse: every one exits zero and prints nothing, which
# allows the step.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/rules-guard.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared: an editor debugger hook injected there loads into every node process and
# costs this per-call hook start-up time it cannot spare.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

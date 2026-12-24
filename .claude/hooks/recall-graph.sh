#!/usr/bin/env bash
# UserPromptSubmit adapter: give what the records say on a message, before the model wakes.
#
# Up to two passages of `find` that match the message strongly, else nothing: no tool call and no model
# in the retrieval. The files are read as they are now. The hook keeps its first name, from when it gave
# facts of the knowledge graph, since installs name it in their settings.
#
# This runs on every prompt, so it is written to be impossible to trip over: a root with no records, an
# unbuilt dist, an absent node, each passes the prompt through untouched.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/recall-graph.mjs"

# Absent entry (a fresh clone, a repo without the workflow) → emit nothing, succeed.
[[ -f "$entry" ]] || exit 0

# The entry script handles every failure of its own and always exits zero; the redirect and the
# fallback cover the ones it cannot reach, such as node itself being missing.
# NODE_OPTIONS is cleared: an editor debugger hook (VS Code auto-attach) injected there loads into
# every node process and costs this per-prompt hook start-up time it cannot spare.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

#!/usr/bin/env bash
# UserPromptSubmit adapter: inject knowledge-graph facts before the model wakes.
#
# The repo derives a queryable index of its own structured fields (implements, blockedBy, specRef,
# wikilinks, ledger outcomes) into assistant/graph/graph.db. This hook queries that index with the
# prompt itself and injects the ranked facts as additional context: no tool call, no model
# involvement in retrieval, and no schema in the prompt. DERIVED, not authoritative: the files stay
# canonical and the index is rebuilt by `refresh-graph`.
#
# This runs on every prompt, so it is written to be impossible to trip over. An install that has
# never derived a graph, an unbuilt dist, an absent node, a corrupted database — every one of them
# passes the prompt through untouched.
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

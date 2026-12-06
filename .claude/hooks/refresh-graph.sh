#!/usr/bin/env bash
# SessionStart adapter: bring the knowledge-graph index up to date before the first prompt.
#
# The index is derived from the projects tree, and until now the only thing that rebuilt it was
# someone remembering to. A session that started after a state change queried yesterday's graph and
# had no way to know — freshness by protocol memory, which is the kind that fails quietly. This makes
# it a mechanism: every session starts current, at the cost of a fingerprint walk that no-ops when
# nothing moved. Mid-session freshness stays protocol, because only the session knows when it changed
# state.
#
# Nothing here is allowed to be in the way. Like the injection hook it sits beside, every failure —
# an unbuilt dist, an absent node, a corrupted or locked index, a walk that throws — ends in silence
# and exit zero, leaving the session to start with the index it would have had anyway. Nothing is
# printed on any path either: SessionStart stdout is injected as context, and a refresh has nothing
# to say to the model.
#
# It refreshes an index; it never creates one. An install that has never derived a graph starts
# exactly as it does today, for the reason the query hook opens the database read-only: a machine
# that never asked for an index should not find one appearing at session start.
#
# See load-memory.sh for the wiring precedent.
set -euo pipefail

root="${CLAUDE_PROJECT_DIR:-.}"
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
cli="$engine/mcp-server/dist/cli.js"
index="$root/assistant/graph/graph.db"

# An unbuilt CLI or an install with no index → do nothing, succeed.
[[ -f "$cli" && -f "$index" ]] || exit 0

# No force: the no-drift path compares fingerprints and returns, which is what keeps this cheap enough
# to run on every session start. Output and errors are discarded, and the fallback covers what the
# command cannot reach, such as node itself being missing.
node "$cli" refresh-graph '{}' >/dev/null 2>&1 || exit 0

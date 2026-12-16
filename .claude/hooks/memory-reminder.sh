#!/usr/bin/env bash
# UserPromptSubmit adapter: say the rules that apply at the person's prompt.
#
# A memory declares `triggers` and `rule` in its frontmatter, a rule of the level moment its words; this
# injects the line when a prompt matches. Before a step the rules guard says what applies. An absent
# entry, an unbuilt dist, a missing node or input it cannot parse: each exits zero and prints nothing.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/memory-reminder.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared for the reason heavy-guard.sh gives: this runs on every prompt.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

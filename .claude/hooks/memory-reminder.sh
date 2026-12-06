#!/usr/bin/env bash
# UserPromptSubmit and PreToolUse (Bash) adapter: say the memory rules that apply at this moment.
#
# A memory declares `triggers` and `rule` in its frontmatter; this injects that line when a prompt or
# shell command matches. No model is involved, and it never decides whether a command runs. An absent
# entry, an unbuilt dist, a missing node or input it cannot parse: each exits zero and prints nothing.
set -euo pipefail

# The project folder the host names (CLAUDE_PROJECT_DIR) stays the root; the engine is found from here.
source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/memory-reminder.mjs"

[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared for the reason heavy-guard.sh gives: this runs on every shell call.
NODE_OPTIONS= node "$entry" 2>/dev/null || exit 0

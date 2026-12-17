#!/usr/bin/env bash
# Stop adapter: look at what the agent wrote to the person in the turn that just ended.
#
# A message that breaks a rule on the conversation is recorded, and the agent is told before its next
# one. An install with no rule file that names the conversation ends here, before node starts. An
# absent entry, an unbuilt dist, a missing node, input it cannot parse: every one exits zero, and no
# answer of this hook ever keeps the turn from ending.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/engine-dir.sh" 2>/dev/null || exit 0
entry="$engine/mcp-server/dist-hooks/rules-turn.mjs"
root="${CLAUDE_PROJECT_DIR:-$engine}"

# Every place a rule file can be, as the look before a read has them (read-filter.ts).
shopt -s nullglob
rules=("$engine"/domains/*/rules/*.md "$root"/workspaces/*/memory/rules/*.md "$root"/assistant/memory/rules/*.md)
while IFS= read -r folder; do
  rules+=("$root/$folder"/memory/rules/*.md)
done < <(sed -n "s/^.*path:[[:space:]]*[\"']\{0,1\}\([^\"'#]*[^\"'#[:space:]]\).*$/\1/p" "$root/instance.yaml" 2>/dev/null || true)
(( ${#rules[@]} > 0 )) || exit 0
# The field of a check, and not the word in a rule's reason.
grep -qsE "conversation[\"']?[[:space:]]*:" "${rules[@]}" || exit 0
[[ -f "$entry" ]] || exit 0

# NODE_OPTIONS is cleared for the reason rules-guard.sh gives.
NODE_OPTIONS= node "$entry" >/dev/null 2>&1 || exit 0

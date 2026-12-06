#!/bin/bash
# Hook: TeammateIdle
# Fires when an agent team member has no more assigned work.
# Reads JSON from stdin: { "teammate_name": "...", "team_name": "..." }
#
# Exit codes:
#   0 = allow idle (teammate can stop)
#   2 = keep working (teammate gets stderr as new instructions)
#
# Usage: Add to .claude/settings.json hooks section:
#   "hooks": {
#     "TeammateIdle": [{
#       "type": "command",
#       "command": "shared/hooks/teammate-idle.sh"
#     }]
#   }

# Read event JSON from stdin
# EVENT=$(cat)
# TEAMMATE=$(echo "$EVENT" | jq -r '.teammate_name // empty')

# Example: Check for unclaimed tasks
# UNCLAIMED=$(grep -c "status: queued" state/milestones/*.yaml 2>/dev/null || echo 0)
# if [ "$UNCLAIMED" -gt 0 ]; then
#   echo "There are $UNCLAIMED unclaimed tasks. Pick one up." >&2
#   exit 2
# fi

# Default: allow idle
exit 0

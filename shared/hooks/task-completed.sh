#!/bin/bash
# Hook: TaskCompleted
# Fires when an agent team member completes a task.
# Reads JSON from stdin: { "task_subject": "...", "task_id": "...", "teammate_name": "..." }
#
# Exit codes:
#   0 = allow (task accepted as complete)
#   2 = block with feedback (task rejected, agent gets stderr as feedback)
#
# Usage: Add to .claude/settings.json hooks section:
#   "hooks": {
#     "TaskCompleted": [{
#       "type": "command",
#       "command": "shared/hooks/task-completed.sh"
#     }]
#   }

# Read event JSON from stdin
# EVENT=$(cat)
# TASK_ID=$(echo "$EVENT" | jq -r '.task_id // empty')
# TEAMMATE=$(echo "$EVENT" | jq -r '.teammate_name // empty')

# Example: Run tests after task completion
# echo "Running tests for task $TASK_ID..." >&2
# if ! npm run test 2>&1; then
#   echo "Tests failed for task $TASK_ID. Fix before marking complete." >&2
#   exit 2
# fi

# Example: Block git push
# TOOL=$(echo "$EVENT" | jq -r '.tool_name // empty')
# if [ "$TOOL" = "Bash" ]; then
#   CMD=$(echo "$EVENT" | jq -r '.tool_input.command // empty')
#   if echo "$CMD" | grep -q "git push"; then
#     echo "BLOCKED: Never push to origin. Merge via PR." >&2
#     exit 2
#   fi
# fi

# Default: allow
exit 0

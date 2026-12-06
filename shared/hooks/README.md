# Hooks

Reusable hook templates for Claude Code quality gates and agent team coordination.

## What Are Hooks?

Shell commands that execute in response to Claude Code events. They can enforce rules, run tests, and coordinate agent behavior.

## Available Events

| Event | When It Fires | Use Case |
|-------|--------------|----------|
| TaskCompleted | Agent finishes a task | Run tests, validate output |
| TeammateIdle | Agent has no more work | Assign unclaimed tasks |
| PreToolUse | Before a tool executes | Block dangerous commands |
| PostToolUse | After a tool executes | Log actions, validate results |
| Stop | Agent is about to stop | Final checks, cleanup |

## How to Install

Add to `.claude/settings.json`:

```json
{
  "hooks": {
    "TaskCompleted": [{
      "type": "command",
      "command": "shared/hooks/task-completed.sh"
    }],
    "TeammateIdle": [{
      "type": "command",
      "command": "shared/hooks/teammate-idle.sh"
    }]
  }
}
```

## Exit Codes

- `0` — Allow (action proceeds)
- `2` — Block with feedback (stderr sent back to agent)

## Templates

- `task-completed.sh` — Test runner and validation after task completion
- `teammate-idle.sh` — Unclaimed task checker for idle agents

All templates are commented out by default — uncomment what you need.

## Hard Rules Enforcement

Use PreToolUse hooks to enforce hard rules:

```bash
# Block git push
EVENT=$(cat)
CMD=$(echo "$EVENT" | jq -r '.tool_input.command // empty')
if echo "$CMD" | grep -q "git push"; then
  echo "BLOCKED: Never push to origin." >&2
  exit 2
fi
```

## Customization

1. Copy a template
2. Uncomment the sections you need
3. Add your project-specific logic
4. Register in settings.json

# Create Plan Group Prompt

**Purpose**: Group related plans with dependency graphs, interface contracts, and execution strategy for coordinated delivery.

---

## Target Output

**File**: `workspaces/{ws}/projects/{project-name}/plan-groups/{group-name}.md`

**Example**: `plan-groups/gateway-insights.md`

**Token Budget**: 300-600 words

---

## Q&A Flow Instructions

Guide the user through grouping plans by asking questions **one at a time**.

### Step 1: Introduction

Explain to the user:
> "I'll help you link related plans into a group. This defines dependencies between plans, what they share, and how to execute them (sequentially, in parallel, or via agent teams)."

### Step 2: Gather Information

Ask these questions **one at a time**, waiting for answers:

1. **Plans**
   > "Which plans belong to this group? (list the plan file paths)"

2. **Spec**
   > "What spec do they share? (reference to specs/ file)"

3. **Dependencies**
   > "Dependencies between plans? (e.g., Plan B depends on Plan A Phase 1 completing)"

4. **Interface contracts**
   > "What does each plan provide for the others? (APIs, modules, patterns established)"

5. **Execution strategy**
   > "How should these execute?
   > - Sequential: one after another
   > - Parallel phases: some phases can overlap across plans
   > - Agent team: fully parallel with worktree isolation"

### Step 3: Confirm

Summarize gathered information:
> "Here's the plan group:
> - Plans: {list}
> - Spec: {reference}
> - Strategy: {execution approach}
>
> Ready to generate?"

### Step 4: Generate

Create the file using the template below.

### Step 5: Review

Present the generated file:
> "Here's your plan group. Any dependencies or contracts to adjust?"

---

## Template

```markdown
# {Group Name}

**Spec**: specs/{spec-name}.md
**Status**: planned | in_progress | complete

## Plans
| Plan | Status | Depends On |
|------|--------|------------|
| plans/{plan-a}.md | planned | — |
| plans/{plan-b}.md | planned | {plan-a} Phase 1 |

## Dependency Graph
Plan A ──Phase 1──► Plan B (unblocks)

## Interface Contracts
### Plan A provides → Plan B consumes
- {specific API surface, module, pattern}

## Execution Strategy
{sequential, parallel phases, agent team config}

## Port Assignments
| Worktree | Port | Teammate |
|----------|------|----------|
| {id} | {base+10} | backend |
```

---

## Quality Checks

- [ ] All referenced plans exist
- [ ] Shared spec reference is valid
- [ ] Dependency graph is acyclic
- [ ] Interface contracts specify concrete artifacts
- [ ] Execution strategy matches dependency constraints
- [ ] File saved to: `workspaces/{ws}/projects/{name}/plan-groups/{group-name}.md`

---

**Version**: 1.0
**Created**: 2026-03-10

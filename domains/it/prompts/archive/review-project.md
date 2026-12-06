# Review Project Prompt

**Purpose**: Audit project files for consistency, completeness, and alignment with current state.

---

## When to Use

- Periodic health check on project documentation
- Before starting major new work
- After significant changes to ensure docs are current
- When project feels "out of sync"

---

## Instructions

### Step 1: Load All Project Files

Load and read all project files:
- `project.md`
- `roadmap.md`
- `state/meta.yaml` + all milestone files in `state/milestones/`
- `summary.md`
- `todos.md`
- `specs/` (list files)
- `plan-groups/` (list files)
- `plans/` (list files)
- `research/` (list files)

### Step 2: Check Each File

**project.md**:
- [ ] Vision still accurate?
- [ ] Stack up to date?
- [ ] Conventions still followed?
- [ ] Commands still work?
- [ ] Gotchas still relevant?

**roadmap.md**:
- [ ] Current Focus accurate?
- [ ] Completed items have dates?
- [ ] Planned items still relevant?
- [ ] Parking Lot reviewed recently?

**state/**:
- [ ] meta.yaml exists and lists active milestones
- [ ] Each milestone in meta.yaml has a corresponding YAML file
- [ ] No orphan YAML files (file exists but not in meta.yaml)
- [ ] Each milestone references valid plan file
- [ ] blockedBy references valid milestone IDs
- [ ] Statuses accurate (in_progress/paused/blocked/queued)
- [ ] Time logs have consistent timestamps

**specs/**:
- [ ] Every plan references a spec
- [ ] FR-XXX identifiers unique within spec
- [ ] All FR-XXX referenced by plan tasks exist in spec
- [ ] Status reflects reality
- [ ] No unresolved [NEEDS CLARIFICATION]

**plan-groups/**:
- [ ] All referenced plans exist
- [ ] Dependency graph matches milestone blockedBy fields
- [ ] Interface contracts still accurate

**summary.md**:
- [ ] Recent milestones recorded?
- [ ] Entries have tasks and decisions?
- [ ] Missing milestones to add?

**todos.md**:
- [ ] Items still relevant?
- [ ] Any items to promote to plan?
- [ ] Any completed items to remove?

**plans/**:
- [ ] Active plan matches state?
- [ ] Old plans archived appropriately?
- [ ] Any incomplete plans forgotten?
- [ ] Every task has valid `implements` FR-XXX references?

**research/**:
- [ ] Research files still relevant?
- [ ] Open questions resolved?
- [ ] Missing research needed?

### Step 3: Consistency Checks

- [ ] meta.yaml milestones match roadmap Current Focus
- [ ] plan-group deps match milestone blockedBy
- [ ] Completed milestones in summary match roadmap Completed
- [ ] Every plan task has valid implements FR-XXX references
- [ ] Active plan file exists in plans/

### Step 4: Report Findings

Present findings in this format:

```markdown
## Project Review: {Project Name}

### Status: {Healthy / Needs Attention / Out of Sync}

### Issues Found

**Critical** (blocks work):
- {Issue and recommended fix}

**Warning** (should fix soon):
- {Issue and recommended fix}

**Minor** (nice to fix):
- {Issue and recommended fix}

### Recommendations

1. {Action item}
2. {Action item}

### Files Needing Update
- [ ] {file}: {what needs updating}
```

### Step 5: Offer to Fix

> "I found {N} issues. Would you like me to:
> 1. Fix all issues automatically
> 2. Fix critical issues only
> 3. Walk through each fix for approval
> 4. Just note them for later"

---

## Common Issues

**Stale state/**:
- Active task doesn't match recent commits
- Milestone completed but not moved to summary
- Fix: Run complete-milestone.md or update-state.md

**Outdated roadmap.md**:
- Current Focus is old
- Completed items missing dates
- Fix: Update focus, backfill dates

**Missing summary entries**:
- Work was done but not recorded
- Decisions lost
- Fix: Reconstruct from git history/memory

**project.md drift**:
- Stack versions outdated
- Commands changed
- New gotchas not documented
- Fix: Refresh with current state

**Spec gaps**:
- Plans without spec references
- FR-XXX IDs referenced in tasks but missing from spec
- Fix: Create or update spec

---

## Quality Checks

- [ ] All project files reviewed
- [ ] State directory validated
- [ ] Specs validated
- [ ] Plan-groups validated
- [ ] Issues categorized by severity
- [ ] Recommendations are actionable
- [ ] User can choose fix approach

---

**Version**: 2.0
**Created**: 2026-01-25
**Updated**: 2026-03-10 - State directory, specs, plan-groups, YAML task traceability

# Update Roadmap Prompt

**Purpose**: Update roadmap.md to reflect progress, add new planned items, or reorganize priorities.

---

## When to Use

- Milestone completed (usually via complete-milestone prompt)
- New features/milestones identified
- Priorities have shifted
- Moving items between Planned and Parking Lot

---

## Instructions

### Step 1: Read Current Roadmap

Load `workspaces/{ws}/projects/{project}/roadmap.md` and summarize:
> "Current roadmap status:
> - Focus: {current focus}
> - Completed: {count} items
> - Planned: {count} items
> - Parking Lot: {count} ideas
>
> What update do you need to make?"

### Step 2: Determine Update Type

Ask the user what they want to do:

**Option A: Mark something complete**
> "What was completed? What date should I use?"

**Option B: Add planned item**
> "What should be added to Planned? Which version/phase?"

**Option C: Update current focus**
> "What's the new current focus?"

**Option D: Add to parking lot**
> "What idea should be added to the parking lot?"

**Option E: Reorganize priorities**
> "What needs to be moved or reordered?"

### Step 3: Apply Update

Make the appropriate changes:

**Marking complete** (prepend at top of section to avoid merge conflicts):
```markdown
## Completed

- {Feature} - {date}  ← Prepend here (most recent first)

### v1 - Initial Release
- {Previous feature} - {date}
```

**Adding planned item**:
```markdown
## Planned

### v2 - {Phase Name}
- [ ] {New feature}  ← Add here
```

**Updating focus**:
```markdown
## Current Focus
{New focus description, link to plan if applicable}
```

### Step 4: Confirm Update

Show the updated roadmap:
> "Here's the updated roadmap. Does this look correct?"

---

## Update Examples

### After Completing a Milestone
```markdown
## Current Focus
Implementing credential revocation (plans/20260130-revocation.md)

## Completed

### v1 - Core Platform
- VCDM2 compliance migration - 2026-01-28  ← NEW
- Basic credential issuance - 2026-01-15
- Company registration flow - 2026-01-10
```

### Adding Future Work
```markdown
## Planned

### v2 - Enhanced Features
- [ ] Batch credential issuance
- [ ] Credential templates  ← NEW
- [ ] Audit logging

### v3 - Scale & Performance
- [ ] Horizontal scaling  ← NEW
```

### Promoting from Parking Lot
```markdown
## Planned

### v2 - Enhanced Features
- [ ] Dark mode support  ← Moved from Parking Lot

## Parking Lot
- Multi-language support (removed - now in Planned)
```

---

## Quality Checks

- [ ] Current Focus is accurate
- [ ] Completed items have dates
- [ ] Planned items are in priority order
- [ ] Parking Lot is for uncommitted ideas only
- [ ] Version/phase labels are consistent

---

**Version**: 1.0
**Created**: 2026-01-25

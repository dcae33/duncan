# Generate Task Report

**Purpose**: Generate a task/activity report from project summaries, todos, and state tracking. Supports monthly reports (with day allocation) and arbitrary date ranges (without).

---

## Input

Ask the user:
1. Time period? (month/year for monthly reports, or a date range like "March 16-20")
2. For monthly reports: any days off or holidays? (to subtract from working days)
3. Filter by person? (email, or "me" for `git config user.email`; default: current user when asking "what did I do", all users otherwise)

---

## Instructions

### Step 1: Determine Report Type

- **Monthly report**: calculate working days (Mon-Fri minus holidays/days off). Weekends never count, even if milestone date ranges span them.
- **Date range report**: skip day allocation, just list completed work within the range.

### Step 2: Collect Project Work

For each project under `workspaces/*/projects/`:

**Primary sources** (evidence of done work):
- `summary.md` — milestones whose Duration falls within the target period
- `todos.md` — completed items `[x]` with dates in the target period
- `state/milestones/*.yaml` — tasks marked done with dates in the target period

When filtering by assignee, cross-reference plan files to include only tasks where `assignee` matches the target user. Tasks with no `assignee` field are treated as belonging to the milestone Owner.

**Reference only** (not evidence of work):
- `plans/*.md` — use to enrich context for work confirmed by primary sources. A plan existing does not mean work was done.
- `specs/*.md` — requirements definitions, not work output.

**Important**: Never list a plan or spec as completed work just because it was committed during the period. Only report work that primary sources confirm was actually done.

Skip projects with no confirmed activity in the target period.

### Step 3: Allocate Days (monthly reports only)

Map milestone durations to working days (exclude weekends). When durations overlap across projects, split days based on milestone scope. Total allocated days must equal the working days from Step 1.

If the allocation is ambiguous, present your best estimate and ask the user to adjust.

### Step 4: Write Report

**Format** — plain text, suitable for email:

```
{Period} - {N} days (monthly only)

{PROJECT} ({N} days — monthly only)
- {task description}
- {task description}

{PROJECT} ({N} days — monthly only)
- {task description}
```

**Writing rules**:
- Write like a human, not an LLM. No bold, no headers, no bullet symbols beyond the dash
- No emojis, no decorative punctuation, no markdown formatting
- Task descriptions: one line each, lowercase start, concise but specific enough that a non-developer lead understands the scope
- Group related work into single lines when possible rather than listing every sub-task
- Order projects by most days spent first
- For monthly reports: days across all projects must add up to the total

### Step 5: Present and Confirm

Show the report and ask if the day allocation and task descriptions need adjusting.

---

## Quality Checks

- [ ] Only work confirmed by primary sources (summary, todos, state) is included
- [ ] Plans/specs not listed as done work unless primary sources confirm execution
- [ ] Weekend days never counted (monthly reports)
- [ ] Holidays/days off subtracted (monthly reports)
- [ ] All projects with confirmed activity included
- [ ] Days add up to total working days (monthly reports)
- [ ] Reads like a human wrote it

---

**Version**: 2.1
**Created**: 2026-03-02
**Updated**: 2026-03-24 — assignee filtering

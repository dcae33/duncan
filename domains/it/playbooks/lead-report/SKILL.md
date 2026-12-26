---
name: lead-report
description: Use to draft the operator's monthly update to their lead, with working days per project
argument-hint: <YYYY-MM> [holidays YYYY-MM-DD ...]
model-tier: standard
classification: judgement
classification-reason: The numbers come from effort-month; composing the narrative per project from ledger notes, summaries and git — in the operator's register — is judgement.
---

# Lead Report

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first. This playbook drafts the monthly update the operator sends their lead. The structure and level of detail are fixed by the operator's own sample; the numbers come from a deterministic command; the operator adjusts before sending.

## Input

`$ARGUMENTS`: the month as `YYYY-MM`, optionally followed by holiday dates.

**Front-load the asks, in one batch, before doing anything:** the month's holidays if not given, and any work the tools could not see that should count — meetings, reviews, travel days — each as `project`, `hours`, and a one-line reason. Meetings enter only when the operator names them here; nothing is inferred.

## Process

### 1. The numbers

Run `node mcp-server/dist/cli.js effort-month '{"month":"YYYY-MM","holidays":[...],"additions":[...]}'`. It returns the working days, the per-project day split (proportional to attended time with quiet waits removed, plus the named additions, in half days summing to the working days), each project's milestones completed in the month with dates, its active milestones, and the basis for every figure. Keep the `unmeasured` list: a project with real work and no measured time is exactly the kind the operator will want to add hours for.

### 2. The narrative, per project

For each project with days, in the order the command returns them, gather:
- **Shipped** — the completed milestones the command lists; read their `summary.md` entries under `workspaces/{ws}/projects/{project}/summary.md` for the notes; add dated facts from `git -C codebases/{project} log --since={month-start} --until={month-end} --oneline` where the ledger is thin. In a project with `now.md`, older closings have left `summary.md`: search the month files `history/YYYY-MM.md` too for their `**Completed**` lines, so that none is missed.
- **In Progress** — the active milestones, dated movement in `todos.md` and `roadmap.md` inside the month, and anything decided (`decisions/` files dated in the month).

### 3. Compose

Exactly this structure — it is the operator's, not a template to improve:

```
Monthly Update — {Month} {Year}
Effort: {workingDays} working days ({weekdays} weekdays − {holiday dates} holidays), split per project below.

{PROJECT} — {n} days
Shipped
- {outcome, with the date in parentheses, concrete numbers where they exist}
In Progress
- {what is underway, dated, what remains}

{next project} — {n} days
...

Best,
{operator's first name}
```

Rules of the register, from the sample and the standing copy rules: outcome-focused bullets that state what changed and when; concrete numbers (counts, sizes, locales, dates) whenever the sources hold them; plain verbs and named actors; no LLM tells; no praise, no hedging, no filler. A project with zero measured and zero added hours is omitted, not padded. Omit a section (Shipped or In Progress) that would be empty.

### 4. Hand over

Write the draft to `workspaces/{ws}/reports/lead-report-{YYYY-MM}.md`, where `{ws}` is the workspace of the projects reported (the default workspace when they span several). Then show the operator two things before anything is sent: the day split with its basis (attended hours per project, waiting removed, additions, the caveat), and the `unmeasured` list. Ask for adjustments to the days in one batch; apply them; the total must still equal the working days.

## Rules

- The model never computes the split; it reads `effort-month`.
- The draft is a draft: the operator sends it, and the text never says it was drafted.
- Never invent a date or a number; a fact the sources do not hold is left out.

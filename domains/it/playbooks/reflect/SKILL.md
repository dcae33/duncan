---
name: reflect
description: On-demand self-improvement pass — surface improvement proposals, decay candidates, and the loop-health digest as one operator-reviewed batch
argument-hint: "[scope]"
classification: judgement
classification-reason: Decides what the substrate should learn, what it should forget, and whether the loop is helping.
---

# Reflect

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

This is the **on-demand cadence** for the self-improving loop, decoupled from `/wrap-up`. Where `/wrap-up` captures one session's work, `/reflect` steps back and runs the whole loop across recent work: what should the substrate learn, what should it forget, and is it actually helping? Run it when the operator asks to reflect, tidy the substrate, or review the loop — not as part of routine session capture.

**Confirm-before-persist holds here without exception: nothing in this skill is added, promoted, or removed without the operator's explicit, per-item approval. The one path outside it is memory compaction (`compact-memory`), which applies on its own by the operator's decision and is bounded in code. This skill is constitution-protected — it changes only through the spec → plan → review flow, never via the loop itself.**

## Process

### 1. Propose improvements (accrete)
Draft operator-grounded candidate proposals from recent work exactly as `/wrap-up` does (skill-create / skill-patch / profile-fact / memory-fact / convention-rule), run them through `propose`, present the ranked approve-list with each item's type, destination layer, and confidence, and save each one the operator does not turn down with `proposal-save`, then `keep` it (give `project` or `workspace` beside the proposal so a `profile-fact` or `memory-fact` lands in the workspace of the project it is about, else the default workspace; never in a may-sync workspace when it is about a never-leaves workspace's projects). Reuse the create-vs-patch-vs-merge scan from `/wrap-up` (`flag-similar` over the skills map). See the `/wrap-up` skill for the full producer guidance — do not duplicate it; this skill just runs it on demand. A correction that says how something is to be done from now on is a rule and goes through `rules-propose`, not into a memory file or the conventions by default; `/wrap-up` says how to tell a rule from a fact.

Which yes counts is as in `/wrap-up`: on Claude Code the rules guard puts each `keep` to the operator at the hook with its text, whole, so the list is shown for a no or a changed text and the yes at that question keeps the item; on a host that runs no hooks the yes in the conversation counts.

### 2. Scan for decay (forget)
Surface stale accreted items to retire, so the substrate stays bounded and accurate:

```bash
node mcp-server/dist/cli.js scan-stale '{ "date": "YYYY-MM-DD" }'
```

It scans the profile and memory of every mounted workspace (add `"workspace":"{ws}"` to scan one). It returns ranked decay candidates, each naming its file under `workspaces/{ws}/`, with a reason — never-earned provisional items (used 0× past their trial) and long-unused established ones. **Present them; nothing decays automatically.** For each candidate the operator does not turn down, propose a `decay` (routed through propose/approve), save it, then keep it, the yes at the hook's question keeping it on Claude Code and the yes in the conversation on a host without hooks — the item is **archived, never deleted** (recoverable from `_archive/`):

```bash
node mcp-server/dist/cli.js proposal-save '{ "kind": "learned", "input": { "proposal": { "type": "decay", "target": "...", "change": "<reason>", ... }, "date": "YYYY-MM-DD" } }'
node mcp-server/dist/cli.js keep '{ "name": "{name}", "mark": "{mark}", "approved": true }'
```

**Then the rules.** Read what the status proposes for them:

```bash
node mcp-server/dist/cli.js rules-status '{}'
```

`follow.advice` lists the rules that need a look, each with its kind and why; the figures of the past four weeks stand under `follow.rules`. Bring each before the operator, one at a time, with its line, its figures and a proposal:

- `stronger`: broken again after it was said, and a check fits. Propose the change with `rules-propose`, `changes` naming the rule, the new level and one of the checks listed, so that the operator sees what it would have caught.
- `not-held-by-code`: broken again, and no check fits. Say so plainly. It may be worded more clearly, be said at another moment, or stay as it is.
- `in-the-way`: say which sign it was. Propose to narrow it, to let a case through, or a better word on what to do instead; a rule of the product can only be turned off.
- `silent`: it has not spoken in a long time. Ask whether it still fits; propose to take it away, or leave it.

Where the operator agrees, the change is kept like everything else, by a yes at the question. Where the operator leaves a rule as it is, note it with `rules-note`, `"what": "looked-at"`, so that it is not brought again until something new happens. No level changes by itself.

### 3. Review data points due (trim what is measured)
Every measured data point — agent-event field and kind, usage-report section, the snapshot usage block — comes up for review 60 days after it arrives. List the ones due, with what each was used for:

```bash
node mcp-server/dist/cli.js usage-report '{ "section": "review", "format": "text" }'
```

When nothing is due, say so in one line and move on. Otherwise present each due data point with its use figure (the share of events carrying a field or of a kind; for a section or the usage block, the `usage-report` / `snapshot-metrics` calls the events show), least used first, and ask the operator to keep or drop each. Record every decision the operator makes:

```bash
node mcp-server/dist/cli.js review-data-point '{ "name": "...", "decision": "keep|drop", "reason": "..." }'
```

A keep moves the next review 60 days on; a drop takes the data point out of capture and reports from then on, without touching stored events. Nothing is decided for the operator. This step runs only inside `/reflect`, so it costs no other session anything.

### 4. Show the loop-health digest (is it helping?)
Report whether the loop is earning its keep:

```bash
node mcp-server/dist/cli.js loop-metrics '{}'
```

Summarize the digest for the operator: proposal funnel acceptance/rejection rates, promotions, usage, the top recurring violations (where the same mistake keeps happening — a candidate for a new rule or skill), and the **blacklist** — dedup-keys silenced by repeat rejection, each with its rejection count. A high rejection rate means the loop is mis-tuned (over-proposing); surface that honestly. For the blacklist, list what has been hard-suppressed and offer to **un-blacklist** any the operator wants surfaced again:

```bash
node mcp-server/dist/cli.js unblacklist '{ "dedupKey": "...", "date": "YYYY-MM-DD", "approved": true }'
```

### 5. Output
A single batch summary: proposals approved/persisted, decay candidates surfaced and which were archived, rules brought for a look and what became of each, data points reviewed and which were kept or dropped, and the health digest's headline numbers. Note anything that needs the operator's attention (a spiking rejection rate, a recurring violation worth codifying).

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first.
- **Propose, never self-apply**; **flag decay, never auto-remove.** Every change is per-item operator-approved.
- Learn only from operator signal (corrections, repeated choices) — never your own assertions.
- Show the destination layer before approval; personal facts never route to the product branch.
- Keep it lightweight and ranked — a few high-signal items beat a long list (approval fatigue is the failure mode).
- Decay archives, it never deletes — items stay recoverable in `_archive/`.

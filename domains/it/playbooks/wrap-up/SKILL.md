---
name: wrap-up
description: Use at the end of a session to save its state, summary, decisions and what was learned
argument-hint: "[project] [milestone]"
source: self-improving-loop
last-confirmed: 2026-09-25
dedup-key: skill:wrap-up
evidence:
  - session 2026-08-10, post-wrap-up feedback turn
  - session 2026-09-25 (shop), operator turn on release readiness
classification: judgement
classification-reason: Decides what of a session's work is worth recording, where, and at what grain.
---
# Wrap-Up

You are the personal assistant for the operator described in the workspace profiles (`workspaces/{ws}/profile.md`, one per mounted workspace). Read them first.

This skill captures the reality of what happened in a session into the tracking system. Plans are aspirational; implementation is iterative. Use this at the end of a session or when the operator asks to "update the context" to close the gap between plan and reality.

## Input

`$ARGUMENTS` may include:
- **Project** — which project the session worked on (infer from file paths touched if not given)
- **Milestone** — target milestone for new task entries (infer from active milestones + session topic if not given)

The skill infers everything else from **session context**: files edited, decisions made, problems solved, directions changed.

## Process

**Front-load operator decisions.** Anything that needs an operator call — ambiguous scope, the target milestone, which project owns a decision — is asked at the START, in one batch, while the operator's attention is on the wrap-up. The only ask that may follow the writes is the self-improving approve-list (step 8). Never end a wrap-up with an open question: by the time the Output Summary renders, everything actionable is either done or persisted somewhere a future session will read it.

### 1. Infer What Was Done

Review the conversation and recent tool calls. Identify:

- **Files created or substantively modified** — group by purpose, not individual edits
- **Decisions made** — architectural choices, naming, scope cuts, approach changes
- **Unplanned work** — things that came up during implementation (refactors, bug fixes, investigations)
- **Discoveries** — things learned that future work should know
- **Skills exercised** — what kind of work (architecture, frontend design, debugging, documentation, system design)

Do NOT ask the operator "what did you do?" — read the session. If the session is ambiguous or you genuinely can't tell, ask only clarifying questions about scope, not content.

### 2. Determine Target Milestone

If project/milestone not specified:
- Read each project's `workspaces/{ws}/projects/{name}/state/meta.yaml > activeMilestones` for active milestones, across every mounted workspace
- Match session topic to an active milestone by theme
- If no active milestone fits, propose creating one (ask operator before creating)

### 3. Update Task State

For each discrete piece of work done, update its task status in the milestone YAML via the CLI (writes `state/milestones/{milestone}.yaml`):

```bash
node mcp-server/dist/cli.js update-status '{
  "project": "{project}",
  "milestone": "{milestone}",
  "taskId": "{taskId}",
  "status": "done",
  "assignee": "{operator_email}"
}'
```

Task IDs:
- If the work matches an existing planned task, use its ID
- For unplanned work, use the next available ID in the phase (e.g., `P1.11` if P1 has 10 tasks)
- If the milestone has no plan (pure infra work), use sequential `W1.1, W1.2, ...` for "wrap-up work"

The milestone records which plan it belongs to on first touch; pass `plan` if it can't be auto-resolved from the milestone name. (File-based state has no per-task timestamps — there is no `updated_at`.)

### 3a. Before a Plan Closes: Someone Else Reads the Proofs

When every task of a plan is done and `complete` comes next, the proofs are read by someone who did not build the plan. That is the session that ordered the work, which reads them itself and starts no other; a fresh review session is started only on the operator's word (`/review-change`).

- Read the plan's Done When and each task's verify, with what each close answered (the kind of work, the tasks proven once only, the tests made weaker and their reasons in the notes). For each part of done ask two questions: does this command show this outcome, and what could be broken while it still passes?
- Mend what the reading finds in the same plan (a task added to it, proven at its close), and write what was read and found into the plan's working notes.
- Name the reader to `complete`:

```bash
node mcp-server/dist/cli.js complete '{
  "project": "{project}",
  "milestone": "{milestone}",
  "reader": { "by": "{who read the proofs}", "found": "{what the reading found, or nothing}" }
}'
```

- Where the session that built the plan is the only one, leave `reader` out: the close then says that nobody else has read the proofs, in its answer and in the summary. Never name as reader the session that built the plan.
- Given a reader, the close compares the session that names it with the sessions that claimed the plan's tasks, and says what it found in its answer (`readerComparison`) and at the end of the summary's line on who read the proofs: that this session claimed some of the plan's tasks, with the count, so the reader is the builder or one of the builders; that it claimed none of them; or that the reader was not compared, and why. The close refuses nothing for it: the plan closes in each case.

### 4. Update Context Files

**In a project with a page of now** (`now.md` in its folder), a session reads one page and asks for the rest. Read `now.md` and `todos.md`, and ask for the past with `node mcp-server/dist/cli.js find '{"question":"...","project":"{project}"}'` rather than reading `summary.md` or `history/` whole. In a project without `now.md` none of this applies, and the files below are updated as described.

- **`now.md` is written over, never added to**, within 6,000 characters, in four parts: where the work stands, what comes next, what waits for the person, and what must not be done.
- **`todos.md` holds open items alone**, within 12,000 characters and 50 items, each one or two lines with a link to what says more, the one chosen last first.
- **An idea nobody has chosen** goes to `later.md`.
- **What is done or happened** leaves by `node mcp-server/dist/cli.js history-move '{"project":"{project}","file":"todos.md"}'`: without a list it says what could move; with `take` it moves those pieces word for word into `history/`.
- Where the steps below say to write flags or a list into `todos.md`, write them into the milestone's notes and keep one item that links there.
- **Say in your answer what left the page**, and where each part of it lies now.

**summary.md** — if a milestone was completed or had meaningful progress, append or update the milestone entry with:
- Tasks done (both planned and unplanned)
- Key decisions made during implementation
- Outcome
- Progress against the active plan's **Done When**: each entry met (with what was observed), not yet met, or not judged by the operator

Use the format from existing summary entries in that project.

**State the delivery stage, and never let the strongest verb outrun it.** BUILT (gate green locally), COMMITTED (on a branch, with the sha), DEPLOYED (running in an environment, with what was observed there). A milestone whose tasks are all done is built; it is not shipped until a commit exists, and not live until a deploy is verified. Origin: the 2026-09-25 morning wrap-up recorded "Production is live and closed" for work that existed only as staged files on no branch, and the operator opened the next session believing the release was essentially ready. Distinct from feedback:verify-dont-recall, which governs reading stale state; this governs writing it.

**todos.md** — 
- Remove items that were completed
- Add items for follow-up work discovered during the session

**roadmap.md** — if a version or major milestone completed, update the completed section

**Metrics snapshot** — append the session's dated metrics record (the operator-approved cadence:
wrap-up and milestone completion; completions capture automatically):

```
node mcp-server/dist/cli.js snapshot-metrics '{"trigger":"wrap-up"}'
```

### 4a. Make the Page of What Changed

When the session changed code in a project's repositories (`codebases/`), make a page that shows it, by following the `what-changed` playbook (`domains/it/playbooks/what-changed/SKILL.md`) with what the session already knows. It starts no agent and no model run. When a milestone was closed in this wrap-up, the page covers the whole milestone: its change starts at the commit before the milestone's first change, as that playbook says. Give the page's path from the root in the output summary, as the command answers it.

When the session changed no code, say "No code changed, no page made" in the output summary and make none. The page is machine data under `assistant/what-changed/` and never goes into a repository.

### 5. Log Decisions

**Route by layer.** A **project-specific** decision — an ADR about how *one app* is built (e.g. a CSS theming approach, a Radix scroll-lock fix, a schema or contract choice) — belongs in that project's own context at `workspaces/{ws}/projects/{project}/decisions/YYYY-MM-DD-{slug}.md`, not in the personal brain. Only a **personal or cross-project** decision (one that shapes how *you* work across projects, or a choice with no single owning project) goes to `workspaces/{ws}/decisions/`. **Which workspace:** the workspace of the project in hand, else the default workspace; a decision about a never-leaves workspace's projects never goes into a may-sync workspace. This mirrors the self-improving loop's product-vs-personal routing: project-specific learning stays with the project; personal learning stays personal. When unsure, ask which project owns it — if one does, it is project-specific.

For each non-trivial decision made in the session, append to the routed location (`workspaces/{ws}/projects/{project}/decisions/YYYY-MM-DD-{slug}.md` for a project-specific decision, otherwise `workspaces/{ws}/decisions/YYYY-MM-DD-{slug}.md`):

```markdown
# {Decision title}

**Date**: YYYY-MM-DD
**Project**: {project}
**Context**: why this came up

## Decision
What was decided.

## Rationale
Why this over alternatives.

## Alternatives Considered
- Option A: why rejected
- Option B: why rejected

## Implications
What this means for future work.
```

Skip trivial decisions (naming, minor refactors) — only log things future-you would want to know.

### 5a. Propose What the Project Now Knows

Do this once, at the end of the work, and not for each fact. The topics come from the `knowledge` field that `complete` answered: `pages` are those the work may have made wrong, `lacks` names up to five topics the knowledge base says nothing of. When no plan closed but the session learned how something works, take the topics from that. When there is none of either, go on.

For each topic somebody will ask about, write the statements that hold now, one fact each, with the place that establishes it: `{repository}:{path}`, with a symbol after a space if one names it, or a record of the project such as `decisions/{file}.md`. Read a page that exists first, whole: its new stamp says that all of it holds. Then hand all pages over together:

```bash
node mcp-server/dist/cli.js knowledge-propose '{ "project": "{project}", "pages": [ { "topic": "{topic}", "answer": "{one line}", "facts": [ { "says": "...", "source": "..." } ] } ] }'
```

On a page that is there, `replaces` in a fact names the statement it takes the place of, and `remove` lists those that no longer hold; what you do not name stays. The command refuses a source that does not exist, a statement that stands twice and a text with the form of a secret, each with its page, and writes nothing into the knowledge base. Show the operator the text it answers and run the `keep` line it gives: one yes keeps every page, a no keeps none. When they want a page left out, run the command again with its name in `leaveOut` and show the new text.

For a project with shared pages (a line `**Shared pages**: {repository}` in its `project.md`) the pages and the decisions they lean on go into `docs/project/` of that repository, where others read them: the sources are code or decisions of that folder, and nothing of the workspace is named or linked. When the work was done in a working copy, the reminder under `knowledge` names it: give it as `"copy": "{path}"` to `knowledge-propose`. Propose a page last, once the code of the change stands, since it counts as checked only while its code is the code it was proposed with.

### 6. Log Questions Asked

Harvest the session's **informational questions** — the ones the operator asked to *know* something ("what did I work on last week?", "what does the annotation proxy do?", "where do we stand on X?"), as opposed to task instructions ("fix the fragilities"). The phrasing is the data: record each verbatim, lazy wording included, via the CLI:

```
node mcp-server/dist/cli.js record-question '{"question":"<verbatim>","date":"YYYY-MM-DD","answeredBy":"<surface>","quality":"good|partial|poor|unanswered","project":"<project, if one>","note":"<optional>"}'
```

`answeredBy` names what actually served it — `query-graph`, `digest`, `catchup`, `standup`, `files` (you read the repo directly), `none`. `quality` is your honest judgement of the answer the operator got, not of your effort. Skip questions the operator asked rhetorically or answered themselves in the same breath.

Why this exists: the eval corpus and the graph's ranking are steered by these records — real usage becoming test rows through the eval-mine funnel. A badly-served question recorded as `poor` is a feature request with evidence attached. (Note: `query-graph` CLI runs log themselves; don't re-record those unless your judgement of the answer differs from "it ran".)

If the session surfaced a recurring question shape or a badly-served question, raise it in the Output Summary's Flags — patterns should reach the operator, not only the file.

### 7. Log Growth

If `workspaces/{ws}/growth/goals.md` exists (in the workspace of the project in hand, else the default workspace) and the session exercised skills relevant to active goals, append a progress entry:

```markdown
### {Existing Goal}
**Progress**:
- YYYY-MM-DD: {what you did that exercised this skill, what you learned}
```

If the session exercised skills NOT tracked as goals but that look like patterns (e.g., multiple architecture sessions, presentations), flag them as potential goals rather than auto-adding.

### 8. Reflect & Propose Improvements (self-improving loop)

After the session is captured, reflect on it and propose concrete improvements to the substrate (skills, profile, memory). This is the producer side of the self-improving loop. **Confirm-before-persist is absolute: nothing is written without the operator's explicit, per-item approval.**

**Draft candidates — operator-grounded only.** Surface a proposal *only* when the signal comes from the operator (a correction they made, a choice they repeated, a preference they stated), **never from your own assertions**. **A single operator-grounded sighting is enough to surface** — there is no "seen it twice" requirement. Permanence isn't earned up front; it's earned later through real use (see provisional, below). In-scope proposal types for this phase:
- `skill-create` — a multi-step procedure worth capturing as a new skill.
- `skill-patch` — an existing skill whose step the operator corrected or extended (patch in place; don't proliferate near-duplicates).
- `profile-fact` — a durable fact about the operator (role, environment, preference) not yet in `workspaces/{ws}/profile.md`.
- `memory-fact` — a project/feedback/reference fact worth persisting to memory. Target the repo-owned neutral home (`workspaces/{ws}/memory/{slug}.md`), never a host LLM's memory store; apply enforces this home regardless of the path passed. The workspace is the one of the project the fact is about, else the default workspace: give `project` (or `workspace`) beside the proposal when it is saved and it lands there. A fact about a never-leaves workspace's projects never goes into a may-sync workspace.
- `convention-rule` — how code is written in the projects of a workspace, as a passage a person reads beside the other conventions: a pattern with its reason and an example. Not where a correction goes by default (below). Routes to **product**: apply appends it to the `conventions.md` of the workspace of the project in hand (pass `project` or `workspace`), else the default workspace, never to the engine's base file `domains/it/conventions.md` and never to personal profile/memory. It goes through propose, approve and keep like the others.

**A rule or a fact.** A correction that says how something is to be done from now on is a *rule*, and it goes through `rules-propose`, no longer into a memory file or the conventions by default. Three questions tell them apart. Can it be followed or broken by a step, a text or an answer? Then it is a rule. Does it say what is so, such as where a server runs or who decides? Then it is a fact, a `memory-fact` or a `profile-fact`. Is it how to do a thing in several steps? Then it is a skill. One that holds both is taken apart. A rule gets the strongest level that can hold it, and the answer says whether a rule says it already, in which case that one is changed:

```bash
node mcp-server/dist/cli.js rules-propose '{ "name": "...", "rule": "the one line to act on", "level": "checked|moment|always", "reason": "why, in the words the operator used", "given-by": "operator", "given-on": "YYYY-MM-DD", ... }'
```

It saves the proposal and answers its text, with what the rule would have caught in the past weeks, and the line that keeps it. It is not put through `propose` and has no funnel events. When the operator said in this session that a rule was in the way or was broken, and it was not noted then, note it now with `rules-note`; that asks for no approval.

**Choosing `skill-create` vs `skill-patch` vs `merge` — scan, compare, decide.** Skills are repo-owned and come in layers: the engine's playbooks at `domains/it/playbooks/{name}/SKILL.md`, plus each workspace's own skills at `workspaces/{ws}/skills/{name}/SKILL.md`, which add a skill or replace the engine's of the same name. Each host tool gets a *generated thin wrapper* pointing at the skill that wins (regenerated by `sync-wrappers`, never hand-edited). Keep targeting the playbook path `domains/it/playbooks/{name}/SKILL.md` in a proposal: apply reads the skill's name from it and writes into a workspace (a created skill goes to the workspace of the project in hand, else the default; a patch to an engine skill changes the workspace's copy of it), so the engine is never written. Before proposing any skill, run the similarity flagger, which compares against the instance's skills (the engine's and every workspace's; their map is `assistant/skills-map.md`, rebuilt by `skills-map`), to surface candidates that may overlap:

```bash
node mcp-server/dist/cli.js flag-similar '{ "candidate": { "name": "...", "description": "...", "dedupKey": "skill:..." } }'
```

It returns existing skills ranked by overlap (keyword + shared dedup-key namespace) — a cheap *flag*, not a verdict. **Semantically compare the flagged few yourself** (read their `SKILL.md`s) and decide:
- Nothing flagged / genuinely distinct → **`skill-create`** (a new skill).
- A variation/correction/extension of one existing skill → **`skill-patch`** targeting it (patch-don't-proliferate).
- **The new capability overlaps an existing skill enough that they should be one → propose a `merge`**: a `skill-patch` that folds the capability into the survivor **plus** a `retire` of the absorbed skill. Present the merge as a single unit for approval; on approval, keep the patch and then the retirement of the absorbed skill (archived, never deleted), each saved and kept as under "Keep each approved item" below:

```bash
node mcp-server/dist/cli.js proposal-save '{ "kind": "retired-skill", "input": { "target": "domains/it/playbooks/{absorbed}/SKILL.md", "date": "YYYY-MM-DD", "reason": "merged into skill:{survivor}" } }'
```

**Nothing merges or retires without approval.** The flagger only narrows what to compare; you and the operator are the real filters against a skill landfill. Don't rely on the exact-key dedup backstop alone.

**Stable dedup-keys.** Give each candidate a stable, conventional `dedupKey` so the same capability always maps to the same key (and the dedup backstop reliably matches): skills `skill:{kebab-name}`, preferences `pref:{topic}`, project facts `project:{slug}:{topic}`, feedback `feedback:{topic}`. Reuse the existing key when patching.

Each candidate is a proposal in the Phase 0 schema: `{type, target, change, evidence[], dedupKey, confidence, layer}`. Evidence references the operator signal (e.g. the session turn where they corrected you).

**A `skill-patch` change is only the new text, never the whole playbook.** Apply adds it to the existing body: appended at the end by default, or at the end of one section with `"patch": { "mode": "section", "anchor": "### 4. Update Context Files" }` (use the exact heading). Rewriting a playbook wholesale needs `"mode": "replace"` and is refused if the new body is under half the old one unless `"allowShrink": true`; propose that only when the operator asked for a rewrite. A `skill-create` needs a `"description"` field (the one-line text every host's skill list shows); the name is the skill's directory.

**Evaluate the batch** through the `propose` command, passing the existing substrate files to dedup against:

```bash
node mcp-server/dist/cli.js propose '{ "candidates": [ ... ], "substrateFiles": [ ... ] }'
```

It returns each item with a disposition: `surfaced` (ready, strongest-first; confidence labeled `single` or `reinforced`), `suppressed` (you rejected this key recently — held back), `duplicate` (already present), or `rejected` (invalid/constitution/mis-routed, with a reason). Skip duplicates and rejects; present the surfaced items — including single sightings.

**Present the approve-list.** Show each surfaced proposal with its **type, destination layer (product vs personal), and confidence** so the operator sees where it would go *before* approving. Always show the layer — personal facts route to the parent, skills/conventions to the product. Take a per-item decision.

**Which yes counts.** On Claude Code the rules guard stops `keep` at the hook and puts the item to the operator with its text, whole, and where it goes. So that the operator is not asked twice, the approve-list above is for saying no or changing a text, and the yes that keeps each item is the one given at that question: save and keep every item the operator did not turn down, one at a time, and wait for the answer. A no there keeps nothing and counts as a rejection. On a host that runs no hooks nothing stops the command, so the yes in the conversation is the one that counts, and only items it approved are run.

**Keep each approved item**, one at a time, in two steps. The first saves it and answers its `text`, its `name`, its `mark` and the line that keeps it; it refuses what could not be kept, such as a constitution-protected target or a personal-typed proposal aimed at a product path. The second keeps exactly that text, and refuses one that changed in between. A rule was saved by `rules-propose` already, so it takes the second step alone:

```bash
node mcp-server/dist/cli.js proposal-save '{ "kind": "learned", "input": { "proposal": { ... }, "date": "YYYY-MM-DD" } }'
node mcp-server/dist/cli.js keep '{ "name": "{name}", "mark": "{mark}", "approved": true }'
```

The commands that took the whole input (`apply-proposal`, `promote`, `retire`) are refused to an agent on Claude Code.

**Persisted items are born `provisional`** (on-trial) — apply stamps `provisional: true` + `use-count: 0`. A provisional skill is usable but unproven; treat it as tentative. It **earns established status through real use**: whenever a provisional skill is actually used for the work it covers, record that use so it can be promoted (and so unused ones can later decay):

```bash
node mcp-server/dist/cli.js record-use '{ "target": "domains/it/playbooks/{name}/SKILL.md", "date": "YYYY-MM-DD" }'
```

`record-use` bumps `use-count`/`last-used`, logs a usage event, and reports `promotable: true` once the item crosses the usage threshold. **Promotion is operator-confirmed, not automatic** — when an item is promotable, surface it ("skill X used N× — promote to established?") and save it with the kind `established`, then `keep` it like the rest (on Claude Code the question at the hook is that approval):

```bash
node mcp-server/dist/cli.js proposal-save '{ "kind": "established", "input": { "target": "domains/it/playbooks/{name}/SKILL.md", "date": "YYYY-MM-DD" } }'
```

Surface newly-created provisional items and any promotable ones in the output so the operator knows what's on trial and what's ready to graduate.

**Record outcomes** to the funnel telemetry with `record-funnel`, **one event per proposal per transition**, so acceptance rates are measurable and rejected items are suppressed next session. Keep the funnel internally consistent — all events for one proposal share its `proposalType` and `dedupKey`, and follow this lifecycle exactly:

- **`proposal-surfaced`** — record one for **every** proposal you present in the approve-list (each `surfaced` item from `propose`, including single sightings), at the moment you present it. So `surfaced` equals the number of proposals shown — never fewer.
- **`proposal-accepted`** / **`proposal-rejected`** — record exactly one per surfaced proposal, matching the operator's per-item decision. Every surfaced proposal is decided, so `accepted + rejected = surfaced`.
- **`proposal-persisted`** — record one **only after `keep` actually succeeds**. You only persist what was accepted, so `persisted ⊆ accepted` — never record more persisted than accepted, and never persist a rejected, refused, or deferred item.

```bash
node mcp-server/dist/cli.js record-funnel '{ "event": "proposal-surfaced",  "proposalType": "memory-fact", "dedupKey": "...", "date": "YYYY-MM-DD" }'
node mcp-server/dist/cli.js record-funnel '{ "event": "proposal-accepted",  "proposalType": "memory-fact", "dedupKey": "...", "date": "YYYY-MM-DD" }'
node mcp-server/dist/cli.js record-funnel '{ "event": "proposal-persisted", "proposalType": "memory-fact", "dedupKey": "...", "date": "YYYY-MM-DD" }'
```

This is the first writer of the telemetry DB (created on first use, gitignored, personal). On the next wrap-up, `propose` reads these rejections and suppresses what the operator declined — do not re-propose it.

Keep this lightweight: a few ranked, high-signal proposals beat a long list — approval fatigue is the failure mode.

### 9. Clean Up What the Session Left

For each project the session worked in, run the housekeeping inventory and give the operator its cleanup list:

```bash
node mcp-server/dist/cli.js housekeeping '{"project":"{project}","format":"text"}'
```

It lists every worktree of the project's repositories with a verdict, the merged branches that have no worktree, the servers and containers running from `codebases/{project}`, and the test data the active milestones recorded in the `Test data` sections of their working notes (the convention is in `domains/it/agent-rules.md`, Hard Rules). Each item that is safe to clean up, or needs the operator's decision, comes with its exact command.

- **Run none of the commands.** Agents never remove a worktree, delete a branch or stash, stop a server or container, or discard work (the safety rules in CLAUDE.md). The operator runs them. Deleting test data from a local database needs the operator's OK too, even when every record is listed.
- **Persist the list.** Write it into the project's `todos.md` under a heading `## Cleanup (housekeeping, YYYY-MM-DD)`, replacing the previous cleanup section instead of adding a second one, so the file holds the latest inventory and nothing piles up. Copy the commands exactly as the inventory printed them. Leave out the items in use or unknown unless one needs a word, such as a server the session started and left running.
- **Say what needs a look.** A `contained` worktree is removed with `--force` because its uncommitted changes are already held in a commit on the default branch, and its reason says how closely they match. Point the operator at that reason before they run it. An `unmerged-work` worktree has no command: the work in it is the operator's to keep, push or drop.
- **No fetch unless the operator asks for one** (`"fetch":true`). The verdicts read the remote-tracking refs as of the last fetch.
- If the inventory cannot run (no `codebases/{project}`, or the command fails), say so in Flags and move on.

### 10. Output Summary

Display what was captured:

```markdown
## Wrap-Up — {project}/{milestone}

### State Updates
- {N} tasks added/updated in milestone (X planned, Y unplanned)

### Context Files Updated
- summary.md: {what was appended}
- todos.md: {items added/removed}
- now.md: {written over; what left the page and where it lies now} (a project with the page)
- roadmap.md: {if touched}

### Decisions Logged
- {decision slug}: one-line summary

### Knowledge Pages
{pages kept, or "nothing new to keep"}

### Questions Captured
- "{question}" — answered by {surface}, {quality}

### Growth Progress
- {goal}: {one-line progress}

### Proposals (self-improving loop)
- {type} → {layer}: {one-line} — {approved & persisted | rejected | deferred}

### Cleanup (housekeeping)
- {project}: {N} safe to clean up, {M} need a decision, {K} servers or containers, {T} test data lines → todos.md, Cleanup (housekeeping, {date})
  {the commands for the safe items, exactly as the inventory printed them}

### What Changed
- {path of the page, or: No code changed, no page made}

### Flags
- {flag} → persisted to {path} (stale items, ambiguous work, potential new milestones)
```

## Rules
- Read the workspace profiles (`workspaces/{ws}/profile.md`) first
- Infer from session context — don't interrogate the operator
- Group related work into single tasks, not individual edits
- Distinguish planned work (had a task in the plan) from unplanned (came up during implementation)
- For sessions spanning multiple projects, iterate per project
- Only log decisions that would be useful to future sessions — skip obvious choices
- If the session accomplished nothing trackable (exploration, research, reading), still note it — even "spent 2h exploring X" is useful data
- If a milestone is clearly done after this wrap-up, suggest running `complete` via the CLI, after the reading of step 3a; don't do it automatically
- When in doubt, err on the side of capturing more detail rather than less — this is the external memory the operator asked for
- **Flags are persisted, never chat-only**: every flag in the Output Summary must already live in a durable home written during this wrap-up — the owning project's `todos.md`, `commitments.md`, the relevant context file — or be fixed on the spot when trivial. The Flags section renders pointers to what was persisted; chat output is never the only copy, because the operator clears the session after wrap-up and does not re-read it. Persisting into `todos.md` also closes the carry-over loop for free: `/catchup` and `/digest` already read it.
- **The page of what changed is made, not offered**: step 4a runs when code changed, without asking, and says so plainly when it did not
- **Cleanup commands are the operator's**: step 9 lists and persists them; the agent runs none, and test data leaves a local database only with the operator's OK
- **Propose, never self-apply**: every substrate change (skill/profile/memory) goes through `propose`, then `proposal-save`, then `keep` on the operator's yes; a rule through `rules-propose`, then `keep`. Never write to skills/profile/memory without an explicit per-item decision
- **Learn only from operator signal** — corrections and repeated choices, never your own assertions. Show the destination layer before the operator approves; personal facts never route to the product branch
